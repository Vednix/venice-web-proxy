#!/usr/bin/env node
/**
 * venice-web doctor - one command to answer "why doesn't it work?".
 *
 *   node src/doctor.mjs          # checks, each failure with what to do
 *   node src/doctor.mjs --fix    # also (re)generate the OpenCode provider entry
 *
 * The Cloudflare check is src/preflight.mjs, which works before signing in.
 * Whether the login still works is asked inside the running proxy
 * (`/health?check=venice`), so a cookie Clerk rotates on the way lands in
 * that process; only without a running proxy does doctor ask Clerk itself.
 */
import './lib/load-env.mjs'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apiKey, chatRoute, host, isLoopback, opencodeConfig, port, providerID, sessionFile, transport } from './lib/config.mjs'
import { curlTlsArgs, findCurl } from './lib/curl.mjs'
import { MODELS, configDrift, describeDrift, routeFor } from './lib/models.mjs'
import { warn } from './lib/log.mjs'
import { accountProblem, probeAccount } from './lib/venice.mjs'
import { visibleTextModels } from './lib/model-filter.mjs'
import { probe } from './preflight.mjs'

const args = process.argv.slice(2)
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/** Where the user fixes things: the Start menu on Windows, the installer menu elsewhere. */
export function menuHint(action, platform = process.platform, installDir = root) {
  if (platform === 'win32') return `open "Venice Web Proxy" in the Start menu and pick "${action}"`
  return `run  sh ${path.join(installDir, 'install.sh')}  and pick "${action}"`
}

/** The advice for each way the Venice login can fail. */
export function accountAdvice(state, platform = process.platform, installDir = root) {
  const signIn = menuHint('Sign in again', platform, installDir)
  switch (state) {
    case 'signed_out':
      return `the venice.ai login stopped working (signed out, or the password changed): ${signIn}`
    case 'no_session':
      return `not signed in yet: ${signIn}`
    case 'blocked':
      return 'Cloudflare refuses this internet connection; see "Is my connection blocked?" in the README'
    default:
      return 'could not reach venice.ai: check the internet connection, or try again in a few minutes (Venice may be down)'
  }
}

const isLocalBase = (url) => {
  try {
    return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(new URL(url).hostname)
  } catch {
    return true
  }
}

// One line per check, printed as soon as it is known, in the installers'
// style: [ok] / [x] / [i]. Colours on a terminal; the Windows installer reads
// the same markers and colours them itself.
const tty = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code, text) => (tty ? `\x1b[${code}m${text}\x1b[0m` : text)
const say = (text = '') => process.stdout.write(`${text}\n`)

const results = []
const check = (ok, label, detail = '', fix = '') => {
  results.push({ ok, label, detail, fix })
  const mark = ok ? paint(32, '[ok]') : paint(31, '[x] ')
  say(`  ${mark} ${label}${detail ? paint(2, ` - ${detail}`) : ''}`)
}
const info = (text) => say(`  ${paint(2, `[i]  ${text}`)}`)

async function proxyHealth(query = '') {
  const response = await fetch(`http://${host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host}:${port}/health${query}`, {
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    signal: AbortSignal.timeout(query ? 20_000 : 3000),
  })
  return { response, body: await response.json() }
}

