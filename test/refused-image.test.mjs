/**
 * A request Venice refuses because of its newest image (in-stream
 * `activity 'agent-node' failed: Upstream error (422)`): sent again without
 * that image, with a note for the model, instead of failing the turn.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { REFUSED_IMAGE_NOTE, newestImage, toVeniceRequest } from '../src/lib/emulate.mjs'
import { VeniceStreamError, collectWithoutRefusedImages, isImageRefusal } from '../src/lib/server.mjs'
import { DEFAULT_MODEL } from '../src/lib/models.mjs'

const PNG_A = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
const PNG_B = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const image = (b64) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } })
const text = (value) => ({ type: 'text', text: value })
const tool = (name) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object' } } })
const call = (id, name, args = '{}') => ({ id, type: 'function', function: { name, arguments: args } })
const REFUSAL = "activity 'agent-node' failed: Upstream error (422)"

// a Codex-style loop: two view_image results, each a tool result plus a user message with the picture
const body = () => ({
  model: DEFAULT_MODEL,
  tools: [tool('exec'), tool('view_image')],
  messages: [
    { role: 'user', content: 'Compare a.png and b.png.' },
    { role: 'assistant', content: '', tool_calls: [call('v1', 'view_image', '{"path":"a.png"}')] },
    { role: 'tool', tool_call_id: 'v1', content: 'ok' },
    { role: 'user', content: [image(PNG_A)] },
    { role: 'assistant', content: '', tool_calls: [call('v2', 'view_image', '{"path":"b.png"}')] },
    { role: 'tool', tool_call_id: 'v2', content: 'ok' },
    { role: 'user', content: [image(PNG_B)] },
  ],
})

const sse = (events) => {
  const data = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(data))
      controller.close()
    },
  })
}
const failed = (message = REFUSAL) => sse([{ type: 'response.failed', response: { error: { message } } }])
const answered = (text) =>
  sse([
    { type: 'response.output_item.added', output_index: 0, item: { type: 'message' } },
    { type: 'response.output_text.delta', output_index: 0, delta: text },
    { type: 'response.completed' },
  ])
const chunk = (delta) => ({ choices: [{ delta }] })

async function drain(generator) {
  const parts = []
  for (;;) {
    const { value, done } = await generator.next()
    if (done) return { state: value, parts }
    parts.push(value)
  }
}

function setup(request) {
  const mapping = toVeniceRequest(request)
  mapping.rebuild = (refused) => {
    const next = toVeniceRequest(request, { refused })
    Object.assign(mapping, { request: next.request, images: next.images, files: next.files, media: next.media })
  }
  return mapping
}

test('isImageRefusal: an in-stream 4xx from Venice, not a server error', () => {
  assert.equal(isImageRefusal(new VeniceStreamError(REFUSAL)), true)
  // a cut PNG and a PNG with a false 30000 x 30000 header (live, 2026-11-29)
  assert.equal(isImageRefusal(new VeniceStreamError("activity 'agent-node' failed: Upstream error (400): An image or video URL did not return that kind of media.")), true)
  assert.equal(isImageRefusal(new VeniceStreamError("activity 'agent-node' failed: Upstream error (400): HTML error page: HTTP Status 400 – Bad Request")), true)
  assert.equal(isImageRefusal(new VeniceStreamError('Upstream error (500)')), false)
  assert.equal(isImageRefusal(new VeniceStreamError('Upstream error (503): overloaded')), false)
  assert.equal(isImageRefusal(new VeniceStreamError('took 4220 ms')), false)
  assert.equal(isImageRefusal(new Error(REFUSAL)), false)
})

test('newestImage is the last picture the loop added; toVeniceRequest leaves a refused one out with a note', () => {
  const request = body()
  const all = toVeniceRequest(request)
  assert.equal(all.images.length, 2)
  const newest = newestImage(request.messages)
  assert.equal(newest, all.images[1].mediaId)
  const without = toVeniceRequest(request, { refused: new Set([newest]) })
  assert.deepEqual(without.images.map((item) => item.mediaId), [all.images[0].mediaId])
  const sent = JSON.stringify(without.request.messages)
  assert.ok(sent.includes(REFUSED_IMAGE_NOTE))
  assert.equal(sent.split('input_image').length - 1, 1)
  // the picture's message is still a tool result, so the turn stays a tool turn
  assert.ok(sent.includes('tool_result'))
  assert.equal(newestImage(request.messages, { refused: new Set([newest]) }), all.images[0].mediaId)
})

test('a refused request is sent again without the newest image and the answer comes through', async () => {
  const request = body()
  const mapping = setup(request)
  const sent = []
  const send = async (upstreamRequest) => {
    sent.push(JSON.stringify(upstreamRequest.messages))
    return { ok: true, body: answered('{"content":"b.png could not be read","status":"done","tool_calls":[]}') }
  }
  const { state } = await drain(collectWithoutRefusedImages(request, mapping, failed(), chunk, undefined, send))
  assert.equal(sent.length, 1)
  assert.ok(sent[0].includes(REFUSED_IMAGE_NOTE))
  assert.equal(mapping.images.length, 1)
  assert.equal(mapping.refused.size, 1)
  assert.match(state.text, /could not be read/)
})

test('it gives up after two images, and other failures go straight to the client', async () => {
  const request = body()
  const mapping = setup(request)
  let sends = 0
  const send = async () => {
    sends++
    return { ok: true, body: failed() }
  }
  await assert.rejects(drain(collectWithoutRefusedImages(request, mapping, failed(), chunk, undefined, send)), /422/)
  assert.equal(sends, 2)
  assert.equal(mapping.images.length, 0)

  const other = setup(body())
  let retries = 0
  const retry = async () => {
    retries++
    return { ok: true, body: answered('x') }
  }
  await assert.rejects(drain(collectWithoutRefusedImages(body(), other, failed('Upstream error (500)'), chunk, undefined, retry)), /500/)
  assert.equal(retries, 0)
  assert.equal(other.images.length, 2)
})

test('a request without images is not retried', async () => {
  const request = { model: DEFAULT_MODEL, messages: [{ role: 'user', content: [text('hi')] }] }
  const mapping = setup(request)
  let sends = 0
  const send = async () => {
    sends++
    return { ok: true, body: answered('x') }
  }
  await assert.rejects(drain(collectWithoutRefusedImages(request, mapping, failed(), chunk, undefined, send)), /422/)
  assert.equal(sends, 0)
})
