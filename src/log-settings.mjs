#!/usr/bin/env node
/**
 * venice-web log-settings - the proxy's log level, and deleting the log.
 *
 * VENICE_WEB_LOG_LEVEL (src/lib/config.mjs):
 *   standard  every request as times, models, tool names and sizes; no
 *             message text (the default)
 *   full      also prompts, replies and tool arguments, in plain text
 *   errors    problems and warnings only
 *   off       nothing at all
 * Restart the proxy after changing it (the installer menus do).
 *
 *   node src/log-settings.mjs                 # asks
 *   node src/log-settings.mjs --status        # prints the level
 *   node src/log-settings.mjs --level errors
 *   node src/log-settings.mjs --clear         # empties proxy.log, deletes debug.log
 *   node src/log-settings.mjs --log-file <path> ...   # the log the installer uses
 *
 * Exits with 0 when the level changed (the menus restart the proxy), with 3
 * for "Back" or anything that needs no restart (deleting).
 */
import './lib/load-env.mjs'
import { createInterface } from 'node:readline'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { LOG_LEVELS, configDir, logLevel } from './lib/config.mjs'
import { envFilePath, writeEnvValues } from './lib/env.mjs'
import { hasConversationText } from './lib/log.mjs'

const BACK = 3
const args = process.argv.slice(2)
const flag = (name) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : undefined
}
const logFile = flag('log-file') || process.env.VENICE_WEB_LOG_FILE || path.join(configDir, 'proxy.log')
const debugFile = path.join(configDir, 'debug.log')

const LEVELS = {
  standard: ['Standard', 'requests and errors, without message text', 'recommended'],
  full: ['Full', 'also prompts, replies and tool arguments, in plain text', 'troubleshooting only'],
  errors: ['Errors only', 'problems and warnings'],
  off: ['Off', 'nothing at all'],
}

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

function setLevel(level) {
  // one setting: the first names of the switches are taken out
  const file = writeEnvValues({ VENICE_WEB_LOG_LEVEL: level === 'standard' ? null : level, VENICE_WEB_LOG: null, VENICE_WEB_LOG_CONTENT: null }, envFilePath())
  ok(`log level: ${LEVELS[level][0]}`)
  console.log(dim(`  saved in ${file}; applies when the proxy restarts`))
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
  ok(cleared ? 'log files deleted' : 'there were no log files to delete')
}

async function ask() {
  // lines are buffered, so piped answers are not lost between two questions
  const rl = createInterface({ input: process.stdin, terminal: false })
  const lines = []
  const waiting = []
  let ended = false
  rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)))
  rl.on('close', () => {
    ended = true
    while (waiting.length) waiting.shift()('')
  })
  const question = (text) => {
    process.stdout.write(text)
    if (lines.length) return Promise.resolve(lines.shift())
    if (ended) return Promise.resolve('')
    return new Promise((resolve) => waiting.push(resolve))
  }
  try {
    const [name, about] = LEVELS[logLevel]
    section('Log level')
    console.log(`   Now: ${paint(logLevel === 'full' ? 33 : 32, name)} ${dim(`(${about})`)}`)
    const old = read(logFile)
    if (logLevel !== 'full' && hasConversationText(old)) caution('older log lines still hold message text; pick "Delete log files" to remove them')
    if (existsSync(debugFile)) caution(`${debugFile} holds full model replies (VENICE_WEB_DEBUG); "Delete log files" deletes it too`)
    section('Choose a log level')
    LOG_LEVELS.forEach((level, i) => {
      const [label, text, tag] = LEVELS[level]
      const tags = [tag, level === logLevel && 'current'].filter(Boolean)
      option(i + 1, `${label.padEnd(13)}${dim(text)}`, tags.length ? `(${tags.join(', ')})` : '')
    })
    option(LOG_LEVELS.length + 1, 'Delete log files')
    option(0, 'Back')
    const index = Number((await question(prompt('Choose', '0'))).trim()) - 1
    if (index === LOG_LEVELS.length) clear()
    const level = LOG_LEVELS[index]
    if (!level || level === logLevel) return false
    setLevel(level)
    // leaving "full", or turning the log off: what the log holds now can go
    const leftover = level === 'off' ? old.trim() || existsSync(debugFile) : level !== 'full' && (hasConversationText(old) || existsSync(debugFile))
    if (leftover) {
      const answer = (await question(prompt('Also delete the current log files?', 'Y/n'))).trim()
      if (!/^n/i.test(answer)) clear()
    }
    return true
    return false
  } finally {
    rl.close()
  }
}

async function main() {
  if (args.includes('--status')) return console.log(logLevel)
  const level = flag('level')
  if (level !== undefined) {
    if (!LOG_LEVELS.includes(level)) throw new Error(`unknown log level: ${level} (${LOG_LEVELS.join(', ')})`)
    return setLevel(level)
  }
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