async function main() {
  const major = Number(process.versions.node.split('.')[0])
  check(major >= 22, `node version ${process.versions.node}`, major >= 22 ? '' : 'node 22+ is required', 'install the current Node.js LTS from https://nodejs.org')

  const curl = findCurl()
  check(
    transport === 'fetch' ? true : !!curl,
    `inference transport (${transport})`,
    transport === 'fetch'
      ? 'Node fetch forced; Cloudflare blocks it on the inference route'
      : curl
        ? `using ${curl}${curlTlsArgs().length ? ` ${curlTlsArgs().join(' ')}` : ''}`
        : 'curl not found',
    'install curl (Cloudflare blocks Node fetch on the inference route)',
  )

  if (curl) {
    const reach = await probe()
    if (reach.verdict === 'unknown') info(`Cloudflare check inconclusive: ${reach.reason}`)
    else
      check(
        reach.verdict === 'ok',
        'this internet connection can reach Venice (Cloudflare)',
        reach.verdict === 'blocked' ? reach.reason : '',
        'Cloudflare blocks this IP (common for servers in a datacenter, some VPNs); use another connection, see "Is my connection blocked?" in the README',
      )
  }

  const hasSession = existsSync(sessionFile)
  check(hasSession, 'signed in on this computer', hasSession ? '' : sessionFile, accountAdvice('no_session'))
  if (hasSession) {
    try {
      const session = JSON.parse(readFileSync(sessionFile, 'utf8'))
      check(!!session.client && !!session.userAgent, 'sign-in file is complete', session.email ? `account ${session.email}` : '', accountAdvice('signed_out'))
    } catch (error) {
      check(false, 'sign-in file is readable', error.message, accountAdvice('signed_out'))
    }
  }

  let running = null
  try {
    running = await proxyHealth()
    check(running.response.ok, `proxy is running on ${host}:${port}`, running.body.account ? `signed in as ${running.body.account}` : '')
  } catch (error) {
    check(false, `proxy is running on ${host}:${port}`, `not reachable (${error.message})`, menuHint('Start, restart or stop the proxy'))
  }

  if (hasSession) {
    let venice
    if (running?.response.ok) {
      try {
        venice = (await proxyHealth('?check=venice')).body.venice
      } catch (error) {
        venice = { state: 'error', detail: error.message }
      }
      if (!venice) venice = { state: 'error', detail: 'the running proxy is an older version; restart it' }
    } else {
      try {
        const account = await probeAccount()
        venice = { state: 'ok', account: account.email }
      } catch (error) {
        venice = accountProblem(error)
      }
    }
    check(venice.state === 'ok', 'the venice.ai login still works', venice.state === 'ok' ? (venice.account ?? '') : venice.detail, accountAdvice(venice.state))
  }

  check(
    !!apiKey || isLoopback(host),
    'API key for a proxy other machines can reach',
    apiKey ? 'set' : isLoopback(host) ? 'not needed on loopback' : `listening on ${host} without an API key: anyone on the network can use your account`,
    menuHint(process.platform === 'win32' ? 'Change who can use it' : 'Change who can reach it (address, port, API key)'),
  )

  const configPath = opencodeConfig
  const configured = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')).provider?.[providerID] : undefined
  if (!configured) info(`OpenCode is not set up for the proxy (${configPath}); only needed if you use OpenCode: node src/sync.mjs`)
  else {
    check(true, `OpenCode provider "${providerID}"`, `${Object.keys(configured.models ?? {}).length} models`)
    const drift = describeDrift(configDrift(configured.models, (id) => routeFor(id, chatRoute), isLocalBase(configured.options?.baseURL) ? visibleTextModels(process.env, chatRoute) : null))
    check(!drift, 'OpenCode provider matches this version', drift, 'node src/sync.mjs (or doctor --fix)')
  }

  check(Object.keys(MODELS).length > 0, 'model catalogue')

  say()
  const failed = results.filter((result) => !result.ok)
  if (!failed.length) say(`  ${paint(32, 'All checks passed.')}`)
  else {
    say(`  ${paint(33, `${failed.length === 1 ? '1 check' : `${failed.length} checks`} failed. What to do:`)}`)
    for (const result of failed) if (result.fix) say(`  ${paint(33, '-')} ${result.label}: ${result.fix}`)
  }

  if (failed.length && args.includes('--fix')) {
    say()
    const { spawnSync } = await import('node:child_process')
    spawnSync(process.execPath, [fileURLToPath(new URL('./sync.mjs', import.meta.url))], { stdio: 'inherit' })
  }
  // not process.exit(): on Windows that can abort with a libuv assertion
  // (UV_HANDLE_CLOSING) while fetch's sockets are still closing
  process.exitCode = failed.length ? 1 : 0
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  main().catch((error) => {
    warn(error.stack ?? error.message)
    process.exit(1)
  })
}
