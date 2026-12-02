/**
 * The Codex image skill (skills/venice): its Python script against a fake
 * proxy. Skipped where python3 is missing.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../skills/venice/scripts/venice_image.py', import.meta.url))
const python = ['python3', 'python'].find((name) => spawnSync(name, ['--version']).status === 0)
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

function run(cwd, env, ...args) {
  return new Promise((resolve) => {
    const child = spawn(python, [script, ...args], { cwd, env: { ...process.env, ...env } })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => (err += chunk))
    child.on('close', (status) => resolve({ status, out, err }))
  })
}

test('skill script: saves every picture, prints the paths, seeds and Markdown; reports a refusal', { skip: !python && 'no python' }, async () => {
  const key = `vw-${randomUUID()}`
  const seen = []
  const proxy = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}')
      seen.push({ url: req.url, auth: req.headers.authorization, body: parsed })
      res.setHeader('content-type', 'application/json')
      if (req.url === '/v1/usage') return res.end(JSON.stringify({ object: 'usage', images: { used: 7 } }))
      if (parsed.prompt === 'refuse me') {
        res.statusCode = 400
        return res.end(JSON.stringify({ error: { message: 'Venice did not draw this picture', code: 'content_policy_violation' } }))
      }
      res.end(JSON.stringify({ data: Array.from({ length: parsed.n ?? 1 }, (_, i) => ({ b64_json: PNG.toString('base64'), seed: 10 + i })) }))
    })
  })
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'venice-skill-'))
  const env = { HOME: cwd, USERPROFILE: cwd, VENICE_PROXY_URL: `http://127.0.0.1:${proxy.address().port}/v1`, VENICE_PROXY_API_KEY: key }
  try {
    const two = await run(cwd, env, 'generate', '--prompt', 'a lighthouse', '--model', 'chroma', '--n', '2', '--aspect-ratio', '16:9')
    assert.equal(two.status, 0, two.err)
    const files = readdirSync(path.join(cwd, 'generated-images')).sort()
    assert.equal(files.length, 2)
    assert.match(files[0], /-chroma-1\.png$/)
    assert.deepEqual(readFileSync(path.join(cwd, 'generated-images', files[1])), PNG)
    assert.match(two.out, /chroma-1\.png {2}\(seed 10\)/)
    assert.match(two.out, /!\[[^\]]*chroma-2\.png\]\([^)]*generated-images\/[^)]*chroma-2\.png\)/)
    assert.deepEqual(seen[0].body, { prompt: 'a lighthouse', n: 2, response_format: 'b64_json', model: 'chroma', aspect_ratio: '16:9' })
    assert.equal(seen[0].auth, `Bearer ${key}`)

    const named = await run(cwd, env, 'generate', '--prompt', 'one', '--output', path.join(cwd, 'cover.webp'))
    assert.equal(named.status, 0, named.err)
    assert.ok(readdirSync(cwd).includes('cover.png'), 'the suffix follows the picture')

    const usage = await run(cwd, env, 'usage')
    assert.equal(usage.status, 0, usage.err)
    assert.equal(JSON.parse(usage.out).images.used, 7)
    assert.equal(seen.at(-1).url, '/v1/usage')

    const refused = await run(cwd, env, 'generate', '--prompt', 'refuse me')
    assert.equal(refused.status, 1)
    assert.match(refused.err, /Venice refused or failed this picture \(HTTP 400, content_policy_violation\)/)
  } finally {
    proxy.close()
    rmSync(cwd, { recursive: true, force: true })
  }
})
