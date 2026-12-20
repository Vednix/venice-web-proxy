import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promptTooLongError } from '../src/lib/server.mjs'
import { MODELS, openCodeModel, windowFor } from '../src/lib/models.mjs'

test("Venice's userPromptTooLong becomes the error OpenAI clients compact on", () => {
  const venice = '{"error":"userPromptTooLong","venice_request_id":"01a29574-67e6-709e-930e-3ef7685b7916"}'
  const answer = promptTooLongError(413, venice, 38000, 41000)
  assert.equal(answer.status, 400)
  assert.equal(answer.body.error.code, 'context_length_exceeded')
  assert.equal(answer.body.error.type, 'invalid_request_error')
  assert.match(answer.body.error.message, /maximum context length is 38000 tokens/)
  assert.match(answer.body.error.message, /about 41000 tokens/)
  // any other upstream error stays as it was
  assert.equal(promptTooLongError(413, 'Request Entity Too Large', 38000), null)
  assert.equal(promptTooLongError(400, '{"error":"Invalid request body"}', 38000), null)
})

test('the classic route variants of DeepSeek 1017 and GLM 5.3 Flash stay under the ~40k refusal', () => {
  for (const id of ['deepseek-v4-1-flash-1214-classic', 'z-ai-glm-5-3-flash-classic']) {
    assert.ok(windowFor(MODELS[id]) < 40000, id)
    const { limit } = openCodeModel(MODELS[id])
    assert.ok(limit.context - limit.output < 40000, id)
  }
  for (const id of ['deepseek-v4-1-flash-1214', 'z-ai-glm-5-3-flash']) assert.ok(windowFor(MODELS[id], 'classic') < 40000, id)
})
