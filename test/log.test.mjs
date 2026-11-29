/**
 * The log keeps no conversation text unless VENICE_WEB_LOG_CONTENT is on.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { excerpt, hasConversationText } from '../src/lib/log.mjs'

test('excerpt: only the length by default, the start when asked for', () => {
  assert.equal(excerpt('Created the skill in C:/Users/someone/skills', 20, false), '[44 characters]')
  assert.equal(excerpt('', 20, false), '[0 characters]')
  assert.equal(excerpt(undefined, 20, false), '[0 characters]')
  assert.equal(excerpt('Created the skill in C:/Users/someone/skills', 7, true), '"Created"')
})

test('hasConversationText finds what older versions wrote, not the new lines', () => {
  const old = [
    '2026-11-29T22:08:24.000Z   <- tools: exec({"input":"const ws = \'Z:/Projects/Mod\';")',
    '2026-11-29T22:06:14.000Z   <- no tools • status done • text: "Created the skill"',
    '2026-11-29T22:06:14.000Z   ~ judge: finished ("The skill was created")',
    '2026-11-29T22:06:14.000Z   ~ judge: unreadable verdict "maybe", keeping the reply',
    '2026-11-29T22:06:14.000Z -> image z-image-turbo • n=1 • 1024x1024 • seed 7 • "a red fox"',
    '2026-11-29T22:06:14.000Z   <- tools: exec({})',
  ]
  for (const line of old) assert.equal(hasConversationText(line), true, line)
  const current = [
    '2026-11-29T22:08:24.000Z   <- tools: exec(52 characters) | view_image(18 characters)',
    '2026-11-29T22:06:14.000Z   <- no tools • status done • text: [532 characters]',
    '2026-11-29T22:06:14.000Z   ~ judge: finished',
    '2026-11-29T22:06:14.000Z -> image z-image-turbo • n=1 • 1024x1024 • seed 7 • prompt [9 characters]',
    '2026-11-29T22:08:29.000Z -> deepseek-v4-1-flash-classic (classic) • 644 msgs • 7 tools [exec,wait] • stream=true',
    '2026-11-29T22:08:35.000Z   ~ invalid tool call (exec: missing required argument "input"), retrying...',
  ]
  assert.equal(hasConversationText(current.join('\n')), false)
})

test('setLogging(false) silences every line; the other commands keep the default', async () => {
  const { fail, log, setLogging, warn } = await import('../src/lib/log.mjs')
  const seen = []
  const saved = [console.log, console.warn, console.error]
  console.log = console.warn = console.error = (...parts) => seen.push(parts.join(' '))
  try {
    setLogging(false)
    log('a')
    warn('b')
    fail('c')
    assert.deepEqual(seen, [])
    setLogging(true)
    log('d')
    assert.equal(seen.length, 1)
  } finally {
    ;[console.log, console.warn, console.error] = saved
    setLogging(true)
  }
})
