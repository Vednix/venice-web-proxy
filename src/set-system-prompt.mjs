#!/usr/bin/env node
/**
 * venice-web set-system-prompt - the system prompt the proxy adds to chat
 * requests that bring none (VENICE_WEB_SYSTEM_PROMPT, and per model
 * VENICE_WEB_SYSTEM_PROMPT_<MODEL>; see src/lib/system-prompt.mjs). Writes
 * the settings file; restart the proxy afterwards (the installer menus do).
 *
 *   node src/set-system-prompt.mjs                          # asks
 *   node src/set-system-prompt.mjs --all "Answer in Portuguese."
 *   node src/set-system-prompt.mjs --model qwen3-6-27b "You review code."
 *   node src/set-system-prompt.mjs --model qwen3-6-27b --remove
 *   node src/set-system-prompt.mjs --list
 *
 * Exits with 3 when "Back" is picked (nothing written), so the menus skip the
 * restart. A prompt is one line: \n in it stands for a line break, and
 * @path/to/file.txt reads a longer prompt from a file at each request.
 */
import './lib/load-env.mjs'
import { createInterface } from 'node:readline'
import { envFilePath, writeEnvValues } from './lib/env.mjs'
import { MODELS, followsSystemPrompt } from './lib/models.mjs'
import { SYSTEM_PROMPT_KEY, systemPromptKey } from './lib/system-prompt.mjs'

const BACK = 3
const args = process.argv.slice(2)
const flag = (name) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : undefined
}

const tty = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code, text) => (tty ? `\x1b[${code}m${text}\x1b[0m` : text)
const dim = (text) => paint(90, text)
const section = (title) => console.log(`\n   ${paint(36, title)}`)
const option = (key, text, hint = '') => console.log(`    ${paint(96, `${key})`)} ${text}${hint ? `  ${dim(hint)}` : ''}`)
const prompt = (question, hint) => `  ${paint(1, `> ${question}`)}${hint ? ` ${dim(`[${hint}]`)}` : ''}: `
const short = (text) => (text.length > 70 ? `${text.slice(0, 67)}...` : text)

const ids = Object.keys(MODELS)
// models that ignore a custom system prompt are not offered (scripts/check-system-prompt.mjs)
const choosable = ids.filter(followsSystemPrompt)
const skipped = ids.filter((id) => !followsSystemPrompt(id))

/** A value as the settings file keeps it: quotes around it would be taken off on reading. */
const asSetting = (text) => {
  const value = String(text).replace(/\r?\n/g, '\\n').trim()
  return /^(['"]).*\1$/.test(value) ? `"${value}"` : value
}

function current() {
  const general = process.env[SYSTEM_PROMPT_KEY] ?? ''
  const perModel = ids.map((id) => [id, process.env[systemPromptKey(id)] ?? '']).filter(([, value]) => value)
  return { general, perModel }
}

function show() {
  const { general, perModel } = current()
  section('System prompt for apps that send none')
  console.log(`   ${dim('Every model'.padEnd(34))} ${general ? short(general) : dim('none')}`)
  for (const [id, value] of perModel) console.log(`   ${dim(id.padEnd(34))} ${short(value)}`)
}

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
    question(text) {
      process.stdout.write(text)
      if (lines.length) return Promise.resolve(lines.shift())
      if (ended) return Promise.resolve('')
      return new Promise((resolve) => waiting.push(resolve))
    },
    close: () => rl.close(),
  }
}

function save(values) {
  const file = writeEnvValues(values, envFilePath())
  console.log(dim(`  saved in ${file}`))
}

async function askPrompt(rl, label) {
  console.log(dim('  One line. \\n starts a new line; @C:\\path\\prompt.txt (or @/path/prompt.txt) reads it from a file.'))
  console.log(dim('  It is only used when the app sends no system prompt of its own.'))
  return (await rl.question(prompt(`Prompt for ${label}`, 'Enter: back'))).trim()
}

async function pickModel(rl) {
  choosable.forEach((id, i) => {
    const value = process.env[systemPromptKey(id)]
    console.log(`   ${paint(96, `${String(i + 1).padStart(2)})`)} ${id}${value ? `  ${dim(short(value))}` : ''}`)
  })
  if (skipped.length) console.log(dim(`  Not listed (they ignore a system prompt): ${skipped.join(', ')}`))
  const answer = (await rl.question(prompt('Model number', 'Enter: back'))).trim()
  const index = Number(answer) - 1
  return Number.isInteger(index) && index >= 0 && index < choosable.length ? choosable[index] : null
}

async function ask() {
  const rl = lineReader()
  try {
    show()
    const { general, perModel } = current()
    section('What do you want to do?')
    option(1, 'Set the prompt for every model', skipped.length ? `(except the ${skipped.length} that ignore one)` : '')
    option(2, 'Set the prompt for one model', '(wins over the one for every model)')
    if (general || perModel.length) option(3, 'Remove a prompt')
    option(0, 'Back', '(change nothing)')
    const choice = (await rl.question(prompt('Choose', '0'))).trim()
    if (choice === '1') {
      const text = await askPrompt(rl, 'every model')
      if (!text) return false
      save({ [SYSTEM_PROMPT_KEY]: asSetting(text) })
      console.log(`  ${paint(32, '[ok]')} every model: ${short(text)}`)
      return true
    }
    if (choice === '2') {
      const id = await pickModel(rl)
      if (!id) return false
      const text = await askPrompt(rl, id)
      if (!text) return false
      save({ [systemPromptKey(id)]: asSetting(text) })
      console.log(`  ${paint(32, '[ok]')} ${id}: ${short(text)}`)
      return true
    }
    if (choice === '3' && (general || perModel.length)) {
      const entries = [...(general ? [['every model', SYSTEM_PROMPT_KEY, general]] : []), ...perModel.map(([id, value]) => [id, systemPromptKey(id), value])]
      section('Which one?')
      entries.forEach(([label, , value], i) => option(i + 1, label, short(value)))
      option(0, 'Back')
      const index = Number((await rl.question(prompt('Choose', '0'))).trim()) - 1
      if (!(index >= 0 && index < entries.length)) return false
      save({ [entries[index][1]]: null })
      console.log(`  ${paint(32, '[ok]')} removed the prompt for ${entries[index][0]}`)
      return true
    }
    return false
  } finally {
    rl.close()
  }
}

async function main() {
  if (args.includes('--list')) return show()
  const model = flag('model')
  if (model !== undefined && !MODELS[model]) throw new Error(`unknown model: ${model}`)
  if (model && !followsSystemPrompt(model) && !args.includes('--remove')) throw new Error(`${model} ignores a custom system prompt (docs/MODELS.md); the proxy adds none to it`)
  const key = model ? systemPromptKey(model) : SYSTEM_PROMPT_KEY
  if (args.includes('--remove')) return save({ [key]: null })
  const text = model ? args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--model').join(' ') : flag('all')
  if (text !== undefined && (model || args.includes('--all'))) {
    if (!text.trim()) throw new Error('the prompt is empty (use --remove to take it out)')
    return save({ [key]: asSetting(text) })
  }
  if (!(await ask())) {
    console.log(dim('  nothing changed'))
    process.exitCode = BACK
  }
}

main().catch((error) => {
  console.error(`error: ${error.message}`)
  process.exitCode = 1
})
