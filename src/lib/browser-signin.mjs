/**
 * "Sign in with a browser": opens a separate window of an installed Chromium
 * browser (Edge, Chrome, Brave, Chromium) on venice.ai, waits until the user
 * has signed in there, and takes the Clerk `__client` cookie and the user
 * agent from it over the DevTools protocol.
 *
 * Why: on Windows, Chrome (127+) encrypts cookies with app-bound encryption,
 * which only the browser itself can undo, so reading the user's own profile
 * is not possible there; copying the cookie by hand (F12) is the hardest step
 * for most people. A window with its own fresh profile needs neither: the
 * browser hands over its cookies on request. It also gives the proxy a Venice
 * session of its own, so it never rotates the cookie of the user's everyday
 * browser (two users of one `__client` sign each other out).
 *
 * The temporary profile is deleted afterwards. The proxy itself still talks
 * only to clerk.venice.ai and outerface.venice.ai; the window is the user's
 * own browsing. Node's built-in WebSocket speaks the protocol: no dependency.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const SIGN_IN_URL = 'https://venice.ai/'

/** Where each browser usually lives, per platform. */
export function browserCandidates(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean)
    const under = (...parts) => roots.map((root) => path.win32.join(root, ...parts))
    return [
      { id: 'edge', label: 'Microsoft Edge', paths: under('Microsoft', 'Edge', 'Application', 'msedge.exe') },
      { id: 'chrome', label: 'Google Chrome', paths: under('Google', 'Chrome', 'Application', 'chrome.exe') },
      { id: 'brave', label: 'Brave', paths: under('BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') },
      { id: 'chromium', label: 'Chromium', paths: under('Chromium', 'Application', 'chrome.exe') },
    ]
  }
  if (platform === 'darwin') {
    const apps = ['/Applications', path.posix.join(env.HOME ?? '', 'Applications')]
    const app = (bundle, binary) => apps.map((root) => path.posix.join(root, `${bundle}.app`, 'Contents', 'MacOS', binary))
    return [
      { id: 'chrome', label: 'Google Chrome', paths: app('Google Chrome', 'Google Chrome') },
      { id: 'edge', label: 'Microsoft Edge', paths: app('Microsoft Edge', 'Microsoft Edge') },
      { id: 'brave', label: 'Brave', paths: app('Brave Browser', 'Brave Browser') },
      { id: 'chromium', label: 'Chromium', paths: app('Chromium', 'Chromium') },
    ]
  }
  const dirs = String(env.PATH ?? '').split(':').filter(Boolean)
  const onPath = (...names) => names.flatMap((name) => dirs.map((dir) => path.posix.join(dir, name)))
  return [
    { id: 'chrome', label: 'Google Chrome', paths: onPath('google-chrome', 'google-chrome-stable') },
    { id: 'chromium', label: 'Chromium', paths: onPath('chromium', 'chromium-browser') },
    { id: 'edge', label: 'Microsoft Edge', paths: onPath('microsoft-edge', 'microsoft-edge-stable') },
    { id: 'brave', label: 'Brave', paths: onPath('brave-browser', 'brave') },
  ]
}

/**
 * The installed browsers, first path found for each. `VENICE_WEB_BROWSER`
 * (a path to a Chromium-based browser) comes first when set.
 */
