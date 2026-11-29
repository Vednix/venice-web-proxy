#!/usr/bin/env node
/**
 * venice-web log-settings - what the proxy log keeps, and clearing it.
 *
 * By default the log keeps times, models, tool names and sizes, never what
 * you or the model wrote. VENICE_WEB_LOG_CONTENT=1 in the settings file adds
 * the start of each answer, tool arguments, the judge's reason and image
 * prompts, for troubleshooting. Restart the proxy after changing it (the
 * installer menus do).
 *
 *   node src/log-settings.mjs                 # asks
 *   node src/log-settings.mjs --status        # prints on or off
 *   node src/log-settings.mjs --on | --off
 *   node src/log-settings.mjs --clear         # empties proxy.log, deletes debug.log
 *   node src/log-settings.mjs --log-file <path> ...   # the log the installer uses
 *
 * Exits with 0 when the setting changed (the menus restart the proxy), with 3
 * for "Back" or anything that needs no restart (clearing).
 */
import './lib/load-env.mjs'
import { createInterface } from 'node:readline'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { configDir, logContent } from './lib/config.mjs'
import { envFilePath, writeEnvValues } from './lib/env.mjs'
import { hasConversationText } from './lib/log.mjs'

const BACK = 3
const KEY = 'VENICE_WEB_LOG_CONTENT'
const args = process.argv.slice(2)
const flag = (name) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : undefined
}
const logFile = flag('log-file') || process.env.VENICE_WEB_LOG_FILE || path.join(configDir, 'proxy.log')
const debugFile = path.join(configDir, 'debug.log')

const tty = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code, text) => (tty ? `\x1b[${code}m${text}\x1b[0m` : text)
const dim = (text) => paint(90, text)
const ok = (text) => console.log(`  ${paint(32, '[ok]')} ${text}`)
const caution = (text) => console.log(`  ${paint(33, '[!]')}  ${text}`)
const section = (title) => console.log(`\n   ${paint(36, title)}`)
const option = (key, text, hint = '') => console.log(`    ${paint(96, `${key})`)} ${text}${hint ? `  ${dim(hint)}` : ''}`)
const prompt = (question, hint) => `  ${paint(1, `> ${question}`)}${hint ? ` ${dim(`[${hint}]`)}` : ''}: `

function read(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function setContent(on) {
  const file = writeEnvValues({ [KEY]: on ? '1' : null }, envFilePath())
  ok(on ? 'the log now keeps the start of answers, tool arguments and prompts' : 'the log keeps no conversation text')
  console.log(dim(`  saved in ${file}; it applies once the proxy restarts`))
}

function clear() {
  let cleared = false
  if (existsSync(logFile)) {
    writeFileSync(logFile, '')
    cleared = true
  }
  if (existsSync(debugFile)) {
    rmSync(debugFile, { force: true })
    cleared = true
  }
  ok(cleared ? 'the log is empty' : 'there was no log to clear')
}

async function ask() {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false })
  const question = (text) =>
    new Promise((resolve) => {
      process.stdout.write(text)
      rl.once('line', resolve)
      rl.once('close', () => resolve(''))
    })
  try {
    section('What the log keeps')
    if (logContent) console.log(`   Now: ${paint(33, 'conversation text too')} ${dim('(the start of answers, tool arguments, prompts)')}`)
    else console.log(`   Now: ${paint(32, 'no conversation text')} ${dim('(times, models, tool names and sizes only)')}`)
    if (!logContent && hasConversationText(read(logFile))) caution('older lines in the log still hold conversation text; clear the log to remove them')
    if (existsSync(debugFile)) caution(`${debugFile} holds full model replies (VENICE_WEB_DEBUG); clearing the log deletes it`)
    section('What do you want to do?')
    if (logContent) option(1, 'Stop saving conversation text', '(the default)')
    else option(1, 'Save conversation text too', '(only while looking into a problem)')
    option(2, 'Clear the log')
    option(0, 'Back')
    const choice = (await question(prompt('Choose', '0'))).trim()
    if (choice === '1') {
      setContent(!logContent)
      return true
    }
    if (choice === '2') clear()
    return false
  } finally {
    rl.close()
  }
}

async function main() {
  if (args.includes('--status')) return console.log(logContent ? 'on' : 'off')
  if (args.includes('--on')) return setContent(true)
  if (args.includes('--off')) return setContent(false)
  if (args.includes('--clear')) {
    clear()
    process.exitCode = BACK
    return
  }
  if (!(await ask())) process.exitCode = BACK
}

main().catch((error) => {
  console.error(`error: ${error.message}`)
  process.exitCode = 1
})
