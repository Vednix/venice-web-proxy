/**
 * VENICE_WEB_API_KEY: with a key set, every endpoint but a bare /health wants
 * it (Bearer or x-api-key); without one the proxy stays open as before.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import { isLoopback, readApiKey } from '../src/lib/config.mjs'
import { createServer, keyMatches, requestKey } from '../src/lib/server.mjs'

// made per run: a fixed literal here reads as a leaked secret to scanners
const KEY = `test-${randomUUID()}`

async function withServer(options, fn) {
  const http = createHttpServer(createServer(options))
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve))
  try {
    return await fn(`http://127.0.0.1:${http.address().port}`)
  } finally {
    await new Promise((resolve) => http.close(resolve))
  }
}

test('requestKey reads Bearer and x-api-key; keyMatches compares them', () => {
  assert.equal(requestKey({ authorization: `Bearer ${KEY}` }), KEY)
  assert.equal(requestKey({ authorization: `bearer  ${KEY} ` }), KEY)
  assert.equal(requestKey({ 'x-api-key': KEY }), KEY)
  assert.equal(requestKey({}), '')
  assert.equal(keyMatches({ authorization: `Bearer ${KEY}` }, KEY), true)
  assert.equal(keyMatches({ authorization: `Bearer ${KEY}x` }, KEY), false)
  assert.equal(keyMatches({ authorization: 'Bearer venice-web' }, KEY), false)
  assert.equal(keyMatches({}, KEY), false)
  assert.equal(keyMatches({}, null), true)
})

test('with a key: 401 without it, the endpoints answer with it, /health hides the account', async () => {
  await withServer({ apiKey: KEY }, async (base) => {
    for (const [method, route] of [['GET', '/v1/models'], ['GET', '/v1/images/models'], ['POST', '/v1/chat/completions'], ['POST', '/v1/images/generations'], ['POST', '/reload']]) {
      const response = await fetch(`${base}${route}`, { method, headers: { authorization: 'Bearer wrong' }, body: method === 'POST' ? '{}' : undefined })
      assert.equal(response.status, 401, route)
      assert.equal((await response.json()).error.type, 'invalid_api_key')
    }
    const bare = await (await fetch(`${base}/health`)).json()
    assert.deepEqual(Object.keys(bare).sort(), ['auth', 'ok'])
    const withKey = await (await fetch(`${base}/health`, { headers: { authorization: `Bearer ${KEY}` } })).json()
    assert.ok('account' in withKey)
    assert.equal((await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${KEY}` } })).status, 200)
    assert.equal((await fetch(`${base}/v1/models`, { headers: { 'x-api-key': KEY } })).status, 200)
  })
})

test('without a key the proxy stays open', async () => {
  await withServer({ apiKey: null }, async (base) => {
    assert.equal((await fetch(`${base}/v1/models`)).status, 200)
    assert.ok('account' in (await (await fetch(`${base}/health`)).json()))
  })
})

test('readApiKey: the variable, else the first line of the file; isLoopback', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'venice-key-'))
  const file = path.join(dir, 'key')
  writeFileSync(file, `${KEY}\n`)
  assert.equal(readApiKey({ VENICE_WEB_API_KEY: ` ${KEY} ` }), KEY)
  assert.equal(readApiKey({ VENICE_WEB_API_KEY_FILE: file }), KEY)
  assert.equal(readApiKey({}), null)
  assert.throws(() => readApiKey({ VENICE_WEB_API_KEY_FILE: path.join(dir, 'missing') }), /VENICE_WEB_API_KEY_FILE/)
  for (const address of ['127.0.0.1', 'localhost', '::1', '127.0.0.2']) assert.equal(isLoopback(address), true, address)
  for (const address of ['0.0.0.0', '192.168.1.10', '::']) assert.equal(isLoopback(address), false, address)
})
