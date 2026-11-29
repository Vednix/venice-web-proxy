/**
 * The settings file: `<config dir>/env`, plain `KEY=value` lines that the
 * installer writes (host, port, API key) and the user may edit.
 *
 * The entry points load it before anything reads the environment (see
 * `load-env.mjs`), so the same file works under systemd, launchd, Windows and
 * a terminal, without a unit file holding secrets. Only `VENICE_WEB_*` keys
 * are taken, and a variable that is already set wins over the file.
 * `VENICE_WEB_ENV_FILE` names another file; an empty value loads none.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Where the session file, the settings and the log live:
 * `~/.config/venice-web-proxy`. Installs from before the rename kept them in
 * `~/.config/opencode/venice-web`; that folder is used while it is the only
 * one (the installers move it on the next install or update).
 */
export function defaultConfigDir(env = process.env, exists = existsSync) {
  if (env.VENICE_WEB_CONFIG_DIR) return path.resolve(env.VENICE_WEB_CONFIG_DIR)
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  const current = path.resolve(base, 'venice-web-proxy')
  const legacy = path.resolve(base, 'opencode', 'venice-web')
  return !exists(current) && exists(legacy) ? legacy : current
}

export function envFilePath(env = process.env) {
  if (env.VENICE_WEB_ENV_FILE !== undefined) return env.VENICE_WEB_ENV_FILE || null
  return path.join(defaultConfigDir(env), 'env')
}

/** `KEY=value` lines to an object: comments, blanks and other prefixes are skipped, one pair of quotes is removed. */
export function parseEnvFile(text) {
  const values = {}
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(?:export\s+)?(VENICE_WEB_[A-Z0-9_]+)\s*=\s*(.*)$/.exec(line)
    if (!match) continue
    let value = match[2]
    if (/^(['"]).*\1$/.test(value) && value.length >= 2) value = value.slice(1, -1)
    values[match[1]] = value
  }
  return values
}

/** Copies the file's settings into `env` where unset. Returns the keys it set. */
export function loadEnvFile(env = process.env, file = envFilePath(env)) {
  if (!file) return []
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw new Error(`${file}: ${error.message}`)
  }
  const loaded = []
  for (const [key, value] of Object.entries(parseEnvFile(text))) {
    if (key === 'VENICE_WEB_CONFIG_DIR' || key === 'VENICE_WEB_ENV_FILE' || env[key] !== undefined) continue
    env[key] = value
    loaded.push(key)
  }
  return loaded
}

/**
 * `text` with `values` set: each key's line is replaced in place (or appended),
 * a null value removes it; comments and other lines stay as they are.
 */
export function updateEnvText(text, values) {
  const lines = String(text ?? '').split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  const pending = new Map(Object.entries(values))
  const out = []
  for (const line of lines) {
    const key = /^\s*(?:export\s+)?(VENICE_WEB_[A-Z0-9_]+)\s*=/.exec(line)?.[1]
    if (key && pending.has(key)) {
      const value = pending.get(key)
      pending.delete(key)
      if (value !== null && value !== undefined) out.push(`${key}=${value}`)
      continue
    }
    if (key && Object.hasOwn(values, key)) continue // a second line for the same key
    out.push(line)
  }
  for (const [key, value] of pending) if (value !== null && value !== undefined) out.push(`${key}=${value}`)
  return out.length ? `${out.join('\n')}\n` : ''
}

/** Writes `values` into the settings file (created with mode 600 if missing). */
export function writeEnvValues(values, file = envFilePath()) {
  if (!file) throw new Error('no settings file (VENICE_WEB_ENV_FILE is empty)')
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, updateEnvText(text, values), { mode: 0o600 })
  renameSync(tmp, file)
  try {
    chmodSync(file, 0o600)
  } catch {
    /* Windows */
  }
  return file
}
