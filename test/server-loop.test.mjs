import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { collectStream, createServer, PLAN_FREE_REFRESH_MS, planRefreshDelayMs } from '../src/lib/server.mjs'
import { UpstreamUnavailableError } from '../src/lib/venice.mjs'
import { NATIVE_CALL_REMINDER, clientToolFor, nativeCallReminder, preferAnswer, serverLoopMessage, shouldRetry } from '../src/lib/emulate.mjs'

const sse = (events, { close = true } = {}) => {
  const text = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
  let cancelled = false
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
      // an open stream is what a live upstream looks like; only then does cancel() reach it
      if (close) controller.close()
    },
    cancel() {
      cancelled = true
    },
  })
  return { body, wasCancelled: () => cancelled }
}

// one Venice agent step: a tool_call_generation item, with the native call it detected
const step = (n, name = 'bash') => [
  { type: 'response.output_item.added', output_index: n, item: { type: 'veniceai:tool_call_generation', id: `tcg_agent-node:llm:${n}` } },
  { type: 'veniceai:tool_call_generation.in_progress', item_id: `tcg_agent-node:llm:${n}`, detected_tools: [{ type: 'Unrecognized', name }] },
  { type: 'response.output_item.done', output_index: n, item: { type: 'veniceai:tool_call_generation', id: `tcg_agent-node:llm:${n}`, status: 'completed' } },
]
const message = (index, text) => [
  { type: 'response.output_item.added', output_index: index, item: { type: 'message' } },
  { type: 'response.output_text.delta', output_index: index, delta: text },
  { type: 'response.completed' },
]

async function drain(generator) {
  for (;;) {
    const { value, done } = await generator.next()
    if (done) return value
  }
}

const mapping = { emulatedTools: true, request: { modelId: 'm' } }
const chunk = (delta) => ({ delta })

test('1214 Unrestricted is a normal Pro-only model: a free plan is refused before inference', async () => {
  const input = { model: 'deepseek-v4-1-flash-1214-unrestricted' }
  const refused = await chatTurn([], { input, plan: { pro: false, plan: 'free' } })
  assert.equal(refused.status, 403)
  assert.equal(refused.last.error.code, 'pro_only_model')
  assert.equal(refused.requests.length, 0)

  const attempted = await chatTurn([402], { input })
  assert.equal(attempted.status, 402)
  assert.equal(attempted.requests[0].modelId, input.model)
})

// Exercise the HTTP handler without opening a socket or loading a session.
async function chatTurn(events, { stream = false, input = {}, plan, ...options } = {}) {
  const requests = []
  const stages = []
  const send = async (request, _mapping, _signal, stage) => {
    requests.push(request)
    stages.push(stage)
    const event = events[requests.length - 1]
    if (event instanceof Error) throw event
    if (typeof event === 'number') return new Response(null, { status: event })
    return { ok: true, body: sse(event).body }
  }
  const handler = createServer({ apiKey: null, chat: { send, retryMs: 0, judge: async () => null, ...options }, plan: plan ?? { pro: true, plan: 'pro' } })
  const body = {
    model: 'deepseek-v4-1-flash', reasoning_effort: 'high', stream,
    tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object' } } }],
    messages: [{ role: 'user', content: 'Read the color.' }],
    ...input,
  }
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    url: '/v1/chat/completions', method: 'POST', headers: { host: 'localhost' },
  })
  let status, raw = ''
  await handler(req, {
    writeHead(code) { status = code },
    write(data) { raw += data },
    end(data = '') { raw += data },
  })
  const frames = stream && status === 200
    ? raw.split('\n').filter((s) => s.startsWith('data: {')).map((s) => JSON.parse(s.slice(6)))
    : [JSON.parse(raw)]
  return { status, requests, stages, frames, last: frames.at(-1), raw }
}

const blocked = new UpstreamUnavailableError('Cloudflare challenge (HTTP 403)', { code: 'cloudflare_challenge' })
const clientCall = message(0, '{"status":"continue","content":"","tool_calls":[{"name":"read","arguments":{}}]}')

const repeatedInput = {
  model: 'deepseek-v4-1-flash-uncensored',
  messages: [{ role: 'user', content: 'Report the color and quantity.' }, ...['first', 'second'].flatMap((id) => [
    { role: 'assistant', tool_calls: [{ id, type: 'function', function: { name: 'read', arguments: '{"path":"order"}' } }] },
    { role: 'tool', tool_call_id: id, content: 'green; quantity in units' },
  ])],
}
const readFiles = (...paths) => message(0, JSON.stringify({
  status: 'continue', content: '', tool_calls: paths.map((path) => ({ name: 'read', arguments: { path } })),
}))

