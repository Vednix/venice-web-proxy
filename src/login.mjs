#!/usr/bin/env node
/**
 * venice-web login - stores the venice.ai web session (Clerk `__client` cookie)
 * in a local session file. Nothing is sent anywhere except venice.ai/Clerk.
 *
 *   node src/login.mjs                                  # auto-detect browser
 *   node src/login.mjs --browser brave --profile Default
 *   node src/login.mjs --cookie "__client=…" --ua "Mozilla/5.0 …"
 *   node src/login.mjs --cookie - --ua "Mozilla/5.0 …"   # cookie on stdin, out of `ps`
 *   node src/login.mjs --window [edge|chrome|brave|chromium]   # sign in in a browser window
 *   node src/login.mjs --list-browsers                   # browsers --window can open (JSON)
 *   node src/login.mjs --print                          # also print the UA to copy
 */
import './lib/load-env.mjs'
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { clerkBase, clerkVersion, defaultUserAgent, sessionFile } from './lib/config.mjs'
import { findCookies, clientFromString } from './lib/cookies.mjs'
import { findBrowsers, signInWithBrowser } from './lib/browser-signin.mjs'
import { log } from './lib/log.mjs'

// what a person reads after signing in: the [ok]/[i]/[!]/[x] marks of the doctor, no timestamps
const tty = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code, text) => (tty ? `\x1b[${code}m${text}\x1b[0m` : text)
const done = (text) => console.log(`  ${paint(32, '[ok]')} ${text}`)
const info = (text) => console.log(`  ${paint(90, `[i]  ${text}`)}`)
const caution = (text) => console.log(`  ${paint(33, `[!]  ${text}`)}`)

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}

const options = {
  browser: flag('browser'),
  profile: flag('profile'),
  cookie: flag('cookie'),
  userAgent: flag('ua'),
}

const requestHeaders = (client, userAgent) => ({
  'user-agent': userAgent,
  origin: 'https://venice.ai',
  referer: 'https://venice.ai/',
  cookie: `__client=${client}`,
})

/** Verifies the cookie against Clerk and returns the active session + user. */
async function resolveAccount(client, userAgent) {
  const headers = requestHeaders(client, userAgent)
  const response = await fetch(`${clerkBase}/v1/client${clerkVersion}`, { headers, redirect: 'error' })
  if (!response.ok) throw new Error(`Clerk rejected the session (HTTP ${response.status}); sign in to venice.ai again`)
  const data = await response.json()
  const sessions = (data.response?.sessions ?? data.client?.sessions ?? []).filter((item) => item.status === 'active')
  const session = sessions[0]
  if (!session) throw new Error('no active Venice session found in those cookies')
  const user = session.user ?? {}
  const email =
    user.email_addresses?.find((item) => item.id === user.primary_email_address_id)?.email_address ?? user.id ?? 'unknown'
  return { session, email, uid: user.id }
}

async function mint(client, userAgent, sessionId) {
  const response = await fetch(`${clerkBase}/v1/client/sessions/${sessionId}/tokens${clerkVersion}`, {
    method: 'POST',
    headers: { ...requestHeaders(client, userAgent), 'content-type': 'application/x-www-form-urlencoded' },
    body: 'organization_id=&tab_state=focused&force_origin=true',
  })
  if (!response.ok) throw new Error(`could not mint a session token (HTTP ${response.status})`)
  const { jwt } = await response.json()
  const claims = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'))
  return { jwt, expires: claims.exp * 1000 }
}

/** All of stdin as text (for `--cookie -`). */
async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8').trim()
}

/** `--window [id]`: the browser to open, the first one found when no id is given. */
function pickBrowser(wanted) {
  const browsers = findBrowsers()
  if (!browsers.length) throw new Error('no Edge, Chrome, Brave or Chromium found; paste the cookie instead (--cookie)')
  if (!wanted || wanted.startsWith('--')) return browsers[0]
  const browser = browsers.find((item) => item.id === wanted)
  if (!browser) throw new Error(`${wanted} not found; installed: ${browsers.map((item) => item.id).join(', ')}`)
  return browser
}

async function main() {
  if (args.includes('--list-browsers')) {
    process.stdout.write(`${JSON.stringify(findBrowsers().map(({ id, label }) => ({ id, label })))}\n`)
    return
  }
  if (args.includes('--window')) {
    const browser = pickBrowser(flag('window'))
    const found = await signInWithBrowser(browser, {
      onReady: () => info(`a ${browser.label} window is open: once you are signed in to your account there, close that window to continue.`),
    })
    options.cookie = found.client
    options.userAgent ??= found.userAgent
  }
  if (options.cookie === '-') options.cookie = await readStdin()
  let client = options.cookie ? clientFromString(options.cookie) : null
  let userAgent = options.userAgent
  let source = args.includes('--window') ? 'browser window' : 'manual'

  if (!client) {
    const found = findCookies({ browser: options.browser, profile: options.profile })
    client = found.client
    userAgent ??= found.userAgent
    source = found.source
  }
  userAgent ??= defaultUserAgent

  if (args.includes('--print')) log(`User-Agent: ${userAgent}`)

  const { session, email, uid } = await resolveAccount(client, userAgent)
  const { jwt, expires } = await mint(client, userAgent, session.id)

  const state = { version: 1, source, userAgent, client, uid, sessionId: session.id, email, access: jwt, expires }
  mkdirSync(path.dirname(sessionFile), { recursive: true })
  const tmp = `${sessionFile}.${randomUUID()}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 1), { mode: 0o600 })
  renameSync(tmp, sessionFile)
  chmodSync(sessionFile, 0o600)

  done(`signed in as ${email} (via ${source})`)
  info(`sign-in file: ${sessionFile}`)
  caution('keep this file private: it holds a live login cookie.')
}

main().catch((error) => {
  console.error(`  ${paint(31, `[x]  sign-in failed: ${error.message}`)}`)
  process.exitCode = 1
})
