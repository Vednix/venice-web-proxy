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

test('the long classic-route windows stay under what Venice read whole on 2026-12-20', () => {
  // read whole / first truncated, in the proxy's tokens: DeepSeek 1214 640k / 680k,
  // GLM 5.3 Flash 680k / 720k, GLM 5.2 640k / 680k (scripts/measure-context.mjs)
  for (const [id, read] of [['deepseek-v4-1-flash-1214-classic', 640000], ['z-ai-glm-5-3-flash-classic', 680000], ['zai-org-glm-5.2', 640000]]) {
    assert.ok(windowFor(MODELS[id]) <= read, id)
  }
  for (const [id, read] of [['deepseek-v4-1-flash-1214', 640000], ['z-ai-glm-5-3-flash', 680000]]) assert.ok(windowFor(MODELS[id], 'classic') <= read, id)
})