for (const stream of [true, false]) {
  test(`reconsider a third identical read before emitting client calls (stream=${stream})`, async () => {
    const judge = async () => ({ verdict: 'redirect' })
    const result = await chatTurn([readFiles('order'), readFiles('units')], { stream, input: repeatedInput, judge })
    assert.equal(result.status, 200)
    assert.equal(result.requests.length, 2)
    assert.equal(result.last.choices[0].finish_reason, 'tool_calls')
    assert.doesNotMatch(result.raw, /order/)
    assert.match(result.raw, /units/)
    assert.equal(result.last.usage.venice_web.repeat_redirected, true)
    assert.equal(result.last.usage.venice_web.tool_loops, 0)
    assert.deepEqual(result.requests.map((r) => r.reasoningMode), ['enabled', 'enabled'])
  })
}

test('a new or mixed batch passes through, and a deliberate poll is reconsidered only once', async () => {
  for (const paths of [['units'], ['order', 'units']]) {
    const { requests, last } = await chatTurn([readFiles(...paths)], { input: repeatedInput })
    assert.equal(requests.length, 1)
    assert.equal(last.usage.venice_web.repeated_result, true)
    assert.equal(last.choices[0].message.tool_calls.length, paths.length)
  }
  const poll = readFiles('order')
  for (const second of [poll, step(0), 429, message(0, '{}'), message(0, '{"status":"continue","content":"wait","tool_calls":[]}')]) {
    const { requests, last } = await chatTurn([poll, second], { input: repeatedInput })
    assert.equal(requests.length, 2)
    assert.equal(last.usage.venice_web.repeat_recheck, true)
    assert.equal(last.choices[0].message.tool_calls.length, 1)
    assert.equal(last.choices[0].message.tool_calls[0].function.arguments, '{"path":"order"}')
  }
})

test('plan gate: a free account refuses Pro-only chat models before any upstream send', async () => {
  const free = { pro: false, plan: 'free' }
  const refused = await chatTurn([clientCall], { input: { model: 'qwen-3-8-27b' }, plan: free })
  assert.equal(refused.status, 403)
  assert.equal(refused.requests.length, 0)
  assert.equal(refused.last.error.code, 'pro_only_model')
  const alsoRefused = await chatTurn([clientCall], { input: { model: 'deepseek-v4-1-flash-1214' }, plan: free })
  assert.equal(alsoRefused.status, 403)
  assert.equal(alsoRefused.requests.length, 0)
  const allowed = await chatTurn([clientCall], { input: { model: 'deepseek-v4-1-flash-uncensored' }, plan: free })
  assert.equal(allowed.requests.length, 1)
  assert.equal(allowed.last.choices[0].finish_reason, 'tool_calls')
  // an unknown or unread plan hides and refuses nothing (1214: Pro-only on the agent route)
  for (const plan of [{ pro: null, plan: null }, { error: 'upstream_error' }]) {
    const v = await chatTurn([clientCall], { input: { model: 'deepseek-v4-1-flash-1214' }, plan })
    assert.equal(v.requests.length, 1)
  }
})

test('planRefreshDelayMs: a paid period waits for its end; free, grace and unknown recheck in five minutes', () => {
  const now = Date.parse('2026-12-25T12:00:00Z')
  const pro = (extra = {}) => ({ pro: true, plan: 'pro', subscription: { expires_at: '2026-12-26T12:00:00Z', expired: false, payment_failed: false, payment_failed_at: null }, ...extra })
  assert.equal(planRefreshDelayMs(pro(), now), 24 * 60 * 60 * 1000)
  assert.equal(planRefreshDelayMs(pro({ subscription: { expires_at: '2026-12-26T12:00:00Z', expired: false, payment_failed: true, payment_failed_at: '2026-12-24T00:00:00.000Z' } }), now), PLAN_FREE_REFRESH_MS)
  assert.equal(planRefreshDelayMs(pro({ subscription: { expires_at: '2026-12-24T12:00:00Z', expired: true, payment_failed: true, payment_failed_at: '2026-12-24T00:00:00.000Z' } }), now), PLAN_FREE_REFRESH_MS)
  assert.equal(planRefreshDelayMs({ pro: false, plan: 'free' }, now), PLAN_FREE_REFRESH_MS)
  assert.equal(planRefreshDelayMs({ pro: null, plan: null }, now), PLAN_FREE_REFRESH_MS)
  assert.equal(planRefreshDelayMs({ error: 'upstream_error' }, now), PLAN_FREE_REFRESH_MS)
  assert.equal(planRefreshDelayMs({ pro: true, plan: 'pro', subscription: null }, now), PLAN_FREE_REFRESH_MS)
})

