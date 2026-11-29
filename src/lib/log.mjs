/**
 * Tiny logger. Requests are logged in a compact, greppable form so users can
 * see exactly which tools the model asked for, and when a retry kicked in.
 */
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { format } from 'node:util'
import { configDir, debug, logContent } from './config.mjs'

const stamp = () => new Date().toISOString()

/**
 * `VENICE_WEB_LOG_FILE`: also append every line to this file. For service
 * managers that cannot redirect output to a file themselves (the Windows
 * Task Scheduler launcher of install.ps1); systemd and launchd use their own.
 */
const logFile = process.env.VENICE_WEB_LOG_FILE

function toFile(parts) {
  if (!logFile) return
  try {
    appendFileSync(logFile, `${format(...parts)}\n`)
  } catch {
    /* logging must never break a request */
  }
}

// the proxy sets its VENICE_WEB_LOG_LEVEL; other commands print everything
let level = 'standard'

/** `off`, `errors` (warn and fail only), `standard` or `full` (config.mjs). */
export function setLogLevel(value) {
  level = value
}

export function log(...parts) {
  if (level === 'off' || level === 'errors') return
  console.log(stamp(), ...parts)
  toFile([stamp(), ...parts])
}

export function warn(...parts) {
  if (level === 'off') return
  console.warn(stamp(), ...parts)
  toFile([stamp(), ...parts])
}

export function fail(...parts) {
  if (level === 'off') return
  console.error(stamp(), ...parts)
  toFile([stamp(), ...parts])
}

/** Full raw model output, only when VENICE_WEB_DEBUG=1. */
export function debugRaw(label, text) {
  if (!debug) return
  try {
    appendFileSync(path.join(configDir, 'debug.log'), `\n===== ${stamp()} ${label}\n${text}\n`)
  } catch {
    /* logging must never break a request */
  }
}

export const preview = (value, length = 140) => JSON.stringify(String(value ?? '').slice(0, length))

/**
 * What a log line says about something a person or a model wrote: its start
 * at VENICE_WEB_LOG_LEVEL=full, otherwise only its length. Use this, not
 * `preview()`, for answers, tool arguments, prompts and the judge's reason.
 */
export const excerpt = (value, length = 140, show = logContent) => {
  const text = String(value ?? '')
  return show ? preview(text, length) : `[${text.length} characters]`
}

/**
 * Whether log text holds conversation text the way older versions (or
 * VENICE_WEB_LOG_LEVEL=full) wrote it: tool arguments, an answer's start, the
 * judge's reason, an image prompt.
 */
export function hasConversationText(text) {
  return /<- tools: .*\((?!\d+ characters\))|• text: "|~ judge: \w+ \(|~ judge: unreadable verdict "|-> (?:image|edit) .*• (?:prompt )?"/.test(String(text ?? ''))
}
