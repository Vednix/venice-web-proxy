/**
 * Cloudflare preflight: the verdict for each answer shape, the curl arguments,
 * and real curl against a local HTTPS server playing both Venice and Cloudflare.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { findCurl } from '../src/lib/curl.mjs'
import { PROBE_USER_AGENT, classifyProbe, probe, probeArgs, probeUserAgent } from '../src/preflight.mjs'

const headers = (entries) => new Headers(entries)

test('classifyProbe: JSON is reachable, a 403 page or cf-mitigated is blocked', () => {
  assert.equal(classifyProbe(400, headers({ 'content-type': 'application/json; charset=utf-8' })).verdict, 'ok')
  assert.equal(classifyProbe(401, headers({ 'content-type': 'application/json' })).verdict, 'ok')
  // what a Windows machine got on 2026-11-29: the API's own refusal, not Cloudflare's
  assert.equal(classifyProbe(403, headers({ 'content-type': 'application/json' })).verdict, 'ok')
  assert.equal(classifyProbe(403, headers({ 'content-type': 'text/html; charset=UTF-8' })).verdict, 'blocked')
  assert.equal(classifyProbe(403, headers({ 'content-type': 'text/html', 'cf-mitigated': 'challenge' })).verdict, 'blocked')
  assert.match(classifyProbe(503, headers({ 'cf-mitigated': 'challenge' })).reason, /challenge \(HTTP 503\)/)
  assert.equal(classifyProbe(502, headers({ 'content-type': 'text/html' })).verdict, 'unknown')
  assert.equal(classifyProbe(200, headers({})).verdict, 'unknown')
})

test('probeArgs: the transport the proxy uses, no SSE accept, no cookie', () => {
  const args = probeArgs('UA/1', ['--tlsv1.3'], 'https://example.test/x')
  assert.ok(args.includes('--http1.1'))
  assert.ok(args.includes('--tlsv1.3'))
  assert.equal(args[args.indexOf('-A') + 1], 'UA/1')
  assert.equal(args.at(-1), 'https://example.test/x')
  assert.ok(!args.some((arg) => /event-stream|cookie/i.test(arg)))
})

test('probeUserAgent: the session user agent, else the default', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'venice-preflight-'))
  try {
    const file = path.join(dir, 'session.json')
    assert.equal(probeUserAgent(file), PROBE_USER_AGENT)
    writeFileSync(file, JSON.stringify({ userAgent: 'Session/1' }))
    assert.equal(probeUserAgent(file), 'Session/1')
    writeFileSync(file, '{broken')
    assert.equal(probeUserAgent(file), PROBE_USER_AGENT)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('probe: real curl against a local HTTPS server', async (t) => {
  if (!findCurl()) return t.skip('curl is not installed')
  const https = await import('node:https')
  const dir = mkdtempSync(path.join(tmpdir(), 'venice-preflight-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  try {
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
        '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost',
        '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')],
      { stdio: 'ignore' },
    )
  } catch {
    return t.skip('openssl cannot make a test certificate here')
  }
  const seen = []
  const server = https.createServer({ key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
    seen.push({ url: req.url, method: req.method, headers: req.headers })
    if (req.url === '/blocked') {
      res.writeHead(403, { 'content-type': 'text/html; charset=UTF-8', 'cf-mitigated': 'challenge' })
      return res.end('<title>Just a moment...</title>')
    }
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end('{"error":"Invalid request body"}')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const previous = process.env.CURL_CA_BUNDLE
  process.env.CURL_CA_BUNDLE = path.join(dir, 'cert.pem')
  t.after(() => (previous === undefined ? delete process.env.CURL_CA_BUNDLE : (process.env.CURL_CA_BUNDLE = previous)))

  const base = `https://127.0.0.1:${server.address().port}`
  const ok = await probe({ userAgent: 'UA/1', url: `${base}/api/inference/chat` })
  assert.deepEqual([ok.verdict, ok.status], ['ok', 400], ok.reason)
  const blocked = await probe({ userAgent: 'UA/1', url: `${base}/blocked` })
  assert.deepEqual([blocked.verdict, blocked.status], ['blocked', 403], blocked.reason)
  assert.equal(seen[0].method, 'POST')
  assert.equal(seen[0].headers['user-agent'], 'UA/1')
  assert.equal(seen[0].headers.cookie, undefined)

  const down = await probe({ userAgent: 'UA/1', url: 'https://127.0.0.1:1/' })
  assert.equal(down.verdict, 'unknown')
})
