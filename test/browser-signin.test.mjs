/**
 * Sign-in with a browser window: browser discovery per platform, the
 * signed-in check on Clerk's cookies, and a real headless Chromium whose
 * cookies are set over the DevTools protocol, as a sign-in would.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { browserCandidates, devToolsUrl, findBrowsers, signInWithBrowser, signedInClient } from '../src/lib/browser-signin.mjs'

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

test('signInWithBrowser: a real headless Chromium, signed in over DevTools', async (t) => {
  const browser = findBrowsers().find((item) => item.id === 'chrome' || item.id === 'chromium')
  if (!browser || process.platform === 'win32') return t.skip('no Chromium to run headless here')
  let injected
  const result = await signInWithBrowser(browser, {
    url: 'about:blank',
    pollMs: 200,
    timeoutMs: 20_000,
    extraArgs: ['--headless=new', '--no-sandbox'],
    onReady: (wsUrl) => {
      // what the website does when the user signs in
      injected = (async () => {
        const socket = new WebSocket(wsUrl)
        await new Promise((resolve) => socket.addEventListener('open', resolve))
        socket.send(JSON.stringify({ id: 1, method: 'Storage.setCookies', params: { cookies: [
          { name: '__client', value: 'client-token', domain: 'clerk.venice.ai', path: '/', secure: true, httpOnly: true },
          { name: '__client_uat', value: '1764380000', domain: '.venice.ai', path: '/', secure: true },
        ] } }))
        await new Promise((resolve) => setTimeout(resolve, 300))
        socket.close()
      })()
    },
  })
  await injected
  assert.equal(result.client, 'client-token')
  assert.match(result.userAgent, /Chrome\//)
})
