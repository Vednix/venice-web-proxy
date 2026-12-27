#!/usr/bin/env node
/**
 * venice-web choose-models - which models your apps see (`/v1/models`,
 * `/v1/images/models`, the OpenCode provider). Writes VENICE_WEB_MODELS and
 * VENICE_WEB_IMAGE_MODELS into the settings file; restart the proxy and run
 * the sync afterwards (the installer menus do both).
 *
 *   node src/choose-models.mjs                      # asks
 *   node src/choose-models.mjs --text long          # all | long | none | id,id
 *   node src/choose-models.mjs --images none        # all | none | id,id
 *   node src/choose-models.mjs --list               # the models and what is chosen
 *
 * Hidden models are only left out of the lists; a request naming one is
 * still served. Answering 0 ("Back") writes nothing and exits with 3.
 */
import './lib/load-env.mjs'
import { createInterface } from 'node:readline'
import { chatRoute } from './lib/config.mjs'
import { envFilePath, writeEnvValues } from './lib/env.mjs'
import { EDIT_MODELS, IMAGE_MODELS, MODELS } from './lib/models.mjs'
import { LONG_CONTEXT_TOKENS, imageModelIds, longContextModels, parseNumbers, parseSelection, readsTokens, selectionValue, visibleImageModels, visibleTextModels } from './lib/model-filter.mjs'

const args = process.argv.slice(2)
/** Exit code for "Back": nothing was written, the menus skip the restart. */
const BACK = 3
const flag = (name) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : undefined
}

