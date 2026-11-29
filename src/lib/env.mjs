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
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Where the session file, the settings and the log live. */
export function defaultConfigDir(env = process.env) {
  return path.resolve(env.VENICE_WEB_CONFIG_DIR ?? path.join(env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'opencode', 'venice-web'))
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
