#!/usr/bin/env node
/**
 * venice-web log-settings - the Logs menu: view the end of the proxy log,
 * change its log level, delete the log files.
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
 *   node src/log-settings.mjs --clear         # empties proxy.log; deletes debug.log, issue-report.md, the VENICE_WEB_DUMP file
 *   node src/log-settings.mjs --log-file <path> ...   # the log the installer uses
 *
 * Exits with 0 when the level changed (the menus restart the proxy), with 3
 * for "Back" or anything that needs no restart (deleting).
 */
import './lib/load-env.mjs'
import { createInterface } from 'node:readline'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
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

function size(file) {
  const bytes = statSync(file).size
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** The end of the log: the time without the date, problems in colour. */
function view(text) {
  section('Proxy log (last 40 lines)')
  const lines = text.split(/\r?\n/).filter(Boolean).slice(-40)
  if (!lines.length) return console.log(dim(`   ${logLevel === 'off' ? 'empty: the log level is Off' : 'empty'}`))
  for (const line of lines) {
    const match = /^\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d)[\d.]*Z\s(.*)$/.exec(line)
    const body = match ? match[2] : line
    const colour = /\b(error|failed|refused|blocked)\b/i.test(body) ? 31 : /\b(warn|warning|retry|retrying)\b|~ /i.test(body) ? 33 : 0
    console.log(`   ${match ? `${dim(match[1])} ` : ''}${colour ? paint(colour, body) : body}`)
  }
}

/**
 * Every file this program writes that holds log lines or requests: the log,
 * the raw replies (VENICE_WEB_DEBUG), the last diagnosis report (it copies
 * the end of the log) and a request dump (VENICE_WEB_DUMP).
 */
function logFiles() {
  const files = [logFile, path.join(configDir, 'proxy.log'), debugFile, path.join(configDir, 'issue-report.md'), process.env.VENICE_WEB_DUMP]
  return [...new Set(files.filter(Boolean).map((file) => path.resolve(file)))].filter((file) => existsSync(file))
}

function clear() {
  const files = logFiles()
  for (const file of files) {
    // the running proxy keeps appending to its log: empty it rather than delete it
    if (file === path.resolve(logFile)) writeFileSync(file, '')
    else rmSync(file, { force: true })
  }
  ok(files.length ? `deleted: ${files.map((file) => path.basename(file)).join(', ')}` : 'there were no log files to delete')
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
    for (;;) {
      const [name, about] = LEVELS[logLevel]
      const old = read(logFile)
      section('Logs')
      console.log(`   Log level: ${paint(logLevel === 'full' ? 33 : 32, name)} ${dim(`(${about})`)}`)
      console.log(`   Log file:  ${logFile} ${dim(existsSync(logFile) ? `(${size(logFile)})` : '(none yet)')}`)
      if (logLevel !== 'full' && hasConversationText(old)) caution('older log lines still hold message text; pick "Delete log files" to remove them')
      if (existsSync(debugFile)) caution(`${debugFile} holds full model replies (VENICE_WEB_DEBUG); "Delete log files" deletes it too`)
      console.log('')
      option(1, 'View the last 40 lines')
      option(2, 'Change the log level')
      option(3, 'Delete log files', '(the log, debug replies, the last diagnosis report)')
      option(0, 'Back')
      const choice = (await question(prompt('Choose', '0'))).trim()
      if (choice === '1') view(old)
      else if (choice === '3') clear()
      else if (choice === '2') {
        section('Choose a log level')
        LOG_LEVELS.forEach((level, i) => {
          const [label, text, tag] = LEVELS[level]
          const tags = [tag, level === logLevel && 'current'].filter(Boolean)
          option(i + 1, `${label.padEnd(13)}${dim(text)}`, tags.length ? `(${tags.join(', ')})` : '')
        })
        option(0, 'Back')
        const level = LOG_LEVELS[Number((await question(prompt('Choose', '0'))).trim()) - 1]
        if (!level || level === logLevel) continue
        setLevel(level)
        // Off: offer to delete every log file; leaving Full: the message text in them
        const files = logFiles().filter((file) => file !== path.resolve(logFile) || old.trim())
        const leftover = level === 'off' ? files.length : level !== 'full' && (hasConversationText(old) || existsSync(debugFile))
        if (leftover) {
          if (level === 'off') console.log(dim(`  log files of this program: ${files.map((file) => path.basename(file)).join(', ')}`))
          const answer = (await question(prompt(level === 'off' ? 'Delete all of them now?' : 'Also delete the current log files?', 'Y/n'))).trim()
          if (!/^n/i.test(answer)) clear()
        }
        return true
      } else return false
    }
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
