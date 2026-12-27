/**
 * Which models are listed: VENICE_WEB_MODELS / VENICE_WEB_IMAGE_MODELS, the
 * settings file writer, /v1/models, /v1/images/models and the OpenCode sync.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { updateEnvText } from '../src/lib/env.mjs'
import { imageModelCatalog } from '../src/lib/image-catalog.mjs'
import { LONG_CONTEXT_TOKENS, excludeProOnly, longContextModels, parseNumbers, parseSelection, planVisibleImageModels, planVisibleTextModels, readsTokens, selectionValue, visibleImageModels, visibleTextModels } from '../src/lib/model-filter.mjs'
import { MODELS, proOnly } from '../src/lib/models.mjs'
import { modelList } from '../src/lib/server.mjs'

const syncScript = fileURLToPath(new URL('../src/sync.mjs', import.meta.url))
const all = Object.keys(MODELS)

test('long: the models that really read a long prompt', () => {
  const long = longContextModels()
  assert.ok(long.includes('deepseek-v4-1-flash-1214') && long.includes('z-ai-glm-5-3-flash') && long.includes('deepseek-v4-1-flash-uncensored'))
  assert.ok(!long.includes('qwen3-vl-235b-a22b'), 'reads ~40k')
  for (const id of long) assert.ok(readsTokens(id) >= LONG_CONTEXT_TOKENS)
  // forced onto the classic route, DeepSeek Uncensored reads only ~35k
  assert.ok(!longContextModels('classic').includes('deepseek-v4-1-flash-uncensored'))
})

test('parseSelection: all, none, long, ids, mixed, unknown', () => {
  const long = longContextModels()
  assert.deepEqual(parseSelection('', all), { ids: null, unknown: [] })
  assert.deepEqual(parseSelection('ALL', all), { ids: null, unknown: [] })
  assert.deepEqual(parseSelection('none', all).ids, [])
  assert.deepEqual(parseSelection('long', all, { long }).ids, long)
  const mixed = parseSelection('long, qwen3-vl-235b-a22b nope', all, { long })
  assert.deepEqual(mixed.ids, all.filter((id) => long.includes(id) || id === 'qwen3-vl-235b-a22b'))
  assert.deepEqual(mixed.unknown, ['nope'])
})

test('selectionValue and parseNumbers', () => {
  const long = longContextModels()
  assert.equal(selectionValue(all, all, { long }), 'all')
  assert.equal(selectionValue([], all, { long }), 'none')
  assert.equal(selectionValue([...long].reverse(), all, { long }), 'long')
  assert.equal(selectionValue(['qwen3-vl-235b-a22b', 'deepseek-v4-1-flash-1214'], all, { long }), 'deepseek-v4-1-flash-1214,qwen3-vl-235b-a22b')
  assert.deepEqual(parseNumbers('3, 1-2  5', 5), [0, 1, 2, 4])
  assert.equal(parseNumbers('0', 5), null)
  assert.equal(parseNumbers('6', 5), null)
  assert.equal(parseNumbers('a', 5), null)
})

test('plan: a free account hides Pro-only models; Pro or unknown lists all chosen', () => {
  const free = { pro: false }
  const text = planVisibleTextModels({ VENICE_WEB_MODELS: 'all' }, 'auto', free)
  assert.deepEqual(text, all.filter((id) => !proOnly(id)))
  assert.ok(text.includes('deepseek-v4-1-flash-uncensored') && text.includes('nvidia-nemotron-3-5-lightning-30b-a3b'))
  assert.ok(!text.includes('deepseek-v4-1-flash-1214') && !text.includes('z-ai-glm-5-3-flash') && !text.includes('qwen-3-8-27b'))
  assert.deepEqual(planVisibleTextModels({ VENICE_WEB_MODELS: 'all' }, 'auto', { pro: true }), all)
  assert.deepEqual(planVisibleTextModels({ VENICE_WEB_MODELS: 'all' }, 'auto', { pro: null }), all)
  assert.deepEqual(planVisibleTextModels({ VENICE_WEB_MODELS: 'all' }, 'auto', { error: 'upstream_error' }), all)
  assert.deepEqual(planVisibleTextModels({ VENICE_WEB_MODELS: 'all' }, 'auto', null), all)
  const images = planVisibleImageModels({}, free)
  assert.deepEqual(images, ['z-image-turbo', 'firered-image-edit', 'qwen-edit-uncensored'])
  assert.deepEqual(planVisibleImageModels({}, { pro: true }), visibleImageModels({}))
  assert.deepEqual(excludeProOnly(['qwen-3-8-27b', 'deepseek-v4-1-flash-uncensored']), ['deepseek-v4-1-flash-uncensored'])
  assert.deepEqual(modelList({ VENICE_WEB_MODELS: 'all' }, free).data.map((m) => m.id), text)
})

test('/v1/models and /v1/images/models list only the chosen models', () => {
  assert.deepEqual(modelList({}).data.map((m) => m.id), longContextModels(), 'unset VENICE_WEB_MODELS defaults to the long models')
  assert.equal(modelList({ VENICE_WEB_MODELS: 'all' }).data.length, all.length)
  assert.deepEqual(modelList({ VENICE_WEB_MODELS: 'deepseek-v4-1-flash,z-ai-glm-5-3-flash' }).data.map((m) => m.id), ['deepseek-v4-1-flash-1214', 'z-ai-glm-5-3-flash'])
  assert.equal(modelList({ VENICE_WEB_MODELS: 'none' }).data.length, 0)
  const images = imageModelCatalog('studio', visibleImageModels({ VENICE_WEB_IMAGE_MODELS: 'z-image-turbo,firered-image-edit' }))
  assert.deepEqual(images.generation.data.map((m) => m.id), ['z-image-turbo'])
  assert.deepEqual(images.edit.data.map((m) => m.id), ['firered-image-edit'])
  assert.equal(imageModelCatalog('studio', visibleImageModels({ VENICE_WEB_IMAGE_MODELS: 'none' })).generation.data.length, 0)
  assert.equal(visibleTextModels({ VENICE_WEB_MODELS: 'long' }).length, longContextModels().length)
})

test('DeepSeek 1214 Unrestricted is a normal Pro-only model (web catalogue: usesCredits false)', () => {
  const id = 'deepseek-v4-1-flash-1214-unrestricted'
  for (const plan of [null, { pro: true }, { error: 'upstream_error' }]) {
    assert.equal(modelList({}, plan).data.some((m) => m.id === id), true)
  }
  assert.equal(modelList({}, { pro: false }).data.some((m) => m.id === id), false)
  assert.equal(modelList({ VENICE_WEB_MODELS: 'none' }, { pro: true }).data.length, 0)
  const entry = modelList({}, { pro: true }).data.find((m) => m.id === id)
  assert.equal(entry.uses_credits, undefined)
  assert.equal(entry.pro_only, true)
  assert.equal(entry.context_length, 580000)
})

test('updateEnvText: replaces in place, appends, removes, keeps the rest', () => {
  const text = '# settings\nVENICE_WEB_HOST=127.0.0.1\nVENICE_WEB_MODELS=all\nVENICE_WEB_MODELS=dup\n'
  assert.equal(
    updateEnvText(text, { VENICE_WEB_MODELS: 'long', VENICE_WEB_IMAGE_MODELS: 'none', VENICE_WEB_PORT: null }),
    '# settings\nVENICE_WEB_HOST=127.0.0.1\nVENICE_WEB_MODELS=long\nVENICE_WEB_IMAGE_MODELS=none\n',
  )
  assert.equal(updateEnvText('', { VENICE_WEB_MODELS: 'none' }), 'VENICE_WEB_MODELS=none\n')
})

function runSync(env, ...args) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'venice-filter-'))
  const file = path.join(dir, 'opencode.json')
  writeFileSync(file, '{}')
  const childEnv = { ...process.env, VENICE_WEB_ENV_FILE: '', ...env }
  for (const key of ['VENICE_WEB_PORT', 'VENICE_WEB_CHAT_ROUTE', 'VENICE_WEB_API_KEY', 'VENICE_WEB_API_KEY_FILE']) delete childEnv[key]
  if (!('VENICE_WEB_MODELS' in env)) delete childEnv.VENICE_WEB_MODELS
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [syncScript, '--config', file, ...args], { env: childEnv })
    let output = ''
    child.stdout.on('data', (data) => (output += data))
    child.stderr.on('data', (data) => (output += data))
    child.on('error', reject)
    child.on('exit', (code) => {
      try {
        assert.equal(code, 0, output)
        resolve(JSON.parse(readFileSync(file, 'utf8')))
      } catch (error) {
        reject(error)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })
}

test('sync: writes only the chosen models; a hidden default moves to a listed one', async () => {
  const long = await runSync({ VENICE_WEB_MODELS: 'long' }, '--default')
  assert.deepEqual(Object.keys(long.provider['venice-web'].models), longContextModels())
  assert.equal(long.model, 'venice-web/deepseek-v4-1-flash-uncensored')
  const one = await runSync({ VENICE_WEB_MODELS: 'qwen3-vl-235b-a22b' }, '--default')
  assert.deepEqual(Object.keys(one.provider['venice-web'].models), ['qwen3-vl-235b-a22b'])
  assert.equal(one.model, 'venice-web/qwen3-vl-235b-a22b')
  assert.equal(one.small_model, 'venice-web/qwen3-vl-235b-a22b')
})

test('sync: even a local proxy decides with its own /v1/models', async (t) => {
  let seenKey
  let seenPath
  const server = http.createServer((req, res) => {
    seenKey = req.headers.authorization
    seenPath = req.url
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'deepseek-v4-1-flash-1214' }, { id: 'gone-model' }] }))
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  // made per run: a fixed key literal reads as a leaked secret to scanners
  const key = `test-${randomUUID()}`
  const written = await runSync({ VENICE_WEB_MODELS: 'none' }, '--base-url', `http://127.0.0.1:${server.address().port}/v1`, '--api-key', key)
  assert.deepEqual(Object.keys(written.provider['venice-web'].models), ['deepseek-v4-1-flash-1214'])
  assert.equal(seenKey, `Bearer ${key}`)
  assert.equal(seenPath, '/v1/models')
})

test('choose-models: answers on stdin write the settings file', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'venice-choose-'))
  try {
    const script = fileURLToPath(new URL('../src/choose-models.mjs', import.meta.url))
    const env = { ...process.env, VENICE_WEB_CONFIG_DIR: dir }
    delete env.VENICE_WEB_ENV_FILE
    delete env.VENICE_WEB_MODELS
    delete env.VENICE_WEB_IMAGE_MODELS
    const run = (input, ...args) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, [script, ...args], { env })
        let output = ''
        child.stdout.on('data', (data) => (output += data))
        child.stderr.on('data', (data) => (output += data))
        child.on('exit', (code) => resolve({ code, output }))
        child.stdin.end(input)
      })
    assert.equal((await run('2\n3\n1,7\n')).code, 0)
    assert.equal(readFileSync(path.join(dir, 'env'), 'utf8'), 'VENICE_WEB_IMAGE_MODELS=z-image-turbo,firered-image-edit\n', 'long is the default: no text line')
    assert.equal((await run('', '--text', 'all', '--images', 'all')).code, 0)
    assert.equal(readFileSync(path.join(dir, 'env'), 'utf8'), 'VENICE_WEB_MODELS=all\n', 'all is written explicitly now that long is the default')
    const bad = await run('', '--text', 'nope')
    assert.equal(bad.code, 1)
    assert.match(bad.output, /unknown model\(s\): nope/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