export function findBrowsers({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  const found = []
  if (env.VENICE_WEB_BROWSER && exists(env.VENICE_WEB_BROWSER)) found.push({ id: 'custom', label: path.basename(env.VENICE_WEB_BROWSER), path: env.VENICE_WEB_BROWSER })
  for (const browser of browserCandidates(platform, env)) {
    const hit = browser.paths.find((candidate) => exists(candidate))
    if (hit) found.push({ id: browser.id, label: browser.label, path: hit })
  }
  return found
}

/**
 * The signed-in `__client` among a browser's cookies, or null while the user
 * has not signed in. Clerk sets `__client` before sign-in too; a signed-in
 * client also has a `__session` cookie or a `__client_uat` other than 0
 * (both may carry a suffix in newer Clerk versions).
 */
export function signedInClient(cookies) {
  const client = cookies.find((cookie) => cookie.name === '__client' && /(^|\.)clerk\.venice\.ai$/.test(String(cookie.domain).replace(/^\./, '')))
  if (!client?.value) return null
  const signedIn = cookies.some(
    (cookie) =>
      /venice\.ai$/.test(String(cookie.domain)) &&
      ((/^__session(_|$)/.test(cookie.name) && cookie.value) || (/^__client_uat(_|$)/.test(cookie.name) && cookie.value && cookie.value !== '0')),
  )
  return signedIn ? client.value : null
}

/** `DevToolsActivePort` content -> the browser's WebSocket URL. */
export function devToolsUrl(text) {
  const [port, target] = String(text).split(/\r?\n/)
  if (!/^\d+$/.test(port?.trim() ?? '') || !target?.startsWith('/devtools/browser/')) return null
  return `ws://127.0.0.1:${port.trim()}${target.trim()}`
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** A tiny DevTools protocol client over Node's WebSocket. */
function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const pending = new Map()
    let next = 0
    let closed = false
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data))
      const waiter = pending.get(message.id)
      if (!waiter) return
      pending.delete(message.id)
      if (message.error) waiter.reject(new Error(message.error.message))
      else waiter.resolve(message.result)
    })
    socket.addEventListener('close', () => {
      closed = true
      for (const waiter of pending.values()) waiter.reject(new Error('the browser window was closed'))
      pending.clear()
    })
    socket.addEventListener('error', () => reject(new Error('could not talk to the browser')))
    socket.addEventListener('open', () =>
      resolve({
        send(method, params = {}) {
          if (closed) return Promise.reject(new Error('the browser window was closed'))
          const id = ++next
          return new Promise((done, fail) => {
            pending.set(id, { resolve: done, reject: fail })
            socket.send(JSON.stringify({ id, method, params }))
          })
        },
        get closed() {
          return closed
        },
        close: () => socket.close(),
      }),
    )
  })
}

/**
 * Opens the window and resolves to `{ client, userAgent }` once the user is
 * signed in. Rejects when the window is closed first or after `timeoutMs`.
 * `extraArgs` / `url` exist for tests (a headless run, a local page).
 */
export async function signInWithBrowser(browser, { url = SIGN_IN_URL, timeoutMs = 15 * 60_000, pollMs = 1500, extraArgs = [], onReady = () => {} } = {}) {
  const profile = mkdtempSync(path.join(os.tmpdir(), 'venice-web-signin-'))
  const child = spawn(
    browser.path,
    [`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-sync', ...extraArgs, '--new-window', url],
    { stdio: 'ignore' },
  )
  let exited = false
  child.on('exit', () => (exited = true))
  child.on('error', () => (exited = true))
  let session
  try {
    const portFile = path.join(profile, 'DevToolsActivePort')
    let wsUrl = null
    for (let waited = 0; !wsUrl; waited += 250) {
      if (exited) throw new Error(`${browser.label} did not start`)
      if (waited > 30_000) throw new Error(`${browser.label} did not open its DevTools port`)
      if (existsSync(portFile)) wsUrl = devToolsUrl(readFileSync(portFile, 'utf8'))
      if (!wsUrl) await sleep(250)
    }
    session = await connect(wsUrl)
    onReady(wsUrl)
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if (session.closed || exited) throw new Error('the browser window was closed before signing in')
      if (Date.now() > deadline) throw new Error('timed out waiting for the sign-in')
      const { cookies } = await session.send('Storage.getCookies')
      const client = signedInClient(cookies)
      if (client) {
        const { userAgent } = await session.send('Browser.getVersion')
        return { client, userAgent }
      }
      await sleep(pollMs)
    }
  } finally {
    try {
      if (session && !session.closed) await session.send('Browser.close').catch(() => {})
    } catch {
      /* already gone */
    }
    session?.close()
    for (let i = 0; i < 40 && !exited; i++) await sleep(250)
    if (!exited) child.kill()
    // the profile holds the login: remove it (Windows may hold the files a moment longer)
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    } catch {
      /* best effort; it is in the temp folder */
    }
  }
}
