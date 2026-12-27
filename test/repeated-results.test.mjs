import test from 'node:test'
import assert from 'node:assert/strict'
import { buildJudgeRequest, requestIndex, toVeniceRequest } from '../src/lib/emulate.mjs'
import { REUSE_RESULTS, newReadsOnly, repeatsOnly, reviewVerdict } from '../src/lib/repeated-results.mjs'

const model = 'deepseek-v4-1-flash-uncensored'
const tools = ['shell', 'read', 'edit'].map((name) => ({ type: 'function', function: { name } }))
const user = { role: 'user', content: 'Find the outstanding item.' }
const call = (id, args, name = 'shell') => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
const output = (id, content) => ({ role: 'tool', tool_call_id: id, content })
const batch = (...calls) => ({ role: 'assistant', tool_calls: calls })
const lines = Array.from({ length: 25 }, (_, i) => `record ${i}: check complete`)
const first = [batch(call('a', { command: 'head -25 report' })), output('a', lines.join('\n'))]
const second = [batch(call('b', { command: 'head -20 report' })), output('b', lines.slice(0, 20).join('\n'))]
const input = { model, messages: [user, ...first, ...second], tools, reasoning_effort: 'high' }
const reminder = (mapping) => mapping.request.messages.at(-1).content.at(-1).text

test('a contained excerpt through a different command triggers a reminder without copying tool data', () => {
  const mapping = toVeniceRequest(input)
  assert.ok(reminder(mapping).includes(REUSE_RESULTS))
  assert.ok(reminder(mapping).includes(user.content))
  assert.doesNotMatch(reminder(mapping), /record 0|head -/)
  assert.ok(!repeatsOnly(first[0].tool_calls, mapping.repeated))
  assert.ok(!repeatsOnly(second[0].tool_calls, mapping.repeated))
  assert.ok(!repeatsOnly([call('c', { command: 'tail report' })], mapping.repeated))
  assert.equal(mapping.request.messages.length, 6)
})

test('shell is advisory only, changed results take priority over a match from another command', () => {
  const cmd = (id, command, text) => [batch(call(id, { command })), output(id, text)]
  const messages = [user, ...cmd('x', 'a', 'old'), ...cmd('y', 'b', lines[0].repeat(4)), ...cmd('z', 'a', lines[0].repeat(4))]
  assert.equal(toVeniceRequest({ ...input, messages }).repeated, null)
  messages.push(...cmd('w', 'a', lines[0].repeat(4)))
  const mapping = toVeniceRequest({ ...input, messages })
  assert.ok(mapping.repeated)
  assert.ok(!repeatsOnly([call('another', { command: 'a' })], mapping.repeated))
})

test('both sides of an alternating loop are recognised until a fresh result arrives', () => {
  const read = (id, path, result = path) => [batch(call(id, { path }, 'read')), output(id, result)]
  const messages = [user, ...read('1', 'a'), ...read('2', 'b'), ...read('3', 'a'), ...read('4', 'b')]
  const mapping = toVeniceRequest({ ...input, messages })
  assert.equal(mapping.repeated.size, 2)
  assert.ok(repeatsOnly([call('5', { path: 'a' }, 'read')], mapping.repeated))
  assert.ok(!newReadsOnly([call('6', { path: 'b' }, 'read')], messages))
  assert.ok(newReadsOnly([call('7', { path: 'c' }, 'read')], messages))
  messages.push(...read('5', 'a', 'changed'))
  assert.equal(toVeniceRequest({ ...input, messages }).repeated, null)
})

test('review both decisions against the request and full results, or keep the first call', () => {
  const proposed = batch(call('n', { path: 'units.txt' }, 'read'))
  const review = buildJudgeRequest(input, proposed, model, second[0])
  assert.match(review.systemPrompt.instructions, /polling/)
  const data = JSON.parse(review.messages[0].content[0].text)
  assert.equal(data.request, user.content)
  assert.equal(data.results[1].output, second[1].content)
  assert.equal(data.proposed[0].name, 'read')
  assert.equal(data.original[0].name, 'shell')
  const huge = { ...input, messages: [{ ...user, content: 'x'.repeat(15000) }, ...first, ...second] }
  assert.equal(buildJudgeRequest(huge, proposed, model, second[0]), null)
})

