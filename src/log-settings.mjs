#!/usr/bin/env node
/**
 * venice-web log-settings - whether the proxy keeps a log, what it keeps,
 * and clearing it.
 *
 * By default the log keeps times, models, tool names and sizes, never what
 * you or the model wrote. VENICE_WEB_LOG_CONTENT=1 in the settings file adds
 * the start of each answer, tool arguments, the judge's reason and image
 * prompts, for troubleshooting. VENICE_WEB_LOG=off turns the log off
 * completely. Restart the proxy after changing either (the installer menus do).
 *
 *   node src/log-settings.mjs                 # asks
 *   node src/log-settings.mjs --status        # e.g. "log on, conversation text off"
 *   node src/log-settings.mjs --on | --off    # conversation text
 *   node src/log-settings.mjs --disable | --enable   # the whole log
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
import { configDir, logContent, logEnabled } from './lib/config.mjs'
import { envFilePath, writeEnvValues } from './lib/env.mjs'
import { hasConversationText } from './lib/log.mjs'

const BACK = 3
const KEY = 'VENICE_WEB_LOG_CONTENT'
const LOG_KEY = 'VENICE_WEB_LOG'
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
  ok(on ? 'message logging enabled' : 'message logging disabled')
  console.log(dim(`  saved in ${file}; applies when the proxy restarts`))
}

function setLog(on) {
  const file = writeEnvValues({ [LOG_KEY]: on ? null : 'off' }, envFilePath())
  ok(on ? 'logging enabled' : 'logging disabled')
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
    section('Logging settings')
    if (!logEnabled) console.log(`   Logging:         ${paint(32, 'disabled')} ${dim('(nothing is written)')}`)
    else console.log(`   Logging:         enabled ${dim('(times, models, tool names, sizes, errors)')}`)
    if (logEnabled) console.log(`   Message logging: ${logContent ? paint(33, 'enabled') : paint(32, 'disabled')} ${dim('(prompts, replies and tool arguments in plain text)')}`)
    if (!logEnabled && read(logFile).trim()) caution('the log file still holds lines from before logging was disabled; pick "Delete log files" to remove them')
    else if (!logContent && hasConversationText(read(logFile))) caution('older log lines still hold message text; pick "Delete log files" to remove them')
    if (existsSync(debugFile)) caution(`${debugFile} holds full model replies (VENICE_WEB_DEBUG); "Delete log files" deletes it too`)
    section('What do you want to do?')
    const choices = []
    if (logEnabled) {
      if (logContent) choices.push(['Disable message logging', '(recommended)', 'content'])
      else choices.push(['Enable message logging', '(plain text; only while troubleshooting)', 'content'])
      choices.push(['Disable logging', '(write nothing, not even errors)', 'log'])
    } else choices.push(['Enable logging', '(without message text)', 'log'])
    choices.push(['Delete log files', '', 'clear'])
    choices.forEach(([label, hint], i) => option(i + 1, label, hint))
    option(0, 'Back')
    const picked = choices[Number((await question(prompt('Choose', '0'))).trim()) - 1]?.[2]
    if (picked === 'content') {
      setContent(!logContent)
      return true
    }
    if (picked === 'log') {
      setLog(!logEnabled)
      if (logEnabled && (existsSync(logFile) || existsSync(debugFile))) {
        const answer = (await question(prompt('Also delete the current log files?', 'Y/n'))).trim()
        if (!/^n/i.test(answer)) clear()
      }
      return true
    }
    if (picked === 'clear') clear()
    return false
  } finally {
    rl.close()
  }
}

async function main() {
  if (args.includes('--status')) return console.log(`log ${logEnabled ? 'on' : 'off'}, conversation text ${logContent ? 'on' : 'off'}`)
  if (args.includes('--on')) return setContent(true)
  if (args.includes('--off')) return setContent(false)
  if (args.includes('--disable')) return setLog(false)
  if (args.includes('--enable')) return setLog(true)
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
