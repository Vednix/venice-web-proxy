#!/usr/bin/env node
/**
 * venice-web doctor - one command to answer "why doesn't it work?".
 *
 *   node src/doctor.mjs          # checks, each failure with what to do
 *   node src/doctor.mjs --fix    # also (re)generate the OpenCode provider entry
 *   node src/doctor.mjs --report # also write a report for a GitHub issue (private data taken out)
 *   node src/doctor.mjs --report-only # the same checks, printing only the report (the menus use it)
 *
 * The Cloudflare check is src/preflight.mjs, which works before signing in.
 * Whether the login still works is asked inside the running proxy
 * (`/health?check=venice`), so a cookie Clerk rotates on the way lands in
 * that process; only without a running proxy does doctor ask Clerk itself.
 */
import './lib/load-env.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apiKey, chatRoute, configDir, host, isLoopback, opencodeConfig, port, providerID, sessionFile, transport } from './lib/config.mjs'
import { curlTlsArgs, findCurl } from './lib/curl.mjs'
import { MODELS, configDrift, describeDrift, proOnly, routeFor } from './lib/models.mjs'
import { describePlan } from './lib/plan.mjs'
import { warn } from './lib/log.mjs'
import { accountProblem, probeAccount } from './lib/venice.mjs'
import { planVisibleTextModels, visibleTextModels } from './lib/model-filter.mjs'
import { probe } from './preflight.mjs'
import { buildReport } from './lib/report.mjs'

const args = process.argv.slice(2)
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/** Where the user fixes things: the Start menu on Windows, the `venice-web-proxy` menu command elsewhere. */
export function menuHint(action, platform = process.platform, installDir = root) {
  if (platform === 'win32') return `open "Venice Web Proxy" in the Start menu and pick "${action}"`
  return `run  venice-web-proxy  (or  sh ${path.posix.join(installDir, 'install.sh')})  and pick "${action}"`
}

/**
 * What the doctor says about the Venice plan (`/health?check=venice` reads it
 * inside the proxy; an older proxy or a doctor without one says nothing):
 * the plan, and on a free account the listed models that need Pro.
 */
export function planNotes(plan, visible = []) {
  if (!plan) return []
  if (plan.error) return [`could not read the Venice plan: ${plan.detail}`]
  const notes = [`Venice plan: ${describePlan(plan)}`]
  const pro = visible.filter((id) => proOnly(id))
  if (plan.pro === false && pro.length) {
    notes.push(`${pro.length} listed model(s) need Pro on Venice: ${pro.join(', ')}; the proxy hides them and refuses requests for them while the account is free (it rechecks the plan every few minutes); ${menuHint('Choose which models your apps see')}`)
  }
  return notes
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
const reportOnly = args.includes('--report-only')
const print = (text = '') => process.stdout.write(`${text}\n`)
// with --report-only the checks run silently and only the report is printed
const say = (text = '') => {
  if (!reportOnly) print(text)
}

const results = []
const check = (ok, label, detail = '', fix = '') => {
  results.push({ ok, label, detail, fix })
  const mark = ok ? paint(32, '[ok]') : paint(31, '[x] ')
  say(`  ${mark} ${label}${detail ? paint(2, ` - ${detail}`) : ''}`)
}
const notes = []
const info = (text) => {
  notes.push(text)
  say(`  ${paint(2, `[i]  ${text}`)}`)
}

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
    if (reach.verdict === 'unknown') info(`Unauthenticated Venice inference probe inconclusive: ${reach.reason}`)
    else
      check(
        reach.verdict === 'ok',
        'unauthenticated Venice inference probe (Cloudflare)',
        reach.verdict === 'blocked' ? reach.reason : '',
        'the probe does not use the Venice login: check whether a real proxy request also fails; see "Is my connection blocked?" in the README',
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

  let plan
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
    plan = venice.plan
    for (const line of planNotes(plan, visibleTextModels(process.env, chatRoute))) info(line)
  }

  check(
    !!apiKey || isLoopback(host),
    'API key for a proxy other machines can reach',
    apiKey ? 'set' : isLoopback(host) ? 'not needed on loopback' : `listening on ${host} without an API key: anyone on the network can use your account`,
    menuHint('Change who can use it'),
  )

  const configPath = opencodeConfig
  const configured = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')).provider?.[providerID] : undefined
  if (!configured) info(`OpenCode is not set up for the proxy (${configPath}); only needed if you use OpenCode: node src/sync.mjs`)
  else {
    check(true, `OpenCode provider "${providerID}"`, `${Object.keys(configured.models ?? {}).length} models`)
    const visible = isLocalBase(configured.options?.baseURL) ? planVisibleTextModels(process.env, chatRoute, plan) : null
    const drift = describeDrift(configDrift(configured.models, (id) => routeFor(id, chatRoute), visible))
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

  if (args.includes('--report') || reportOnly) writeReport(curl)

  if (failed.length && args.includes('--fix')) {
    say()
    const { spawnSync } = await import('node:child_process')
    spawnSync(process.execPath, [fileURLToPath(new URL('./sync.mjs', import.meta.url))], { stdio: 'inherit' })
  }
  // not process.exit(): on Windows that can abort with a libuv assertion
  // (UV_HANDLE_CLOSING) while fetch's sockets are still closing
  process.exitCode = failed.length ? 1 : 0
}

/** `doctor --report`: the report for a GitHub issue, saved and printed. */
function writeReport(curl) {
  const read = (file) => {
    try {
      return readFileSync(file, 'utf8')
    } catch {
      return ''
    }
  }
  const [commit, branch] = read(path.join(root, '.version')).trim().split(/\s+/)
  let curlLine = ''
  if (curl) {
    try {
      curlLine = execFileSync(curl, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')[0]
    } catch {
      curlLine = `${curl} (version unknown)`
    }
  }
  const logFile = process.env.VENICE_WEB_LOG_FILE || path.join(configDir, 'proxy.log')
  const log = read(logFile)
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-40)
  const user = (() => {
    try {
      return os.userInfo().username
    } catch {
      return ''
    }
  })()
  const report = buildReport(
    {
      version: JSON.parse(read(path.join(root, 'package.json')) || '{}').version ?? '?',
      commit: /^[0-9a-f]{40}$/.test(commit ?? '') ? commit : '',
      branch,
      os: `${os.type()} ${os.release()} (${process.platform} ${process.arch})`,
      node: process.versions.node,
      curl: curlLine,
      tlsArgs: curl ? curlTlsArgs() : [],
      transport,
      host,
      env: process.env,
      checks: results,
      notes,
      log,
    },
    { home: os.homedir(), user },
  )
  const file = path.join(configDir, 'issue-report.md')
  try {
    writeFileSync(file, `${report}\n`, { mode: 0o600 })
  } catch {
    /* printing it is enough */
  }
  print()
  print(`  ${paint(36, 'Report for a GitHub issue')} ${paint(2, `(also saved in ${file})`)}`)
  print(`  ${paint(2, 'Read it once, then paste it into a new issue:')}`)
  print(`  ${paint(2, 'https://github.com/Vednix/venice-web-proxy/issues/new/choose')}`)
  print()
  for (const line of report.split('\n')) print(`    ${line}`)
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  main().catch((error) => {
    warn(error.stack ?? error.message)
    process.exit(1)
  })
}
