/**
 * The diagnosis report for GitHub issues: nothing private may get through.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { buildReport, hideConversationText, hostKind, redact } from '../src/lib/report.mjs'

test('redact takes out e-mails, IPs, keys, tokens, cookies, the home folder and the user name', () => {
  const key = `vw-${randomUUID().replace(/-/g, '')}`
  const jwt = `eyJ${'a'.repeat(20)}.${'b'.repeat(30)}.${'c'.repeat(25)}`
  const text = [
    'signed in as someone.name+tag@example.com',
    'listening on 192.0.2.44:3456 and 127.0.0.1:3456 and 0.0.0.0:3456',
    `authorization: Bearer ${key}`,
    `api key ${key}`,
    `token ${jwt}`,
    'cookie: __client=abc.def-ghi; cf_clearance=xyz123',
    'session file: /home/alice/.config/venice-web-proxy/session.json',
    'C:\\Users\\Alice\\AppData\\Local\\venice-web-proxy',
    'peer 2001:db8:0:0:1:2:3:4',
    'user alice started it',
  ].join('\n')
  const out = redact(text, { home: '/home/alice', user: 'alice' })
  for (const secret of ['someone.name', 'example.com', '192.0.2.44', key, jwt, 'abc.def-ghi', 'xyz123', '/home/alice', '2001:db8', ' alice ']) assert.ok(!out.includes(secret), `${secret} leaked:\n${out}`)
  assert.match(out, /127\.0\.0\.1:3456 and 0\.0\.0\.0:3456/)
  assert.match(out, /~\/\.config\/venice-web-proxy\/session\.json/)
  assert.match(redact('C:\\Users\\Alice\\AppData', { home: 'C:\\Users\\Alice', user: 'Alice' }), /^~\\AppData$/)
  assert.match(out, /Bearer <key>/)
  assert.match(out, /__client=<secret>/)
  assert.doesNotMatch(redact('2026-11-29T06:25:07.902Z ok'), /<ip>/)
  // other machines' home folders, as they appear in a client's tool calls
  assert.equal(redact("view_image({path: 'C:/Users/carol/Documents/a.png'})"), "view_image({path: 'C:/Users/<user>/Documents/a.png'})")
  assert.equal(redact('C:\\Users\\carol\\Desktop'), 'C:\\Users\\<user>\\Desktop')
  assert.equal(redact('cat /home/carol/x and /Users/dave/y'), 'cat /home/<user>/x and /Users/<user>/y')
})

test('buildReport: versions, settings without private values, checks, notes, log', () => {
  const key = `vw-${randomUUID()}`
  const report = buildReport(
    {
      version: '0.1.4',
      commit: 'a'.repeat(40),
      branch: 'main',
      os: 'Linux 6.1 (linux x64)',
      node: '22.23.5',
      curl: 'curl 7.88.1 OpenSSL/3.0.13',
      tlsArgs: ['--tlsv1.3'],
      transport: 'auto',
      host: '0.0.0.0',
      env: { VENICE_WEB_PORT: '3456', VENICE_WEB_API_KEY: key, VENICE_WEB_SYSTEM_PROMPT_QWEN3_6_27B: 'secret prompt', VENICE_WEB_CHAT_ROUTE: 'classic', HOME: '/home/bob' },
      checks: [{ ok: true, label: 'proxy is running', detail: 'signed in as bob@example.org' }, { ok: false, label: 'Cloudflare', detail: 'HTTP 403' }],
      notes: ['OpenCode is not set up (/home/bob/.config/opencode/opencode.json)'],
      log: [`2026-11-29T06:00:00Z -> chat from 203.0.113.9 key ${key}`],
    },
    { home: '/home/bob', user: 'bob' },
  )
  assert.match(report, /Venice Web Proxy 0\.1\.4 \(aaaaaaa, branch main\)/)
  assert.match(report, /address: all network interfaces/)
  assert.match(report, /VENICE_WEB_PORT=3456/)
  assert.match(report, /VENICE_WEB_API_KEY: set/)
  assert.match(report, /VENICE_WEB_SYSTEM_PROMPT_QWEN3_6_27B: set/)
  assert.match(report, /- \[x\] Cloudflare - HTTP 403/)
  assert.match(report, /- \[i\] OpenCode is not set up \(~\/\.config/)
  for (const secret of [key, 'secret prompt', 'bob@example.org', '203.0.113.9', '/home/bob', 'HOME']) assert.ok(!report.includes(secret), `${secret} leaked`)
  assert.equal(hostKind('127.0.0.1'), 'this computer only (loopback)')
  assert.equal(hostKind('192.168.1.5'), 'one network address')
})

test('hideConversationText: the report never quotes what was written, whatever wrote the log', () => {
  const cases = [
    ['   <- tools: exec({"input":"const ws = \'Z:/Projects/Mod\';")', '   <- tools: [conversation text hidden]'],
    ['   <- tools: read({"path":"a.txt"}) | exec({})', '   <- tools: [conversation text hidden]'],
    ['   <- no tools • status done • text: "Created the skill (see C:/x)"', '   <- no tools • status done • text: [conversation text hidden]'],
    ['   ~ judge: finished ("The skill was created (and validated)")', '   ~ judge: finished'],
    ['   ~ judge: unreadable verdict "maybe", keeping the reply', '   ~ judge: unreadable verdict [conversation text hidden], keeping the reply'],
    ['-> image z-image-turbo • n=1 • 1024x1024 • seed 7 • "a red fox"', '-> image z-image-turbo • n=1 • 1024x1024 • seed 7 • prompt [conversation text hidden]'],
    ['-> edit qwen-edit • n=1 • 1 reference(s) • prompt "make it blue"', '-> edit qwen-edit • n=1 • 1 reference(s) • prompt [conversation text hidden]'],
    ['   ~ no text extracted from secret-plan.pdf, notes.docx', '   ~ no text extracted from [file names hidden]'],
  ]
  for (const [line, expected] of cases) assert.equal(hideConversationText(line), expected)
  const kept = [
    '   <- tools: exec(52 characters) | view_image(18 characters)',
    '   <- no tools • status done • text: [532 characters]',
    '   ~ judge: finished',
    '-> image z-image-turbo • n=1 • 1024x1024 • seed 7 • prompt [9 characters]',
    '   ~ no text extracted from 2 attached file(s)',
    '-> deepseek-v4-1-flash-classic (classic) • 644 msgs • 7 tools [exec,wait] • stream=true',
    '   ~ invalid tool call (exec: missing required argument "input"), retrying...',
  ]
  for (const line of kept) assert.equal(hideConversationText(line), line)
  const report = buildReport({ log: ['   <- no tools • text: "my private note"'] })
  assert.ok(!report.includes('my private note'))
})