test('plan gate: a free account refuses Pro-only image generation before upstream', async () => {
  const handler = createServer({ apiKey: null, plan: { pro: false, plan: 'free' } })
  const body = JSON.stringify({ prompt: 'a red cube', model: 'chroma' })
  const req = Object.assign(Readable.from([Buffer.from(body)]), {
    url: '/v1/images/generations', method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json' },
  })
  let status, raw = ''
  await handler(req, { writeHead(c) { status = c }, write(d) { raw += d }, end(d = '') { raw += d } })
  assert.equal(status, 403)
  assert.equal(JSON.parse(raw).error.code, 'pro_only_model')
})

test('a recheck shares the retry budget with native recovery', async () => {
  const { requests, last } = await chatTurn([step(0), step(0), readFiles('order')], { input: repeatedInput })
  assert.equal(requests.length, 3)
  assert.equal(last.usage.venice_web.repeat_recheck, undefined)
  assert.equal(last.choices[0].finish_reason, 'tool_calls')
})

test('require a positive verdict to replace a lookup with an answer; preserve pending polls', async () => {
  const answer = message(0, '{"status":"done","content":"Green","tool_calls":[]}')
  for (const verdict of ['keep', 'finished', undefined, 'redirect']) {
    const judge = async () => verdict && { verdict }
    const { requests, last } = await chatTurn([readFiles('order'), answer], { input: repeatedInput, judge })
    assert.equal(requests.length, 2)
    assert.equal(last.choices[0].finish_reason, verdict === 'redirect' ? 'stop' : 'tool_calls')
    assert.equal(!!last.usage.venice_web.repeat_redirected, verdict === 'redirect')
  }
})

test('discard speculative reasoning and keep the original call for a mixed batch or question', async () => {
  for (const retry of [readFiles('order', 'units'), message(0, '{"status":"ask","content":"Continue?","tool_calls":[]}')]) {
    const candidate = [{ type: 'response.reasoning_text.delta', delta: 'discard-me' }, ...retry]
    const { raw, last } = await chatTurn([readFiles('order'), candidate], { input: repeatedInput, stream: true })
    assert.doesNotMatch(raw, /discard-me|Continue\?|units/)
    assert.match(raw, /order/)
    assert.equal(last.usage.venice_web.repeat_redirected, undefined)
  }
})

test('accept a fresh read with its reasoning exactly once and never substitute a write', async () => {
  const candidate = [{ type: 'response.reasoning_text.delta', delta: 'accepted-marker' }, ...readFiles('units')]
  const judge = async () => ({ verdict: 'redirect' })
  const { raw } = await chatTurn([readFiles('order'), candidate], { input: repeatedInput, stream: true, judge })
  assert.equal(raw.match(/accepted-marker/g)?.length, 1)
  const input = { ...repeatedInput, tools: ['read', 'write'].map((name) => ({ type: 'function', function: { name } })) }
  const write = message(0, '{"status":"continue","tool_calls":[{"name":"write","arguments":{"path":"other"}}]}')
  const { last } = await chatTurn([readFiles('order'), write], { input, judge })
  assert.equal(last.choices[0].message.tool_calls[0].function.name, 'read')
})

test('no unrelated diversion when the user requested a poll or the judge failed', async () => {
  const input = { ...repeatedInput, messages: repeatedInput.messages.map((m) => {
    if (m.role === 'user') return { ...m, content: 'Poll order until ready.' }
    return m.role === 'tool' ? { ...m, content: 'pending' } : m
  }) }
  for (const judge of [async () => null, async () => ({ verdict: 'keep' }), async () => { throw new Error('offline') }]) {
    const { last } = await chatTurn([readFiles('order'), readFiles('unrelated')], { input, judge })
    assert.equal(last.choices[0].message.tool_calls[0].function.arguments, '{"path":"order"}')
    assert.equal(last.usage.venice_web.repeat_redirected, undefined)
  }
})

test('usage reports compaction even on a discarded attempt and counts only the kept prompt', async () => {
  const compact = { type: 'response.output_item.done', item: { type: 'veniceai:compaction', summary: 'sample' } }
  const { requests, last } = await chatTurn([[compact, ...step(0)], clientCall])
  const kept = requests[1]
  const chars = kept.systemPrompt.instructions.length + kept.messages.map((m) => m.content[0].text).join('').length
  assert.equal(last.usage.prompt_tokens, Math.ceil(chars / 3.2) + kept.messages.length * 4)
  assert.equal(last.usage.venice_web.compaction_detected, true)
})

