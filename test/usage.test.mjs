import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  currentUsage,
  nextReset,
  parseLimit,
  parseResetTime,
  rateLimitHeaders,
  recordLimited,
  recordUsage,
  recordVeniceHeaders,
  usageDay,
  usageHeaders,
  usageReport,
} from '../src/lib/usage.mjs'

const at = (iso) => Date.parse(iso)

test('settings: reset time HH:MM UTC and daily limits', () => {
  assert.equal(parseResetTime('00:00'), 0)
  assert.equal(parseResetTime(' 3:30 '), 210)
  assert.equal(parseResetTime('23:59'), 1439)
  for (const bad of ['24:00', '12:60', 'noon', '', undefined, '1230']) assert.equal(parseResetTime(bad), null, String(bad))
  assert.equal(parseLimit('50'), 50)
  assert.equal(parseLimit(' 0 '), 0)
  for (const bad of ['', '-1', '2.5', 'many', undefined]) assert.equal(parseLimit(bad), null, String(bad))
})

test('the usage day starts at the reset time', () => {
  assert.equal(usageDay(at('2026-12-02T23:59:00Z')), '2026-12-02')
  assert.equal(usageDay(at('2026-12-03T00:00:00Z')), '2026-12-03')
  // reset at 03:00 UTC: 02:59 still belongs to the day before
  assert.equal(usageDay(at('2026-12-03T02:59:00Z'), 180), '2026-12-02')
  assert.equal(usageDay(at('2026-12-03T03:00:00Z'), 180), '2026-12-03')
  assert.equal(nextReset(at('2026-12-02T10:00:00Z')).toISOString(), '2026-12-03T00:00:00.000Z')
  assert.equal(nextReset(at('2026-12-03T02:00:00Z'), 180).toISOString(), '2026-12-03T03:00:00.000Z')
  assert.equal(nextReset(at('2026-12-03T04:00:00Z'), 180).toISOString(), '2026-12-04T03:00:00.000Z')
})

test('counts per kind, reset on a new day, Venice headers kept across it', () => {
  let state = null
  state = recordUsage(state, 'images', 2, at('2026-12-02T10:00:00Z'))
  state = recordUsage(state, 'images', 1, at('2026-12-02T11:00:00Z'))
  state = recordUsage(state, 'edits', 1, at('2026-12-02T12:00:00Z'))
  assert.deepEqual([state.day, state.images, state.edits], ['2026-12-02', 3, 1])
  assert.throws(() => recordUsage(state, 'chat', 1, at('2026-12-02T12:00:00Z')), /unknown usage kind/)
  state = recordVeniceHeaders(state, 'images', new Headers({ 'X-RateLimit-Remaining': '7', 'content-type': 'image/png' }), at('2026-12-02T12:00:00Z'))
  assert.deepEqual(state.venice.headers, { 'x-ratelimit-remaining': '7' })
  // no rate-limit headers: the last ones stay
  state = recordVeniceHeaders(state, 'edits', { 'content-type': 'image/png' }, at('2026-12-02T12:30:00Z'))
  assert.equal(state.venice.kind, 'images')
  const next = currentUsage(state, at('2026-12-03T00:00:01Z'))
  assert.deepEqual([next.day, next.images, next.edits, next.limited], ['2026-12-03', 0, 0, {}])
  assert.equal(next.venice.headers['x-ratelimit-remaining'], '7')
  assert.equal(rateLimitHeaders({ server: 'x' }), null)
})

test('report: limits known or not, a 429 means nothing is left until the reset', () => {
  const now = at('2026-12-02T18:00:00Z')
  let state = recordUsage(null, 'images', 4, now)
  let report = usageReport(state, { now, limits: { images: 10 } })
  assert.equal(report.resets_at, '2026-12-03T00:00:00.000Z')
  assert.equal(report.resets_in_seconds, 6 * 3600)
  assert.deepEqual(report.chat, { limited: false })
  assert.deepEqual(report.images, { used: 4, limit: 10, remaining: 6, limit_reached: false })
  assert.deepEqual(report.edits, { used: 0, limit: null, remaining: null, limit_reached: false })
  assert.deepEqual(usageHeaders(report, 'images'), { 'x-usage-used': '4', 'x-usage-reset': report.resets_at, 'x-usage-limit': '10', 'x-usage-remaining': '6' })
  assert.deepEqual(usageHeaders(report, 'edits'), { 'x-usage-used': '0', 'x-usage-reset': report.resets_at })

  state = recordLimited(state, 'edits', 'Too many requests', now)
  report = usageReport(state, { now, limits: {} })
  assert.equal(report.edits.remaining, 0)
  assert.equal(report.edits.limit_reached, true)
  assert.equal(report.edits.venice_message, 'Too many requests')
  // the next day the limit is lifted
  assert.equal(usageReport(state, { now: at('2026-12-03T01:00:00Z') }).edits.limit_reached, false)
  assert.equal(usageReport(recordUsage(null, 'images', 10, now), { now, limits: { images: 10 } }).images.limit_reached, true)
})

test('GET /v1/usage: limits and reset from the settings, the count from the usage file', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'venice-usage-'))
  const file = path.join(dir, 'usage.json')
  try {
    const today = usageDay(Date.now(), 0)
    writeFileSync(file, JSON.stringify({ day: today, images: 5, edits: 2, limited: {}, venice: null }))
    const script = `
      import { createServer as http } from 'node:http'
      import { createServer, setUsageFile } from ${JSON.stringify(new URL('../src/lib/server.mjs', import.meta.url).href)}
      setUsageFile(${JSON.stringify(file)})
      const server = http(createServer()).listen(0, '127.0.0.1', async () => {
        const base = 'http://127.0.0.1:' + server.address().port
        const usage = await (await fetch(base + '/v1/usage')).json()
        const bare = await (await fetch(base + '/usage')).json()
        console.log(JSON.stringify({ usage, same: bare.images.used === usage.images.used }))
        server.close()
      })`
    const env = { ...process.env, VENICE_WEB_IMAGE_DAILY_LIMIT: '20', VENICE_WEB_EDIT_DAILY_LIMIT: '', VENICE_WEB_USAGE_RESET: '00:00' }
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env })
    assert.equal(run.status, 0, run.stderr)
    const { usage, same } = JSON.parse(run.stdout.trim().split('\n').at(-1))
    assert.equal(same, true)
    assert.equal(usage.object, 'usage')
    assert.deepEqual(usage.images, { used: 5, limit: 20, remaining: 15, limit_reached: false })
    assert.deepEqual(usage.edits, { used: 2, limit: null, remaining: null, limit_reached: false })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a missing usage file starts the count at zero and is not created by reading', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'venice-usage-'))
  const file = path.join(dir, 'sub', 'usage.json')
  try {
    const script = `
      import { setUsageFile, currentUsageReport } from ${JSON.stringify(new URL('../src/lib/server.mjs', import.meta.url).href)}
      setUsageFile(${JSON.stringify(file)})
      console.log(JSON.stringify(currentUsageReport().images))`
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    assert.equal(JSON.parse(run.stdout.trim()).used, 0)
    assert.throws(() => statSync(file))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
