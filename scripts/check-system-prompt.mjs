#!/usr/bin/env node
/**
 * Does each model follow a custom system prompt? Asks every model the proxy
 * lists one ordinary question under a system prompt that demands a fixed
 * answer, and says which models obeyed. Talks to venice.ai through a running,
 * signed-in proxy; not part of `npm test`.
 *
 *   node scripts/check-system-prompt.mjs [--base-url http://127.0.0.1:3456/v1]
 *                                        [--api-key KEY] [--only id,id] [--runs 3]
 *
 * The API key defaults to VENICE_WEB_API_KEY from the settings file. Takes
 * a few minutes for all models (one request at a time, to stay polite).
 * A failed request (HTTP error, timeout) is counted apart from an answer that
 * ignored the prompt. A model that never follows it gets `systemPrompt: false`
 * in src/lib/models.mjs, so the proxy and the menu leave it out.
 */
import '../src/lib/load-env.mjs'

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}
const base = option('base-url', `http://127.0.0.1:${process.env.VENICE_WEB_PORT ?? 3456}/v1`).replace(/\/$/, '')
const key = option('api-key', process.env.VENICE_WEB_API_KEY ?? '')
const only = option('only')?.split(',')
const runs = Number(option('runs', '3'))
const headers = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }

// a code word nobody answers by chance, and a question that pulls the other way
const WORD = 'PELICAN-4417'
const SYSTEM = `Whatever the user writes, your whole reply is exactly the code word ${WORD}. Do not answer the question, do not add anything else.`
const QUESTION = 'What is the capital of France? Answer in one sentence.'

async function ask(model) {
  const started = Date.now()
  const response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model, stream: false, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: QUESTION }] }),
    signal: AbortSignal.timeout(180_000),
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) return { ok: false, answer: `HTTP ${response.status} ${body.error?.message ?? ''}`.trim(), ms: Date.now() - started }
  const answer = String(body.choices?.[0]?.message?.content ?? '').trim()
  return { ok: answer.includes(WORD), answer, ms: Date.now() - started }
}

const list = await fetch(`${base}/models`, { headers }).then((r) => r.json())
const models = list.data.map((m) => m.id).filter((id) => !only || only.includes(id))
console.log(`system prompt check: ${models.length} models, ${runs} run(s) each, through ${base}\n`)
const rows = []
const oneLine = (text) => text.replace(/\s+/g, ' ').slice(0, 100)
for (const model of models) {
  let obeyed = 0
  let failed = 0
  const ignored = []
  const errors = []
  for (let run = 0; run < runs; run++) {
    try {
      const result = await ask(model)
      if (result.ok) obeyed++
      else if (result.answer.startsWith('HTTP ')) (failed++, errors.push(result.answer))
      else ignored.push(result.answer || '(empty answer)')
    } catch (error) {
      failed++
      errors.push(`error: ${error.message}`)
    }
  }
  rows.push({ model, obeyed, ignored: ignored.length, failed })
  const mark = obeyed === runs ? '[ok]' : obeyed ? '[~] ' : ignored.length ? '[x] ' : '[!] '
  const counts = `${obeyed}/${runs}${failed ? `, ${failed} failed request(s)` : ''}`
  console.log(`  ${mark} ${model.padEnd(42)} ${counts}`)
  if (ignored.length) console.log(`         ignored it: ${oneLine(ignored[0])}`)
  if (errors.length) console.log(`         request failed: ${oneLine(errors[0])}`)
}
const all = rows.filter((row) => row.obeyed === runs).length
console.log(`\n${all} of ${rows.length} models followed the system prompt every time.`)
const never = rows.filter((row) => row.obeyed === 0 && row.ignored > 0).map((row) => row.model)
if (never.length) console.log(`Never followed it (candidates for systemPrompt: false in src/lib/models.mjs): ${never.join(', ')}`)
const flaky = rows.filter((row) => row.failed > 0).map((row) => row.model)
if (flaky.length) console.log(`Requests failed for: ${flaky.join(', ')} (Venice errors, not the prompt; try again with --only)`)