test('redirect requires all three positive classifications', () => {
  const positive = { task: 'static', evidence: 'complete', proposed: 'necessary' }
  const state = { text: JSON.stringify(positive), terminal: true }
  assert.equal(reviewVerdict(state).verdict, 'redirect')
  assert.equal(reviewVerdict({ ...state, terminal: false }), null)
  assert.equal(reviewVerdict({ ...state, serverLoop: true }), null)
  for (const override of [{ task: 'monitor' }, { evidence: 'failed' }, { proposed: 'unknown' }, { evidence: undefined }]) {
    assert.equal(reviewVerdict({ ...state, text: JSON.stringify({ ...positive, ...override }) }), null)
  }
  assert.equal(reviewVerdict({ ...state, text: '{"verdict":"redirect"}' }), null)
})

test('a tool image does not hide an older read or the third most recent result', () => {
  const previous = call('old', { path: 'read-already' }, 'read')
  const image = { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }
  const messages = [user, batch(previous), output('old', 'prior result'), image, ...first, ...second]
  assert.equal(requestIndex(messages), 0)
  assert.ok(!newReadsOnly([previous], messages, requestIndex(messages)))
  const review = buildJudgeRequest({ messages }, batch(previous), model, second[0])
  assert.equal(JSON.parse(review.messages[0].content[0].text).results[0].output, 'prior result')
})

test('parallel, reversed results match by id, even with 146 tools and long history', () => {
  const calls = (i) => batch(call(`x${i}`, { path: 'x' }, 'read'), call(`y${i}`, { path: 'y' }, 'read'))
  const messages = [{ ...user, content: 'x'.repeat(640000) }, calls(1), output('y1', 'red'), output('x1', 'blue')]
  const many = Array.from({ length: 143 }, (_, i) => ({ type: 'function', function: { name: `tool${i}` } }))
  const map = () => toVeniceRequest({ ...input, messages, tools: [...tools, ...many] })
  assert.equal(map().repeated, null)
  messages.push(calls(2), output('x2', [{ type: 'output_text', text: 'blue' }]), output('y2', 'green'))
  const mapping = map()
  assert.ok(!reminder(mapping).includes('Original user request'))
  assert.equal(mapping.repeated.size, 1)
  assert.ok(repeatsOnly([calls(1).tool_calls[0]], mapping.repeated))
  assert.ok(!repeatsOnly(calls(1).tool_calls, mapping.repeated))
})

test('skip changed, empty, failed, unpaired results and boundaries', () => {
  for (const between of [[user], [batch(call('e', { path: 'x' }, 'edit')), output('e', 'ok')], [output('z', 'extra')]]) {
    assert.equal(toVeniceRequest({ ...input, messages: [user, ...first, ...between, ...second] }).repeated, null)
  }
  for (const last of [output('b', ''), output('b', 'changed'), output('a', lines.join('\n')), { ...second[1], is_error: true }]) {
    assert.equal(toVeniceRequest({ ...input, messages: [user, ...first, second[0], last] }).repeated, null)
  }
  assert.equal(toVeniceRequest({ ...input, tool_choice: 'required' }).repeated, null)
})

test('agent tool continuations with reasoning active get the native reminder; only Uncensored tracks repeats', () => {
  for (const [body, opts, native, repeat] of [
    [input, {}, true, true], [input, { reasoning: 'adaptive' }, true, true],
    [input, { reasoning: 'disabled' }, false, true], [input, { route: 'classic' }, false, false],
    [{ ...input, messages: [user] }, {}, false, false], [{ ...input, model: 'deepseek-v4-1-flash-1214' }, {}, true, false],
  ]) {
    const mapping = toVeniceRequest(body, opts)
    assert.equal(reminder(mapping).includes('Never invoke native functions'), native)
    assert.equal(!!mapping.repeated, repeat)
    assert.equal(mapping.request.reasoningMode, opts.reasoning ?? 'enabled')
  }
})
