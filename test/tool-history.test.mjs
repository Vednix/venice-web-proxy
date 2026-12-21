import test from 'node:test'
import assert from 'node:assert/strict'
import { textOf, toVeniceRequest, withRetryReminder } from '../src/lib/emulate.mjs'

const tools = ['read', 'lookup'].map((name) => ({ type: 'function', function: { name, parameters: { type: 'object' } } }))
const calls = tools.map((tool, i) => ({ id: `id${i}`, ...tool, function: { name: tool.function.name, arguments: '{}' } }))

test('preserve public text parts and omit private and unknown parts', () => {
  const types = ['text', 'input_text', 'reasoning', 'output_text', 'unknown']
  assert.equal(textOf(types.map((type) => ({ type, text: type }))), 'text\ninput_text\noutput_text')
})

test('parallel results stay paired by ID across long histories and retries', () => {
  const { request } = toVeniceRequest({
    model: 'deepseek-v4-1-flash-uncensored', tools,
    messages: [
      { role: 'user', content: 'x'.repeat(680000) },
      { role: 'assistant', content: null, tool_calls: calls },
      { role: 'tool', tool_call_id: 'id1', content: [{ type: 'output_text', text: 'blue' }] },
      { role: 'tool', tool_call_id: 'id0', content: [{ type: 'input_text', text: 'failed' }] },
      { role: 'tool', tool_call_id: 'orphan', content: '' },
    ],
  })
  for (const r of [request, withRetryReminder(request)]) {
    assert.deepEqual(r.tools, [])
    assert.deepEqual(r.clientTools, [])
    const results = r.messages.map((m) => textOf(m.content)).filter((s) => s.startsWith('{"tool_result"'))
    assert.deepEqual(results.map((s) => JSON.parse(s).tool_result), [
      { tool_call_id: 'id1', name: 'lookup', content: 'blue' },
      { tool_call_id: 'id0', name: 'read', content: 'failed' },
      { tool_call_id: 'orphan', content: '' },
    ])
  }
})
