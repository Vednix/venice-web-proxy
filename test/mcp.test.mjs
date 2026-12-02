/**
 * The image tools as an MCP server: the JSON-RPC handling, and the real
 * server (src/mcp-images.mjs) against a fake proxy.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TOOLS, generationBody, handleMessage, imageExtension, imageFileName, imageMime } from '../src/lib/mcp.mjs'

const serverInfo = { name: 'test', version: '0' }
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

test('handleMessage: initialize, ping, tools/list, unknown methods, notifications', async () => {
  const init = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, {}, serverInfo)
  assert.deepEqual(init.result, { protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo })
  assert.deepEqual((await handleMessage({ id: 2, method: 'ping' }, {}, serverInfo)).result, {})
  const list = await handleMessage({ id: 3, method: 'tools/list' }, {}, serverInfo)
  assert.deepEqual(list.result.tools.map((tool) => tool.name), ['generate_image', 'edit_image', 'list_image_models', 'image_usage'])
  for (const tool of TOOLS) assert.equal(tool.inputSchema.type, 'object')
  assert.equal((await handleMessage({ id: 4, method: 'resources/list' }, {}, serverInfo)).error.code, -32601)
  assert.equal(await handleMessage({ method: 'notifications/initialized' }, {}, serverInfo), null)
})

test('handleMessage: tools/call answers text, errors become isError results', async () => {
  const tools = { ok: async () => ({ text: 'done' }), refused: async () => ({ text: 'no', isError: true }), broken: async () => { throw new Error('boom') } }
  const call = (name) => handleMessage({ id: 9, method: 'tools/call', params: { name, arguments: {} } }, tools, serverInfo)
  assert.deepEqual((await call('ok')).result, { content: [{ type: 'text', text: 'done' }], isError: false })
  assert.equal((await call('refused')).result.isError, true)
  assert.deepEqual((await call('broken')).result, { content: [{ type: 'text', text: 'error: boom' }], isError: true })
  assert.equal((await call('missing')).error.code, -32602)
})

test('generationBody, file names and types', () => {
  assert.deepEqual(generationBody({ prompt: 'a cat', model: 'chroma', size: '', seed: 7 }), { prompt: 'a cat', response_format: 'b64_json', n: 1, model: 'chroma', seed: 7 })
  assert.throws(() => generationBody({ prompt: ' ' }), /prompt is required/)
  assert.equal(imageFileName('z/image', 0, 'png', new Date('2026-11-29T06:50:01.123Z')), '20261129-065001-z_image.png')
  assert.equal(imageFileName('chroma', 1, 'webp', new Date('2026-11-29T06:50:01Z')), '20261129-065001-chroma-2.webp')
  assert.equal(imageExtension(PNG), 'png')
  assert.equal(imageExtension(Buffer.from('RIFF0000WEBP')), 'webp')
  assert.equal(imageMime(PNG), 'image/png')
  assert.equal(imageMime(Buffer.from([0xff, 0xd8, 0xff])), 'image/jpeg')
  assert.equal(imageMime(Buffer.from('hello')), null)
})

/** Runs src/mcp-images.mjs in `cwd` against `base`, sends `messages`, resolves to the replies. */
function runServer(cwd, base, key, messages) {
  const script = fileURLToPath(new URL('../src/mcp-images.mjs', import.meta.url))
  const env = { ...process.env, VENICE_WEB_MCP_BASE_URL: base, VENICE_WEB_MCP_API_KEY: key, VENICE_WEB_ENV_FILE: '' }
  const child = spawn(process.execPath, [script], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const replies = []
  let buffer = ''
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => (child.kill(), reject(new Error(`timeout; got ${JSON.stringify(replies)}`))), 10_000)
    child.stdout.on('data', (chunk) => {
      buffer += chunk
      let at
      while ((at = buffer.indexOf('\n')) >= 0) {
        replies.push(JSON.parse(buffer.slice(0, at)))
        buffer = buffer.slice(at + 1)
        if (replies.length === messages.filter((m) => m.id !== undefined).length) {
          clearTimeout(timer)
          child.kill()
          resolve(replies)
        }
      }
    })
    for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`)
  })
}

test('mcp-images: saves generated and edited pictures, reports a refusal', async () => {
  const key = `vw-${randomUUID()}`
  const seen = []
  const proxy = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null })
      res.setHeader('content-type', 'application/json')
      if (req.url === '/v1/usage') return res.end(JSON.stringify({ object: 'usage', images: { used: 3, limit: null } }))
      if (req.url === '/v1/images/models') return res.end(JSON.stringify({ route: 'studio', generation: { data: [] }, edit: { data: [] } }))
      const parsed = JSON.parse(body)
      if (parsed.prompt === 'refuse me') {
        res.statusCode = 400
        return res.end(JSON.stringify({ error: { message: 'Venice did not draw this picture', code: 'content_policy_violation' } }))
      }
      res.end(JSON.stringify({ created: 1, data: [{ b64_json: PNG.toString('base64'), seed: 42 }] }))
    })
  })
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'venice-mcp-'))
  try {
    writeFileSync(path.join(cwd, 'source.png'), PNG)
    const base = `http://127.0.0.1:${proxy.address().port}/v1`
    const call = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
    const replies = await runServer(cwd, base, key, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      call(2, 'generate_image', { prompt: 'a lighthouse', model: 'chroma' }),
      call(3, 'edit_image', { image: 'source.png', prompt: 'add a bow', output_dir: 'out' }),
      call(4, 'generate_image', { prompt: 'refuse me' }),
      call(5, 'list_image_models', {}),
      call(6, 'image_usage', {}),
    ])
    const byId = Object.fromEntries(replies.map((reply) => [reply.id, reply]))
    assert.equal(byId[1].result.serverInfo.name, 'venice-web-proxy-images')
    assert.equal(byId[2].result.isError, false)
    assert.match(byId[2].result.content[0].text, /saved 1 picture\(s\):\n.*generated-images.*-chroma\.png \(seed 42\)/)
    assert.deepEqual(readFileSync(path.join(cwd, 'generated-images', readdirSync(path.join(cwd, 'generated-images'))[0])), PNG)
    assert.equal(readdirSync(path.join(cwd, 'out')).length, 1)
    assert.equal(byId[4].result.isError, true)
    assert.match(byId[4].result.content[0].text, /^Venice refused or failed this picture/)
    assert.equal(JSON.parse(byId[5].result.content[0].text).route, 'studio')
    assert.equal(JSON.parse(byId[6].result.content[0].text).images.used, 3)
    for (const request of seen) assert.equal(request.auth, `Bearer ${key}`)
    const edit = seen.find((request) => request.url === '/v1/images/edits')
    assert.match(edit.body.images[0], /^data:image\/png;base64,/)
    assert.deepEqual(seen.find((request) => request.body?.prompt === 'a lighthouse').body, { prompt: 'a lighthouse', response_format: 'b64_json', n: 1, model: 'chroma' })
  } finally {
    proxy.close()
    rmSync(cwd, { recursive: true, force: true })
  }
})
