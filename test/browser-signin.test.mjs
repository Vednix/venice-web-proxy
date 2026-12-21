/**
 * Sign-in with a browser window: browser discovery per platform, the
 * signed-in check on Clerk's cookies, and a real headless Chromium whose
 * cookies are set over the DevTools protocol, as a sign-in would.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { browserCandidates, devToolsUrl, findBrowsers, profileInUse, signInWithBrowser, signedInClient, visibleUserAgent } from '../src/lib/browser-signin.mjs'

test('browserCandidates: Windows, macOS and Linux locations', () => {
  const win = browserCandidates('win32', { PROGRAMFILES: 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' })
  assert.deepEqual(win.map((item) => item.id), ['edge', 'chrome', 'brave', 'chromium'])
  assert.ok(win[0].paths.includes('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'))
  assert.ok(win[1].paths.includes('C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'))
  const mac = browserCandidates('darwin', { HOME: '/Users/u' })
  assert.ok(mac[0].paths.includes('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'))
  const linux = browserCandidates('linux', { PATH: '/usr/bin:/snap/bin' })
  assert.ok(linux.find((item) => item.id === 'chromium').paths.includes('/snap/bin/chromium'))
})

test('findBrowsers: first existing path per browser, VENICE_WEB_BROWSER first', () => {
  const present = new Set(['/usr/bin/chromium', '/opt/my/browser'])
  const found = findBrowsers({ platform: 'linux', env: { PATH: '/usr/bin', VENICE_WEB_BROWSER: '/opt/my/browser' }, exists: (file) => present.has(file) })
  assert.deepEqual(found, [
    { id: 'custom', label: 'browser', path: '/opt/my/browser' },
    { id: 'chromium', label: 'Chromium', path: '/usr/bin/chromium' },
  ])
})

test('signedInClient: __client counts only with a session or a non-zero __client_uat', () => {
  const client = { name: '__client', value: 'abc', domain: 'clerk.venice.ai' }
  assert.equal(signedInClient([client]), null)
  assert.equal(signedInClient([client, { name: '__client_uat', value: '0', domain: '.venice.ai' }]), null)
  assert.equal(signedInClient([client, { name: '__client_uat', value: '1764380000', domain: '.venice.ai' }]), 'abc')
  assert.equal(signedInClient([client, { name: '__session_Xy12', value: 'jwt', domain: 'venice.ai' }]), 'abc')
  assert.equal(signedInClient([{ ...client, domain: 'clerk.evil.example' }, { name: '__session', value: 'jwt', domain: 'venice.ai' }]), null)
})

test('devToolsUrl reads DevToolsActivePort', () => {
  assert.equal(devToolsUrl('9222\n/devtools/browser/abc-123\n'), 'ws://127.0.0.1:9222/devtools/browser/abc-123')
  assert.equal(devToolsUrl(''), null)
})

test('visibleUserAgent and profileInUse', () => {
  assert.equal(visibleUserAgent('Mozilla/5.0 (X11) HeadlessChrome/142.0.0.0 Safari/537.36'), 'Mozilla/5.0 (X11) Chrome/142.0.0.0 Safari/537.36')
  const dir = mkdtempSync(path.join(tmpdir(), 'venice-signin-'))
  // A junction gives readlink the same host-PID suffix without requiring
  // Windows Developer Mode or elevated symlink privileges.
  const lock = path.join(dir, 'SingletonLock')
  const makeLock = (pid) => process.platform === 'win32'
    ? symlinkSync(path.join(dir, `host-${pid}`), lock, 'junction')
    : symlinkSync(`host-${pid}`, lock)
  try {
    assert.equal(profileInUse(dir, 'linux'), false)
    makeLock(process.pid)
    assert.equal(profileInUse(dir, 'linux'), true)
    rmSync(lock)
    makeLock(999999999)
    assert.equal(profileInUse(dir, 'linux'), false, 'a lock left by a dead process')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** What the website leaves in the profile when the user signs in. */
async function signInProfile(browser, profile, cookies) {
  const child = spawn(browser.path, [`--user-data-dir=${profile}`, '--headless=new', '--no-sandbox', '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' })
  const exited = new Promise((resolve) => child.on('exit', resolve))
  const portFile = path.join(profile, 'DevToolsActivePort')
  let wsUrl = null
  for (let i = 0; i < 120 && !wsUrl; i++) {
    if (existsSync(portFile)) wsUrl = devToolsUrl(readFileSync(portFile, 'utf8'))
    if (!wsUrl) await new Promise((resolve) => setTimeout(resolve, 250))
  }
  const socket = new WebSocket(wsUrl)
  await new Promise((resolve) => socket.addEventListener('open', resolve))
  const expires = Math.floor(Date.now() / 1000) + 3600
  socket.send(JSON.stringify({ id: 1, method: 'Storage.setCookies', params: { cookies: cookies.map((cookie) => ({ path: '/', secure: true, expires, ...cookie })) } }))
  await new Promise((resolve) => socket.addEventListener('message', resolve))
  socket.send(JSON.stringify({ id: 2, method: 'Browser.close' }))
  await exited
}

test('signInWithBrowser: a plain window first, then the profile read headless', async (t) => {
  const browser = findBrowsers().find((item) => item.id === 'chrome' || item.id === 'chromium')
  if (!browser || process.platform === 'win32') return t.skip('no Chromium to run headless here')
  const run = async (cookies) => {
    const profile = mkdtempSync(path.join(tmpdir(), 'venice-signin-'))
    await signInProfile(browser, profile, cookies)
    let windowArgs
    const result = signInWithBrowser(browser, {
      profile,
      url: 'about:blank',
      pollMs: 200,
      extraArgs: ['--headless=new', '--no-sandbox'],
      readArgs: ['--no-sandbox'],
      // the user closes the window
      onReady: (child) => {
        windowArgs = child.spawnargs
        setTimeout(() => child.kill(), 1500)
      },
    })
    return { result, windowArgs: () => windowArgs, profile }
  }

  const signed = await run([
    { name: '__client', value: 'client-token', domain: 'clerk.venice.ai', httpOnly: true },
    { name: '__client_uat', value: '1764380000', domain: '.venice.ai' },
  ])
  const found = await signed.result
  assert.equal(found.client, 'client-token')
  assert.match(found.userAgent, /Chrome\//)
  assert.doesNotMatch(found.userAgent, /Headless/)
  assert.ok(!signed.windowArgs().some((arg) => arg.startsWith('--remote-debugging')), 'the window the user signs in with has no remote debugging')
  assert.equal(existsSync(signed.profile), false, 'the profile is deleted')

  const notSigned = await run([{ name: '__client', value: 'anonymous', domain: 'clerk.venice.ai' }, { name: '__client_uat', value: '0', domain: '.venice.ai' }])
  await assert.rejects(notSigned.result, /closed before signing in/)
})
