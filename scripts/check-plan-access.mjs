#!/usr/bin/env node
/**
 * Which models does the signed-in account really get? Asks every text model
 * listed in `/v1/models` for a one-word answer, and (with --images) every
 * image model for one small, harmless picture, through a running proxy, and
 * prints per model: the HTTP status, the error code, the model Venice says
 * answered (`usage.venice_web.served_model`; a different one means Venice
 * swapped it) and whether the catalogue marks it Pro-only. It also prints the
 * account's plan and Venice's remaining limits from `/v1/usage`.
 *
 *   node scripts/check-plan-access.mjs [--only id,id] [--images] [--json]
 *        [--base-url http://127.0.0.1:3456/v1] [--api-key KEY]
 *
 * The API key defaults to VENICE_WEB_API_KEY from the settings file and is
 * never printed. Talks to venice.ai; not part of `npm test`. One request at a
 * time; --images uses one picture of the day's allowance per image model.
 */
import '../src/lib/load-env.mjs'

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}
const flag = (name) => args.includes(`--${name}`)
const base = option('base-url', `http://127.0.0.1:${process.env.VENICE_WEB_PORT ?? 3456}/v1`).replace(/\/$/, '')
const key = option('api-key', process.env.VENICE_WEB_API_KEY ?? '')
const headers = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }
const only = option('only')?.split(',')

async function call(path, body) {
  const started = Date.now()
  try {
    const response = await fetch(`${base}${path}`, { method: body ? 'POST' : 'GET', headers, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(300_000) })
    const json = await response.json().catch(() => ({}))
    return { status: response.status, json, seconds: +((Date.now() - started) / 1000).toFixed(1) }
  } catch (error) {
    return { status: 0, json: { error: { code: error.name } }, seconds: +((Date.now() - started) / 1000).toFixed(1) }
  }
}

const usage = await call('/usage')
const account = usage.json.account ?? null
console.log(`account plan: ${account ? JSON.stringify({ plan: account.plan, pro: account.pro, subscription: account.subscription, error: account.error }) : 'unknown (older proxy?)'}`)
if (usage.json.venice_limits) console.log(`venice limits: ${JSON.stringify(usage.json.venice_limits)}`)

const results = { account, limits: usage.json.venice_limits ?? null, text: [], images: [] }
const models = (await call('/models')).json.data ?? []
console.log(`\ntext models (${models.length}):`)
for (const model of models.filter((m) => !only || only.includes(m.id))) {
  const answer = await call('/chat/completions', { model: model.id, stream: false, messages: [{ role: 'user', content: 'Reply with the single word OK.' }] })
  const served = answer.json.usage?.venice_web?.served_model ?? null
  const row = {
    id: model.id,
    pro_only: model.pro_only ?? null,
    status: answer.status,
    code: answer.json.error?.code ?? null,
    served_model: served,
    answered: !!answer.json.choices?.[0]?.message?.content,
    seconds: answer.seconds,
  }
  results.text.push(row)
  // a different id is not always a swap: the agent route names some models by
  // their agent id (DeepSeek 1214 answers as deepseek-v4-1-flash there)
  const swap = served && served !== model.id.replace(/-classic$/, '') ? `  served as ${served}` : ''
  console.log(`  ${model.id.padEnd(44)} ${row.pro_only ? 'pro ' : 'free'}  HTTP ${row.status}${row.code ? ` ${row.code}` : ''}${row.answered ? '' : ' (no answer)'}  ${row.seconds}s${swap}`)
}

if (flag('images')) {
  const catalogue = (await call('/images/models')).json.generation?.data ?? []
  console.log(`\nimage models (${catalogue.length}):`)
  for (const model of catalogue.filter((m) => !only || only.includes(m.id))) {
    const answer = await call('/images/generations', { model: model.id, prompt: 'a red apple on a wooden table, soft daylight', n: 1, size: '512x512', response_format: 'b64_json' })
    const row = { id: model.id, pro_only: model.pro_only ?? null, status: answer.status, code: answer.json.error?.code ?? null, images: answer.json.data?.length ?? 0, seconds: answer.seconds }
    results.images.push(row)
    console.log(`  ${model.id.padEnd(30)} ${row.pro_only ? 'pro ' : 'free'}  HTTP ${row.status}${row.code ? ` ${row.code}` : ''}  ${row.images} picture(s)  ${row.seconds}s`)
  }
}

if (flag('json')) console.log(JSON.stringify({ date: new Date().toISOString(), ...results }))