const textIds = Object.keys(MODELS)
const imageIds = imageModelIds()
const long = longContextModels(chatRoute)
const kTokens = (tokens) => (tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)}M` : `${Math.round(tokens / 1000)}k`)
const imageName = (id) => (IMAGE_MODELS[id] ?? EDIT_MODELS[id]).name + (EDIT_MODELS[id] ? ' (editing)' : '')

// the installers' look: section headings, numbered options, dimmed hints,
// "> Question:" prompts (colours only on a terminal; Windows' console too)
const tty = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code, text) => (tty ? `\x1b[${code}m${text}\x1b[0m` : text)
const dim = (text) => paint(90, text)
const section = (title) => console.log(`\n   ${paint(36, title)}`)
const option = (key, text, hint = '') => console.log(`    ${paint(96, `${key})`)} ${text}${hint ? `  ${dim(hint)}` : ''}`)
const prompt = (question, hint) => `  ${paint(1, `> ${question}`)}${hint ? ` ${dim(`[${hint}]`)}` : ''}: `

function describe(ids, all, { long: longSet } = {}) {
  const value = selectionValue(ids, all, { long: longSet })
  if (value === 'all') return `all ${all.length}`
  if (value === 'none') return 'none'
  if (value === 'long') return `the ${ids.length} that read long prompts`
  return `${ids.length} of ${all.length}`
}

function textLine(id, index, chosen) {
  const model = MODELS[id]
  const tags = [`reads ~${kTokens(readsTokens(id, chatRoute))} tokens`, model.vision ? 'images' : null, model.reasoning ? 'reasoning' : null].filter(Boolean).join(', ')
  return `   ${paint(96, `${String(index + 1).padStart(2)})`)} ${mark(chosen.includes(id))} ${id}  ${dim(`${model.name.replace(/ \(web\)$/, '')} - ${tags}`)}`
}

const mark = (on) => (on ? paint(32, '[x]') : dim('[ ]'))

function imageLine(id, index, chosen) {
  return `   ${paint(96, `${String(index + 1).padStart(2)})`)} ${mark(chosen.includes(id))} ${id}  ${dim(imageName(id))}`
}

function list() {
  const text = visibleTextModels(process.env, chatRoute)
  const images = visibleImageModels(process.env)
  section(`Text models (${describe(text, textIds, { long })})`)
  textIds.forEach((id, i) => console.log(textLine(id, i, text)))
  section(`Image models (${describe(images, imageIds)})`)
  imageIds.forEach((id, i) => console.log(imageLine(id, i, images)))
}

async function pick(rl, ids, chosen, line) {
  ids.forEach((id, i) => console.log(line(id, i, chosen)))
  for (;;) {
    console.log(dim('  Type the numbers to show, for example 1,3-5. Enter keeps the marked ones.'))
    const answer = (await rl.question(prompt('Models to show', 'Enter keeps them'))).trim()
    if (!answer) return chosen
    const indexes = parseNumbers(answer, ids.length)
    if (indexes) return indexes.map((i) => ids[i])
    console.log(`  ${paint(33, '[!]')}  use numbers from 1 to ${ids.length}, separated by commas, or ranges like 3-5`)
  }
}

/**
 * A line reader that also works with piped input (readline/promises loses
 * lines that arrive before the question is asked).
 */
function lineReader() {
  const rl = createInterface({ input: process.stdin, terminal: false })
  const lines = []
  const waiting = []
  let ended = false
  rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)))
  rl.on('close', () => {
    ended = true
    while (waiting.length) waiting.shift()('')
  })
  return {
    question(prompt) {
      process.stdout.write(prompt)
      if (lines.length) return Promise.resolve(lines.shift())
      if (ended) return Promise.resolve('')
      return new Promise((resolve) => waiting.push(resolve))
    },
    close: () => rl.close(),
  }
}

async function ask() {
  const rl = lineReader()
  try {
    let text = visibleTextModels(process.env, chatRoute)
    let images = visibleImageModels(process.env)
    console.log(dim('  Hidden models are only left out of the lists your apps see; nothing else changes.'))
    section(`Text models (now: ${describe(text, textIds, { long })})`)
    option(1, `All ${textIds.length}`)
    option(2, `Only the ${long.length} that read long prompts`, `(${kTokens(LONG_CONTEXT_TOKENS)}+ tokens: ${long.join(', ')}; the default)`)
    option(3, 'Choose them one by one')
    option(0, 'Back', '(change nothing)')
    const textChoice = (await rl.question(prompt('Choose', 'Enter keeps it as it is'))).trim()
    if (textChoice === '0') return null
    if (textChoice === '1') text = textIds
    else if (textChoice === '2') text = long
    else if (textChoice === '3') text = await pick(rl, textIds, text, textLine)

    section(`Image models (now: ${describe(images, imageIds)})`)
    option(1, `All ${imageIds.length}`, '(the default)')
    option(2, 'None')
    option(3, 'Choose them one by one')
    option(0, 'Back', '(change nothing)')
    const imageChoice = (await rl.question(prompt('Choose', 'Enter keeps it as it is'))).trim()
    if (imageChoice === '0') return null
    if (imageChoice === '1') images = imageIds
    else if (imageChoice === '2') images = []
    else if (imageChoice === '3') images = await pick(rl, imageIds, images, imageLine)
    return { text, images }
  } finally {
    rl.close()
  }
}

function fromFlag(value, all, options) {
  const { ids, unknown } = parseSelection(value, all, options)
  if (unknown.length) throw new Error(`unknown model(s): ${unknown.join(', ')} (see --list)`)
  return ids ?? all
}

async function main() {
  if (args.includes('--list')) return list()
  let chosen
  if (flag('text') !== undefined || flag('images') !== undefined) {
    chosen = {
      text: flag('text') !== undefined ? fromFlag(flag('text'), textIds, { long }) : visibleTextModels(process.env, chatRoute),
      images: flag('images') !== undefined ? fromFlag(flag('images'), imageIds) : visibleImageModels(process.env),
    }
  } else {
    chosen = await ask()
    if (!chosen) {
      console.log(dim('  nothing changed'))
      process.exitCode = BACK
      return
    }
  }
  const values = {
    VENICE_WEB_MODELS: selectionValue(chosen.text, textIds, { long }),
    VENICE_WEB_IMAGE_MODELS: selectionValue(chosen.images, imageIds),
  }
  // the defaults (long text models, all image models): drop the line instead of writing it
  if (values.VENICE_WEB_MODELS === 'long') values.VENICE_WEB_MODELS = null
  if (values.VENICE_WEB_IMAGE_MODELS === 'all') values.VENICE_WEB_IMAGE_MODELS = null
  const file = writeEnvValues(values, envFilePath())
  console.log(`\n  ${paint(32, '[ok]')} text models: ${describe(chosen.text, textIds, { long })}; image models: ${describe(chosen.images, imageIds)}`)
  console.log(dim(`  saved in ${file}`))
  if (!chosen.text.length) console.log(`  ${paint(33, '[!]')}  with no text model listed, apps show nothing to chat with`)
}

main().catch((error) => {
  console.error(`error: ${error.message}`)
  process.exit(1)
})
