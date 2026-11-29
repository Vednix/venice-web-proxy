/**
 * Tiny logger. Requests are logged in a compact, greppable form so users can
 * see exactly which tools the model asked for, and when a retry kicked in.
 */
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { format } from 'node:util'
import { configDir, debug } from './config.mjs'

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

export function log(...parts) {
  console.log(stamp(), ...parts)
  toFile([stamp(), ...parts])
}

export function warn(...parts) {
  console.warn(stamp(), ...parts)
  toFile([stamp(), ...parts])
}

export function fail(...parts) {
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