test('a progress message before an interrupted native step cannot be a successful stop', async () => {
  const start = message(0, 'I will look up the color.').slice(0, -1)
  const { last, raw } = await chatTurn([[...start, ...step(1)], blocked, blocked], { stream: true })
  assert.equal(last.error.code, 'cloudflare_challenge')
  assert.doesNotMatch(raw, /look up|"finish_reason":"stop"/)
})

test('an explicit continue without a call never turns into a successful stop', async () => {
  const progress = message(0, '{"content":"Checking.","status":"continue","tool_calls":[]}')
  const { last } = await chatTurn([progress, progress, progress])
  assert.equal(last.error.code, 'incomplete_tool_turn')
  const failed = await chatTurn([progress, blocked, blocked])
  assert.equal(failed.last.error.code, 'cloudflare_challenge')
})

for (const stream of [true, false]) {
  test(`recover once from a challenge during a tool retry (stream=${stream})`, async () => {
    const { requests, stages, last, raw } = await chatTurn([step(0), blocked, clientCall], { stream })
    assert.equal(requests.length, 3)
    assert.deepEqual(stages, ['chat-initial', 'chat-tool-retry', 'chat-tool-retry-transient-retry'])
    assert.deepEqual(requests[1], requests[2])
    assert.equal(last.choices[0].finish_reason, 'tool_calls')
    assert.doesNotMatch(raw, /empty reply/)
  })

  test(`a persistent challenge is a typed failure, never a blank success (stream=${stream})`, async () => {
    const { status, requests, last, raw } = await chatTurn([step(0), blocked, blocked], { stream })
    assert.equal(requests.length, 3)
    assert.equal(status, stream ? 200 : 503)
    assert.equal(last.error.code, 'cloudflare_challenge')
    if (stream) assert.equal(last.error.status, 503)
    assert.doesNotMatch(raw, /empty reply|"finish_reason":"stop"|\[DONE\]/)
  })
}

test('the first send and subsequent tool retries share one transient retry', async () => {
  const { requests, last } = await chatTurn([blocked, step(0), blocked, clientCall])
  assert.equal(requests.length, 3)
  assert.equal(last.error.code, 'cloudflare_challenge')
})

test('a refused tool retry preserves the HTTP status', async () => {
  const { status, last } = await chatTurn([step(0), 429])
  assert.equal(status, 429)
  assert.equal(last.error.code, 'venice_rate_limited')
})

test('collectStream stops a Venice tool loop at its first native step', async () => {
  const events = [...step(0), ...step(1), ...step(2), ...step(3), ...step(4), ...message(5, 'gave up')]
  const { body, wasCancelled } = sse(events, { close: false })
  const state = await drain(collectStream(body, mapping, chunk, { stopServerLoop: true }))
  assert.equal(state.serverLoop, true)
  assert.equal(state.steps.size, 1)
  assert.deepEqual([...state.nativeTools], ['bash'])
  assert.equal(state.text, '')
  assert.equal(wasCancelled(), true)
})

test('collectStream lets a reply without native steps through', async () => {
  const events = [...message(0, '{"content":"","status":"continue","tool_calls":[]}')]
  const state = await drain(collectStream(sse(events).body, mapping, chunk, { stopServerLoop: true }))
  assert.equal(state.serverLoop, false)
  assert.equal(state.steps.size, 0)
  assert.equal(state.terminal, true)
  assert.match(state.text, /status/)
})

test('collectStream reads a loop to the end when stopping is explicitly off', async () => {
  const events = [...step(0), ...step(1), ...step(2), ...step(3), ...step(4), ...message(5, 'gave up')]
  const state = await drain(collectStream(sse(events).body, mapping, chunk, { stopServerLoop: false }))
  assert.equal(state.serverLoop, false)
  assert.equal(state.text, 'gave up')
})

test('shouldRetry: a stopped Venice loop requests a named reminder and signals the reasoning fallback', () => {
  assert.deepEqual(shouldRetry({ message: serverLoopMessage(), lastRole: 'tool' }), {
    retry: true,
    reason: 'venice tool loop',
    reminder: NATIVE_CALL_REMINDER,
    disableReasoning: true,
  })
  const named = shouldRetry({ message: serverLoopMessage(new Set(['functions.exec_command'])), lastRole: 'tool', available: ['exec_command', 'view_image'] })
  assert.equal(named.disableReasoning, true)
  assert.ok(named.reminder.startsWith(NATIVE_CALL_REMINDER))
  assert.match(named.reminder, /called "functions.exec_command" with native function calling/)
  assert.match(named.reminder, /"functions.exec_command" is the tool "exec_command": write {"name":"exec_command","arguments":{...}}/)
})

