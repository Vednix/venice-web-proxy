#!/usr/bin/env node
/**
 * venice-web preflight - can this machine reach Venice's inference route?
 *
 *   node src/preflight.mjs          # prints the verdict, exit 0 ok / 1 blocked / 2 unknown
 *   node src/preflight.mjs --json   # the same as one JSON line
 *
 * Cloudflare in front of `outerface.venice.ai` decides per IP and per client
 * whether the inference route answers at all (src/lib/curl.mjs, docs/PROTOCOL.md
 * §1). Datacenter IPs are the usual suspects. This sends one empty POST, with no
 * cookie and no account data, exactly the way the proxy's curl transport does:
 * a JSON answer (400, 401, or 403 as seen from Windows: the API itself refusing
 * the empty request) means the route is reachable, a 403 HTML page or a
 * `cf-mitigated` header means Cloudflare blocks this machine. It needs no
 * session, so the installer runs it before anyone signs in.
 */
import './lib/load-env.mjs'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { apiBase, defaultUserAgent, sessionFile } from './lib/config.mjs'
import { curlTlsArgs, findCurl, parseHead } from './lib/curl.mjs'

/** Before signing in: the default desktop Chrome; after, the session's own user agent. */
export const PROBE_USER_AGENT = defaultUserAgent

export const PROBE_URL = `${apiBase}/api/inference/chat`

/**
 * Verdict for one probe answer: `ok`, `blocked` or `unknown`.
 * `status` is the HTTP status, `headers` anything with `get()` (a `Headers`).
 */
export function classifyProbe(status, headers) {
  const type = headers.get('content-type') ?? ''
  const mitigated = headers.get('cf-mitigated')
  if (mitigated) return { verdict: 'blocked', reason: `Cloudflare answered with a ${mitigated} (HTTP ${status})` }
  if (status === 403 && type.includes('text/html')) return { verdict: 'blocked', reason: 'Cloudflare answered HTTP 403 with an HTML page ("Attention Required!")' }
  if (type.includes('json')) return { verdict: 'ok', reason: `the API answered (HTTP ${status}, JSON)` }
  return { verdict: 'unknown', reason: `unexpected answer: HTTP ${status}${type ? `, ${type}` : ''}` }
}

/** The user agent the proxy will send: the session's, else the probe default. */
export function probeUserAgent(file = sessionFile) {
  try {
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')).userAgent || PROBE_USER_AGENT
  } catch {
    /* a broken session file is the doctor's business */
  }
  return PROBE_USER_AGENT
}

/** The curl arguments of the probe, the same transport flags the proxy uses. */
export function probeArgs(userAgent, tlsArgs = curlTlsArgs(), url = PROBE_URL) {
  const nowhere = process.platform === 'win32' ? 'NUL' : '/dev/null'
  return ['-sS', '--http1.1', '--proto', '=https', '--max-time', '20', ...tlsArgs, '-o', nowhere, '-D', '-', '-X', 'POST', '-H', 'content-type: application/json', '-H', 'Expect:', '-A', userAgent, '--data', '{}', url]
}

/** Runs the probe. Resolves to `{ verdict, reason, status? }`, never rejects. */
export function probe({ userAgent = probeUserAgent(), curl = findCurl(), url = PROBE_URL } = {}) {
  if (!curl) return Promise.resolve({ verdict: 'unknown', reason: 'curl is not installed; the proxy needs it for the inference route' })
  return new Promise((resolve) => {
    const child = spawn(curl, probeArgs(userAgent, curlTlsArgs(), url), { stdio: ['ignore', 'pipe', 'pipe'] })
    const out = []
    let err = ''
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => (err += chunk))
    child.on('error', (error) => resolve({ verdict: 'unknown', reason: `curl failed to start: ${error.message}` }))
    child.on('close', (code) => {
      if (code !== 0) return resolve({ verdict: 'unknown', reason: `curl exit ${code}: ${err.trim() || 'no output'} (network or DNS problem?)` })
      try {
        const head = parseHead(Buffer.concat(out))
        if (!head) return resolve({ verdict: 'unknown', reason: 'no response head from curl' })
        resolve({ ...classifyProbe(head.status, head.headers), status: head.status })
      } catch (error) {
        resolve({ verdict: 'unknown', reason: error.message })
      }
    })
  })
}

const EXIT = { ok: 0, blocked: 1, unknown: 2 }

async function main() {
  const result = await probe()
  // the installers print the verdict themselves: these lines are the detail, dimmed
  const dim = process.stdout.isTTY && !process.env.NO_COLOR ? (text) => `\x1b[2m${text}\x1b[0m` : (text) => text
  const say = (text) => console.log(`  ${dim(text)}`)
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } else if (result.verdict === 'ok') {
    say(`ok: ${PROBE_URL} is reachable from this machine - ${result.reason}`)
  } else if (result.verdict === 'blocked') {
    say(`BLOCKED: ${result.reason}.`)
    say('Cloudflare does not let this machine (its IP or its TLS client) use the Venice web app, so the proxy cannot work here.')
    say('Datacenter IPs are often blocked; run the proxy on a home connection, or route this machine through one.')
  } else {
    say(`unknown: ${result.reason}`)
  }
  // not process.exit(): see doctor.mjs (libuv assertion on Windows)
  process.exitCode = EXIT[result.verdict]
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}
if (process.argv[1] && isMain()) main()
