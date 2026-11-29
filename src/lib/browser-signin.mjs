/**
 * "Sign in with a browser": opens a separate window of an installed Chromium
 * browser (Edge, Chrome, Brave, Chromium) on venice.ai with a fresh profile,
 * waits until the user has signed in there and closed the window, then opens
 * the same profile once more, headless, and takes the Clerk `__client` cookie
 * and the user agent from it over the DevTools protocol.
 *
 * Two runs because Google refuses "Sign in with Google" in a browser started
 * with remote debugging ("This browser or app may not be secure"): the window
 * the user sees must be a plain one. The headless run decrypts the cookies
 * itself, so no OS-specific cookie decryption is needed.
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
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readlinkSync, rmSync } from 'node:fs'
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
 * Whether a browser still runs on `profile`. Chromium holds `lockfile`
 * open without sharing on Windows and keeps a `SingletonLock` symlink
 * elsewhere; a launcher process may exit while the real browser goes on.
 */
export function profileInUse(profile, platform = process.platform) {
  if (platform === 'win32') {
    const lock = path.join(profile, 'lockfile')
    if (!existsSync(lock)) return false
    try {
      closeSync(openSync(lock, 'r+'))
      return false
    } catch (error) {
      return error.code === 'EBUSY' || error.code === 'EPERM' || error.code === 'EACCES'
    }
  }
  let target
  try {
    target = readlinkSync(path.join(profile, 'SingletonLock'))
  } catch {
    return false
  }
  // "<hostname>-<pid>": a lock left behind by a crash names a dead process
  const pid = Number(/-(\d+)$/.exec(target)?.[1])
  if (!pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/** A headless browser's user agent, as the visible browser sends it. */
export function visibleUserAgent(userAgent) {
  return String(userAgent).replace(/HeadlessChrome\//, 'Chrome/')
}

const BASE_ARGS = ['--no-first-run', '--no-default-browser-check', '--disable-sync']

/** Waits until the window the user signs in with is closed. */
async function waitForClose(child, profile, { timeoutMs, pollMs }) {
  let exited = false
  child.on('exit', () => (exited = true))
  child.on('error', () => (exited = true))
  const deadline = Date.now() + timeoutMs
  // give the browser a moment to take the profile lock
  await sleep(Math.min(2000, pollMs * 2))
  for (;;) {
    if (exited && !profileInUse(profile)) return
    if (Date.now() > deadline) {
      if (!exited) child.kill()
      throw new Error('timed out waiting for the browser window to be closed')
    }
    await sleep(pollMs)
  }
}

/**
 * Opens `profile` headless with DevTools and returns `{ client, userAgent }`,
 * or `{ client: null }` when nobody signed in there.
 */
export async function readProfile(browser, profile, { extraArgs = [] } = {}) {
  const portFile = path.join(profile, 'DevToolsActivePort')
  rmSync(portFile, { force: true })
  const child = spawn(browser.path, [`--user-data-dir=${profile}`, '--headless=new', '--remote-debugging-port=0', ...BASE_ARGS, ...extraArgs, 'about:blank'], { stdio: 'ignore' })
  let exited = false
  child.on('exit', () => (exited = true))
  child.on('error', () => (exited = true))
  let session
  try {
    let wsUrl = null
    for (let waited = 0; !wsUrl; waited += 250) {
      if (exited) throw new Error(`${browser.label} did not start`)
      if (waited > 30_000) throw new Error(`${browser.label} did not open its DevTools port`)
      if (existsSync(portFile)) wsUrl = devToolsUrl(readFileSync(portFile, 'utf8'))
      if (!wsUrl) await sleep(250)
    }
    session = await connect(wsUrl)
    const { cookies } = await session.send('Storage.getCookies')
    const client = signedInClient(cookies)
    if (!client) return { client: null }
    const { userAgent } = await session.send('Browser.getVersion')
    return { client, userAgent: visibleUserAgent(userAgent) }
  } finally {
    if (session && !session.closed) await session.send('Browser.close').catch(() => {})
    session?.close()
    for (let i = 0; i < 40 && !exited; i++) await sleep(250)
    if (!exited) child.kill()
  }
}

/**
 * Opens the window, waits for the user to sign in and close it, and resolves
 * to `{ client, userAgent }`. Rejects when nobody signed in, or after
 * `timeoutMs`. `extraArgs`, `url` and `profile` exist for tests.
 */
export async function signInWithBrowser(browser, { url = SIGN_IN_URL, timeoutMs = 15 * 60_000, pollMs = 1000, extraArgs = [], readArgs = [], profile, onReady = () => {} } = {}) {
  const dir = profile ?? mkdtempSync(path.join(os.tmpdir(), 'venice-web-signin-'))
  try {
    const child = spawn(browser.path, [`--user-data-dir=${dir}`, ...BASE_ARGS, ...extraArgs, '--new-window', url], { stdio: 'ignore' })
    onReady(child)
    await waitForClose(child, dir, { timeoutMs, pollMs })
    const found = await readProfile(browser, dir, { extraArgs: readArgs })
    if (!found.client) throw new Error('the window was closed before signing in to venice.ai')
    return found
  } finally {
    // the profile holds the login: remove it (Windows may hold the files a moment longer)
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    } catch {
      /* best effort; it is in the temp folder */
    }
  }
}