test('clientToolFor maps the native names seen in real loops to the client tool, only when one fits', () => {
  const codex = ['exec_command', 'write_stdin', 'view_image', 'apply_patch', 'image_gen__imagegen']
  assert.equal(clientToolFor('exec_command', codex), 'exec_command')
  assert.equal(clientToolFor('functions.exec_command', codex), 'exec_command')
  assert.equal(clientToolFor('exec', codex), 'exec_command')
  assert.equal(clientToolFor('functions.exec', codex), 'exec_command')
  assert.equal(clientToolFor('imagegen', codex), 'image_gen__imagegen')
  assert.equal(clientToolFor('image_gen__imagegen', codex), 'image_gen__imagegen')
  // two candidates, or none: no guess
  assert.equal(clientToolFor('exec', ['exec_command', 'exec_python']), null)
  assert.equal(clientToolFor('view_media', codex), null)
  assert.equal(clientToolFor('', codex), null)
})

test('nativeCallReminder names an unknown native call without inventing a tool', () => {
  assert.equal(nativeCallReminder([], ['bash']), NATIVE_CALL_REMINDER)
  const text = nativeCallReminder(['view_media', 'exec'], ['exec_command'])
  assert.match(text, /"view_media" is not a tool name; "exec" is the tool "exec_command"/)
})

test('preferAnswer: any real reply beats a stopped loop', () => {
  const answer = { content: 'Toplam 20', tool_calls: null, sawEnvelope: true }
  assert.equal(preferAnswer(answer, serverLoopMessage()), true)
  assert.equal(preferAnswer(serverLoopMessage(), answer), false)
})

for (const stream of [false, true]) {
  test(`guard even the final attempt against a native loop (stream=${stream})`, async () => {
    const lastAttempt = [...step(0), ...message(1, 'Tool not found')]
    const { status, last, raw, requests } = await chatTurn([step(0), step(0), lastAttempt], { stream })
    assert.equal(requests.length, 3)
    assert.equal(status, stream ? 200 : 502)
    assert.equal(last.error.code, 'venice_tool_loop')
    assert.doesNotMatch(raw, /Tool not found|empty reply|"finish_reason":"stop"/)
  })
}

test('keep reasoning for one recovery, then disable it; off disables immediately', async () => {
  for (const loopPolicy of ['keep', 'off']) {
    const { requests, last } = await chatTurn([step(0), step(0), clientCall], { loopPolicy })
    assert.deepEqual(requests.map((r) => r.reasoningMode), ['enabled', loopPolicy === 'keep' ? 'enabled' : 'disabled', 'disabled'])
    assert.equal(last.usage.venice_web.tool_loops, 2)
    assert.equal(last.choices[0].finish_reason, 'tool_calls')
    assert.equal(requests[2].messages.length, requests[0].messages.length + 1)
    for (const r of requests) assert.deepEqual([...r.tools, ...r.clientTools], [])
  }
})

test('by default the first native loop already turns reasoning off', async () => {
  const { requests, last } = await chatTurn([step(0), step(0), clientCall])
  assert.deepEqual(requests.map((r) => r.reasoningMode), ['enabled', 'disabled', 'disabled'])
  assert.equal(last.choices[0].finish_reason, 'tool_calls')
})

test('emulated reasoning from a discarded loop attempt is not forwarded', async () => {
  const looped = [{ type: 'response.reasoning_text.delta', delta: 'loop-thought' }, ...step(0)]
  const accepted = [{ type: 'response.reasoning_text.delta', delta: 'real-thought' }, ...clientCall]
  const { raw, last } = await chatTurn([looped, accepted], { stream: true })
  assert.doesNotMatch(raw, /loop-thought/)
  assert.equal(raw.match(/real-thought/g)?.length, 1)
  assert.equal(last.choices[0].finish_reason, 'tool_calls')
})

test('exhausted empty and unknown tool replies are errors, not invented client calls', async () => {
  for (const [calls, code] of [[[], 'empty_reply'], [[{ name: 'nonexistent', arguments: {} }], 'invalid_tool_call']]) {
    const reply = message(0, JSON.stringify({ content: '', tool_calls: calls }))
    const { last, status, requests } = await chatTurn([reply, reply, reply])
    assert.equal(requests.length, 3)
    assert.equal(status, 502)
    assert.equal(last.error.code, code)
  }
})
