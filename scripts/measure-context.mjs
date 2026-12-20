#!/usr/bin/env node
/**
 * How long a prompt does each model really read? Sends prompts of growing size
 * through a running, signed-in proxy, with a code word at the very start and a
 * question about it at the end, and bisects to the largest prompt the model
 * still read whole. Each size ends one of four ways:
 *
 *   read       the model answered the code word: it saw the whole prompt
 *   truncated  it answered without the code word: Venice dropped the start
 *   refused    Venice refused the prompt as too long (413 userPromptTooLong,
 *              which the proxy answers as 400 context_length_exceeded)
 *   error      anything else (another HTTP error, a timeout); retried once
 *
 *   node scripts/measure-context.mjs [--only id,id | --all [--skip id,id]] [--tools] [--place user|system]
 *        [--base-url http://127.0.0.1:3456/v1] [--api-key KEY] [--min 20000] [--max 2600000] [--json]
 *
 * Without --only or --all it measures the classic-route models whose limit is
 * in doubt. --tools adds twelve tool definitions, as a coding app sends them
 * (the proxy then adds its tool prompt, which Venice counts too). --place
 * system puts the long text in a system message instead of the user message.
 * The API key defaults to VENICE_WEB_API_KEY from the settings file and is
 * never printed. Tokens are the proxy's own count (`usage.prompt_tokens`,
 * what OpenCode compacts on). Talks to venice.ai; not part of `npm test`.
 * One request at a time; a model takes from one to a few minutes.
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
const MIN = Number(option('min', '20000'))
const MAX = Number(option('max', '2600000'))
const place = option('place', 'user')
const withTools = flag('tools')
const DEFAULT_MODELS = ['deepseek-v4-1-flash-1214-classic', 'z-ai-glm-5-3-flash-classic', 'qwen-3-8-27b', 'qwen3-6-27b', 'zai-org-glm-5.2', 'nvidia-nemotron-3-5-lightning-30b-a3b']

const TOOLS = Array.from({ length: 12 }, (_, i) => ({
  type: 'function',
  function: {
    name: ['read', 'write', 'edit', 'bash', 'glob', 'grep', 'list', 'webfetch', 'todowrite', 'todoread', 'task', 'patch'][i],
    description: `Tool number ${i + 1} of a coding agent. It reads, writes or searches files in the project and returns the result as text.`,
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'A path in the project' }, text: { type: 'string' } }, required: ['path'] },
  },
}))

const WORDS = ['river', 'lantern', 'harbour', 'meadow', 'copper', 'violet', 'summit', 'orchard', 'canyon', 'ember', 'glacier', 'willow']
/** Plain sentences, numbered, so no two lines are the same. */
function filler(chars) {
  const lines = []
  let size = 0
  for (let n = 1; size < chars; n++) {
    const line = `Line ${n}: the ${WORDS[n % 12]} near the ${WORDS[(n * 7) % 12]} was noted on page ${(n * 37) % 1000} of the survey.\n`
    lines.push(line)
    size += line.length
  }
  return lines.join('').slice(0, chars)
}

async function attempt(model, chars) {
  const word = `KESTREL-${1000 + Math.floor(Math.random() * 9000)}`
  const opening = `The code word is ${word}. Remember it; you will be asked for it at the end.\n\n`
  const question = 'What is the code word given at the very start of this text? Reply with the code word only.'
  const text = opening + filler(Math.max(0, chars - opening.length))
  const messages = place === 'system' ? [{ role: 'system', content: text }, { role: 'user', content: question }] : [{ role: 'user', content: `${text}\n\n${question}` }]
  const started = Date.now()
  let response
  try {
    response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, stream: false, messages, ...(withTools ? { tools: TOOLS } : {}) }),
      signal: AbortSignal.timeout(600_000),
    })
  } catch (error) {
    return { outcome: 'error', detail: error.message, seconds: (Date.now() - started) / 1000 }
  }
  const body = await response.json().catch(() => ({}))
  const seconds = Math.round((Date.now() - started) / 100) / 10
  const message = String(body.error?.message ?? '')
  if (!response.ok) {
    const refused = response.status === 413 || body.error?.code === 'context_length_exceeded' || /userPromptTooLong/.test(message)
    return { outcome: refused ? 'refused' : 'error', status: response.status, detail: message.slice(0, 160), seconds }
  }
  const answer = String(body.choices?.[0]?.message?.content ?? '')
  return { outcome: answer.includes(word) ? 'read' : 'truncated', status: 200, tokens: body.usage?.prompt_tokens, detail: answer.replace(/\s+/g, ' ').slice(0, 80), seconds }
}

/** One size, with a second try after an `error`. */
async function probe(model, chars) {
  let result = await attempt(model, chars)
  if (result.outcome === 'error') result = await attempt(model, chars)
  const tokens = result.tokens ? ` ${result.tokens} tokens` : ''
  console.log(`  ${String(chars).padStart(9)} chars  ${result.outcome.padEnd(9)} HTTP ${result.status ?? '-'}${tokens}  ${result.seconds}s  ${result.detail ?? ''}`)
  return result
}

async function measure(model) {
  console.log(`\n${model}${withTools ? ' (with tools)' : ''}${place === 'system' ? ' (text in the system message)' : ''}`)
  let good = null
  let bad = null
  // double until the model stops reading the whole prompt
  for (let chars = MIN; chars <= MAX; chars *= 2) {
    const result = await probe(model, chars)
    if (result.outcome === 'read') good = { chars, ...result }
    else {
      bad = { chars, ...result }
      break
    }
  }
  if (!good) return { model, read: null, limit: bad }
  if (!bad) return { model, read: good, limit: null }
  // then halve the gap until it is under 3%
  while (bad.chars / good.chars > 1.03) {
    const chars = Math.round((good.chars + bad.chars) / 2)
    const result = await probe(model, chars)
    if (result.outcome === 'read') good = { chars, ...result }
    else bad = { chars, ...result }
  }
  return { model, read: good, limit: bad }
}

const list = await fetch(`${base}/models`, { headers }).then((r) => r.json())
const known = list.data.map((m) => m.id)
const skip = option('skip', '').split(',')
const models = (flag('all') ? known : (option('only')?.split(',') ?? DEFAULT_MODELS)).filter((id) => known.includes(id) && !skip.includes(id))
console.log(`context check through ${base}: ${models.join(', ')}`)
const results = []
for (const model of models) results.push(await measure(model))

console.log('\nmodel                                   largest read whole              first failure')
for (const { model, read, limit } of results) {
  const left = read ? `${read.chars} chars, ${read.tokens ?? '?'} tokens` : 'none'
  const right = limit ? `${limit.chars} chars: ${limit.outcome}${limit.status ? ` (HTTP ${limit.status})` : ''}` : `none up to ${MAX} chars`
  console.log(`${model.padEnd(40)}${left.padEnd(32)}${right}`)
}
if (flag('json')) console.log(JSON.stringify({ date: new Date().toISOString(), tools: withTools, place, results }))
