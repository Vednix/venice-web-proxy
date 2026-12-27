/**
 * HTTP layer: an OpenAI-compatible `/v1/chat/completions` (streaming and not)
 * plus `/v1/models` and `/health`.
 *
 * Reply handling: reasoning deltas stream straight through, and so does content
 * when tools are not emulated. With emulated tools the message is read to the end
 * first, because the whole text has to be parsed before we know whether it is an
 * answer or a tool call; those deltas are buffered and replayed in order. An SSE
 * keepalive comment bridges the silent stretches.
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { apiBase, apiKey as configApiKey, chatRoute, debug, dumpFile, editDailyLimit, host, imageDailyLimit, imageRoute, judgeEnabled, judgeModel, judgeTimeoutMs, logContent, loopReasoning, port, providerID, reasoningOverride, usageReset } from './config.mjs'
import {
  applyFallback,
  buildJudgeRequest,
  countTokens,
  EMPTY_MARKER,
  mappedPromptTokens,
  promptTokens,
  inspectCalls,
  isEmptyAnswer,
  isToolOutputMessage,
  judgeDecision,
  newestImage,
  parseJudgeVerdict,
  parseToolReply,
  preferAnswer,
  requestIndex,
  serverLoopMessage,
  shouldRetry,
  AttachmentError,
  MAX_IMAGES,
  imageFromBytes,
  imageFromDataUrl,
  sseReader,
  toVeniceRequest,
  withRetryReminder,
} from './emulate.mjs'
import { DEFAULT_MODEL, EDIT_MODELS, IMAGE_MODELS, MODELS, followsSystemPrompt, proOnly, resolveModelId, routeFor, staleConfigHint, upstreamId, windowFor } from './models.mjs'
import { RECHECK_CALL, newReadsOnly, repeatsOnly, reviewVerdict } from './repeated-results.mjs'
import {
  CLASSIC_PATH,
  answerStarted,
  classicReader,
  decodeTextDocument,
  documentExtractionRequest,
  isTextDocument,
  parsedDocument,
  samplingOptions,
  toClassicRequest,
} from './classic.mjs'
import { debugRaw, excerpt, log, preview, warn } from './log.mjs'
import { deepStripNulls, repairJsonControlChars } from './sanitize.mjs'
import { planVisibleImageModels, planVisibleTextModels } from './model-filter.mjs'
import { AGENT_IMAGE_PATH, INFERENCE_PATH, SignInError, UpstreamUnavailableError, accountPlan, accountProblem, loadSession, probeAccount, resetSessionCache, upstreamChat, upstreamFailure } from './venice.mjs'
import {
  ImageRequestError,
  agentRequest,
  checkPromptLimit,
  editInstruction,
  generationInstruction,
  imageCollector,
  imagesResponse,
  parseCount,
  parseResponseFormat,
  parseSize,
  pickEditModel,
  pickImageModel,
  seedsFor,
} from './imagegen.mjs'
import { imageModelCatalog } from './image-catalog.mjs'
import { describePlan } from './plan.mjs'
import { configuredSystemPrompt, withDefaultSystemPrompt } from './system-prompt.mjs'
import { isBlankImage } from './blank-image.mjs'
import { parseLimit, parseResetTime, recordLimited, recordUsage, recordVeniceHeaders, usageHeaders, usageReport } from './usage.mjs'
import { STUDIO_IMAGE_PATH, parseStudioOptions, imageSize, studioImageMeta, studioImageRequest, studioSeeds } from './studio.mjs'

const json = (res, status, payload) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}
const openaiError = (res, status, message, type = 'venice_web_error', code = undefined) =>
  json(res, status, { error: { message, type, ...(code ? { code } : {}) } })

/** OpenAI error type for a status, so clients classify the failure right. */
const errorType = (status) =>
  status === 401 ? 'authentication_error' : status === 429 ? 'rate_limit_error' : status >= 500 ? 'server_error' : 'invalid_request_error'

/**
 * Answers an upstream failure with the status and code that say what happened
 * (`upstreamFailure()`), and logs the cause: before, every Cloudflare challenge
 * and Clerk hiccup became a bare 401 that clients show as a wrong API key, and
 * the log said nothing.
 */
function upstreamError(res, error, stage) {
  const { status, code } = upstreamFailure(error)
  warn(`   x ${stage}: ${status} ${code}: ${error.message}`)
  return openaiError(res, status, error.message, errorType(status), code)
}

/** Pause before the one retry of a request that failed for a passing reason. */
const TRANSIENT_RETRY_MS = 1500

// Share one transient retry across the initial send, image recovery and tool
// retries. Only a failed send is replayed; never replay a partially read stream.
function chatSender({ send = sendChat, retryMs = TRANSIENT_RETRY_MS } = {}) {
  let retried = false
  return async (request, mapping, signal, stage) => {
    try {
      return await send(request, mapping, signal, stage)
    } catch (error) {
      if (retried || !(error instanceof UpstreamUnavailableError) || signal.aborted) throw error
      retried = true
      warn(`   ~ ${error.code}: ${error.message}; trying once more`)
      await pause(retryMs, undefined, { signal })
      return send(request, mapping, signal, `${stage}-transient-retry`)
    }
  }
}

/**
 * Venice's refusal of a prompt that is too long (HTTP 413
 * `{"error":"userPromptTooLong"}`, seen on the classic route from 2026-12-20),
 * as the error OpenAI clients know: HTTP 400, code `context_length_exceeded`
 * and "maximum context length is N tokens" in the message, which OpenCode and
 * Codex read as "compact the conversation". `window` is what the model reads
 * (`windowFor()`); null for any other upstream error.
 */
export function promptTooLongError(status, text, window, tokens) {
  if (!/userPromptTooLong/.test(String(text ?? ''))) return null
  const size = tokens ? ` (this one is about ${tokens} tokens)` : ''
  return {
    status: 400,
    body: {
      error: {
        message: `This model's maximum context length is ${window} tokens. Venice refused the prompt as too long${size} (HTTP ${status} userPromptTooLong): compact or shorten the conversation.`,
        type: 'invalid_request_error',
        param: 'messages',
        code: 'context_length_exceeded',
      },
    },
  }
}

/** Largest request body the image routes accept. */
const MAX_IMAGE_BODY = 64 * 1024 * 1024

/** The whole request body, or a 413-shaped error past `limit` bytes. */
async function readRaw(req, limit = Infinity) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) {
      const error = new ImageRequestError(`request body is larger than ${Math.round(limit / 1024 / 1024)} MB`)
      error.status = 413
      throw error
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function parseJsonText(raw) {
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch (error) {
    // JSON forbids raw control characters inside strings; some clients send a
    // literal 0x00 byte anyway, which makes JSON.parse throw.
    const repaired = repairJsonControlChars(raw)
    if (repaired === raw) throw error
    return JSON.parse(repaired)
  }
}

async function readJson(req) {
  return parseJsonText((await readRaw(req)).toString('utf8'))
}

/**
 * Model catalog in OpenAI shape: the models VENICE_WEB_MODELS lists (all by
 * default). OpenAI's own list has no capabilities, so the extra fields follow
 * what other OpenAI-compatible servers add (OpenRouter's `architecture` and
 * `supported_parameters`, a plain `capabilities` object); clients that do not
 * know them ignore them. `context_length` is what the model really reads on
 * its route, not the catalogue's figure (docs/MODELS.md).
 */
export function modelList(env = process.env, plan = null) {
  const visible = new Set(planVisibleTextModels(env, chatRoute, plan))
  return {
    object: 'list',
    data: Object.entries(MODELS)
      .filter(([id]) => visible.has(id))
      .map(([id, model]) => {
        const route = routeFor(id, chatRoute)
        const input = ['text', ...(model.vision ? ['image'] : []), ...(model.documents === false ? [] : ['file'])]
        return {
          id,
          object: 'model',
          created: 0,
          owned_by: providerID,
          name: model.name,
          context_length: windowFor(model, route) ?? model.context,
          max_output_tokens: model.output,
          pro_only: proOnly(id),
          capabilities: { tools: true, reasoning: !!model.reasoning, vision: !!model.vision, documents: model.documents !== false },
          architecture: { input_modalities: input, output_modalities: ['text'] },
          // the agent route ignores temperature, top_p and max_tokens (docs/PROTOCOL.md §2d)
          supported_parameters: ['tools', 'tool_choice', ...(model.reasoning ? ['reasoning_effort'] : []), ...(route === 'classic' ? ['temperature', 'top_p', 'max_tokens'] : [])],
        }
      }),
  }
}

/**
 * Reads an upstream stream to completion, yielding deltas that are safe to
 * forward while it runs: reasoning always, content only when tools are not
 * emulated (in emulated mode the whole text has to be parsed first).
 *
 * The returned generator resolves to the collected state. With `stopServerLoop`
 * it stops early when Venice's own agent loop runs past `SERVER_LOOP_STEPS` and
 * sets `serverLoop` (see the comment in `apply`).
 * @returns {AsyncGenerator<object, {text: string, answer: string, reasoning: string, terminal: boolean, chunks: object[], steps: Set<string>, nativeTools: Set<string>, serverLoop: boolean, compacted: ?{originalTokens: ?number, summaryChars: number}}>}
 */
export async function* collectStream(upstreamBody, mapping, chunk, { stopServerLoop = false } = {}) {
  const reader = upstreamBody.getReader()
  // the classic route streams one JSON object per line; classicReader() turns
  // those into the agent route's event names
  const stream = mapping.route === 'classic' ? classicReader() : sseReader()
  const state = {
    text: '',
    answer: '',
    reasoning: '',
    terminal: false,
    chunks: [],
    steps: new Set(),
    nativeTools: new Set(),
    serverLoop: false,
    events: {},
    servedModel: null,
    compacted: null,
  }
  const itemTypes = new Map()

  const apply = (event) => {
    if (event.type === 'error' || event.type === 'response.failed') {
      throw new VeniceStreamError(event.message ?? event.response?.error?.message ?? 'Venice generation failed')
    }
    // the model that really answered: `servingModelId` on the classic route,
    // the finished message item's `model_id` on the agent route (§2d)
    if (event.type === 'veniceai:serving_model' && event.model) state.servedModel = event.model
    if (event.type === 'response.output_item.done' && event.item?.type === 'message' && event.item.model_id) {
      state.servedModel = event.item.model_id
    }
    if (event.type === 'response.output_item.added' && event.item?.type) {
      itemTypes.set(event.output_index, event.item.type)
    }
    // The agent route compacts a prompt that is too long for it: once Venice's
    // own estimate (characters / 3.2) passes about 77% of the model's context it
    // runs a `veniceai:compaction` item first, and past a little more the model
    // sees only that item's ~5k-character summary instead of the prompt (§2d).
    // Nothing else in the stream says so, so it is reported here.
    if (event.type === 'response.output_item.done' && event.item?.type === 'veniceai:compaction') {
      state.compacted = { originalTokens: event.item.original_token_count ?? null, summaryChars: String(event.item.summary ?? '').length }
    }
    // Venice runs its own agent loop inside one response. When the model calls a
    // tool natively instead of through the envelope, Venice tries to run it
    // itself, answers "Tool not found" and lets the model go again - up to ten
    // steps - and none of that reaches the client. After a few rounds the model
    // is convinced its tools are broken and gives up without a result (the
    // "done, but no answer until I ask again" sessions, 2026-11-05). Each step is
    // one `veniceai:tool_call_generation` item; the names it tried are in
    // `detected_tools`.
    if (debug) {
      state.events[event.type] = (state.events[event.type] ?? 0) + 1
      if (event.type === 'response.output_item.done' && /server_function_call/.test(event.item?.type ?? '')) {
        debugRaw(`${mapping.request.modelId} server item ${event.item.type}`, JSON.stringify(event.item).slice(0, 2000))
      }
    }
    const stepProgress = event.type === 'veniceai:tool_call_generation.in_progress'
    if (stepProgress) {
      for (const tool of event.detected_tools ?? []) if (tool?.name) state.nativeTools.add(tool.name)
      if (event.item_id) state.steps.add(event.item_id)
    }
    if (event.item?.type === 'veniceai:tool_call_generation' && event.item.id) state.steps.add(event.item.id)
    // checked once the step names its native call (in_progress) or ends, so the
    // retry reminder can name the call
    const stepSeen = stepProgress || (event.type === 'response.output_item.done' && event.item?.type === 'veniceai:tool_call_generation')
    if (stepSeen && stopServerLoop && mapping.emulatedTools && state.steps.size > SERVER_LOOP_STEPS) {
      state.serverLoop = true
      state.terminal = true
      return STOP
    }
    if (event.type === 'response.output_text.delta') {
      const delta = event.delta ?? ''
      if (itemTypes.get(event.output_index) === 'reasoning') {
        state.reasoning += delta
        return chunk({ reasoning_content: delta })
      }
      if (mapping.emulatedTools) state.text += delta
      else {
        state.answer += delta
        return chunk({ content: delta })
      }
    }
    if (/^response\.(reasoning_text|reasoning_summary_text)\.delta$/.test(event.type)) {
      state.reasoning += event.delta ?? ''
      return chunk({ reasoning_content: event.delta ?? '' })
    }
    if (event.type === 'response.completed') state.terminal = true
    if (event.type === 'response.incomplete') throw new Error('Venice generation was incomplete')
    return null
  }

  try {
    for (;;) {
      const { value, done } = await reader.read()
      let stop = false
      for (const event of stream.feed(value, done)) {
        const live = apply(event)
        if (live === STOP) {
          stop = true
          break
        }
        if (live) yield live
      }
      if (done || stop) break
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return state
}

/** A failure Venice reported inside the stream (`error` / `response.failed` events). */
export class VeniceStreamError extends Error {
  constructor(message) {
    super(message)
    this.name = 'VeniceStreamError'
  }
}

/**
 * Whether a stream failure is Venice refusing the request as sent: its agent
 * answers `activity 'agent-node' failed: Upstream error (4xx)` for a request
 * whose newest image it will not or cannot read, every time the same request
 * comes again, while the same conversation without that image goes through.
 * Seen 2026-11-29: `(422)` with no reason (12 failures in a row on two
 * requests that had just added a `view_image` picture, one of them carrying
 * only that picture; requests with ten other pictures went through before and
 * after), and `(400): An image or video URL did not return that kind of
 * media.` / `(400): HTML error page: HTTP Status 400 - Bad Request` for a cut
 * PNG and a PNG whose header claims 30000 x 30000 (2 of 2 each). Server errors
 * (5xx) are not refusals.
 */
export function isImageRefusal(error) {
  return error instanceof VeniceStreamError && /Upstream error \((?:400|413|415|422)\)|(^|\D)422(\D|$)/.test(error.message)
}

/** Images left out, one per attempt, before a refusal reaches the client. */
const REFUSED_IMAGE_RETRIES = 2

/**
 * `collectStream()` for the first attempt of a turn, sent again without the
 * newest image when Venice refuses the request (`isImageRefusal()`) before any
 * answer has gone out. The model reads `REFUSED_IMAGE_NOTE` in place of the
 * image, so a session goes on instead of failing on every retry the client
 * makes with the same request. The image is never changed, only left out.
 */
export async function* collectWithoutRefusedImages(body, mapping, upstreamBody, chunk, signal, send = sendChat) {
  let current = upstreamBody
  for (let left = 0; ; left++) {
    let answered = false
    const stream = collectStream(current, mapping, chunk, { stopServerLoop: mapping.emulatedTools })
    try {
      for (;;) {
        const { value, done } = await stream.next()
        if (done) return value
        const delta = value?.choices?.[0]?.delta
        if (delta?.content || delta?.tool_calls) answered = true
        yield value
      }
    } catch (error) {
      const newest = !answered && left < REFUSED_IMAGE_RETRIES && mapping.rebuild && isImageRefusal(error)
        ? newestImage(body.messages, { refused: mapping.refused })
        : null
      if (!newest) throw error
      mapping.refused = new Set([...(mapping.refused ?? []), newest])
      mapping.rebuild(mapping.refused)
      warn(`   ~ Venice refused the request (${error.message}); sending it again without the newest image (${mapping.refused.size} left out, ${mapping.images.length} image(s) sent)`)
      const response = await send(mapping.request, mapping, signal, 'chat-image-retry')
      if (!response.ok) throw error
      current = response.body
    }
  }
}

/** Returned by `apply()` to end the stream early. */
const STOP = Symbol('stop')

/**
 * Venice agent steps allowed in one response before the proxy stops it. A
 * normal reply has none; each step is one native call that Venice answers
 * with "Tool not found". The model rarely recovers from one (2026-11-26,
 * reasoning on: 0 of 3 responses with 2-3 steps ended in a usable call, 1 of 3
 * with one step, and a one-step reply "the shell tool is unavailable" survived
 * two judge retries), while the retry without reasoning came back clean in 17
 * of 20, so the first step stops it (it was 3, with every 10-step response
 * giving up, 2026-11-05).
 */
const SERVER_LOOP_STEPS = 0

/**
 * Sends one chat request on the mapping's route. The request is always built in
 * the agent route's shape (retries append to it); the classic route gets it
 * converted, with images as data URLs and documents as their text.
 */
function sendChat(request, mapping, signal, stage) {
  if (mapping.route === 'classic') {
    const classic = toClassicRequest(request, { images: mapping.images, documents: mapping.documents, sampling: mapping.sampling })
    return upstreamChat(classic, CLASSIC_PATH, signal, [], stage)
  }
  return upstreamChat(request, INFERENCE_PATH, signal, mapping.media, stage)
}

/**
 * The text of each document, for the classic route (which takes no file bytes).
 * Text types are decoded here; the others go once to the agent route, which
 * parses them server side (`veniceai:document_parsing`, §2c), and the stream is
 * dropped as soon as the parsing is done, before any answer is generated.
 * @returns {Promise<Map<string, {filename: string, text: string}>>}
 */
async function readDocuments(files, signal) {
  const documents = new Map()
  const binary = []
  for (const file of files) {
    if (isTextDocument(file.mimeType)) documents.set(file.mediaId, { filename: file.filename, text: decodeTextDocument(file.data) })
    else binary.push(file)
  }
  if (!binary.length) return documents
  const response = await upstreamChat(documentExtractionRequest(binary, DEFAULT_MODEL), INFERENCE_PATH, signal, binary, 'document-extraction')
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`could not read the attached document(s): HTTP ${response.status} ${text.slice(0, 200)}`)
  }
  const reader = response.body.getReader()
  const stream = sseReader()
  try {
    outer: for (;;) {
      const { value, done } = await reader.read()
      for (const event of stream.feed(value, done)) {
        const parsed = parsedDocument(event)
        if (parsed) {
          const file = binary.find((item) => item.mediaId === parsed.mediaId)
          documents.set(parsed.mediaId, { filename: file?.filename ?? parsed.filename, text: parsed.text })
        }
        if (answerStarted(event) || binary.every((item) => documents.has(item.mediaId))) break outer
      }
      if (done) break
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  const missing = binary.filter((item) => !documents.get(item.mediaId)?.text)
  if (missing.length) warn(`   ~ no text extracted from ${logContent ? missing.map((item) => item.filename).join(', ') : `${missing.length} attached file(s)`}`)
  return documents
}

/**
 * Asks the judge whether a reply without tool calls may end the turn. Any
 * failure (network, timeout, an unreadable verdict) returns `null`, which keeps
 * the reply: the judge can only add a retry, never block an answer.
 */
async function askJudge(body, message, signal, original) {
  const selected = resolveModelId(judgeModel || body.model)
  const model = selected
  const timeout = AbortSignal.timeout(judgeTimeoutMs)
  const route = routeFor(model, chatRoute)
  try {
    const review = buildJudgeRequest(body, message, model, original)
    if (!review) return null
    const request = { ...review, modelId: upstreamId(model, route) }
    const response = await sendChat(request, { route, images: [], media: [] }, signal ? AbortSignal.any([signal, timeout]) : timeout, 'chat-judge')
    if (!response.ok) {
      await response.body?.cancel()
      warn(`  ~ judge: HTTP ${response.status}, keeping the reply`)
      return null
    }
    const collected = collectStream(response.body, { emulatedTools: true, route }, () => null)
    let step
    do step = await collected.next()
    while (!step.done)
    if (original) return reviewVerdict(step.value)
    const verdict = parseJudgeVerdict(step.value.text)
    if (!verdict) warn(`  ~ judge: unreadable verdict ${excerpt(step.value.text, 80)}, keeping the reply`)
    return verdict
  } catch (error) {
    warn('  ~ judge failed, keeping the reply:', error.message)
    return null
  }
}

/**
 * Yields OpenAI chunks for one request.
 *
 * Reliability: an empty reply, prose instead of the envelope, an envelope that
 * cannot be read, a tool call the agent cannot execute, `status: continue`
 * without a tool call, and a turn the judge says ended too early all get another
 * upstream attempt (free on the web plan). `preferAnswer()` decides whether the
 * retry replaces the first answer, so a retry can never blank out a good reply.
 */
async function* openaiChunks(body, mapping, upstreamBody, signal, send, { loopPolicy = loopReasoning, judge = askJudge } = {}) {
  const id = `chatcmpl-${randomUUID().replaceAll('-', '')}`
  const created = Math.floor(Date.now() / 1000)
  const chunk = (delta, finish = null, extra = {}) => ({
    id,
    object: 'chat.completion.chunk',
    created,
    model: body.model,
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...extra,
  })

  yield chunk({ role: 'assistant', content: '' })

  // With emulated tools the reply is only accepted once the attempt ends, so
  // reasoning from a discarded attempt must not reach the client: the retry
  // replays it and the turn looks like it keeps restarting. Buffer it and
  // flush the accepted attempt's reasoning once, before the answer.
  const bufferReasoning = mapping.emulatedTools
  const bufferingChunk = (delta) => (bufferReasoning && delta?.reasoning_content ? null : chunk(delta))
  let reasoningFlushed = false

  let state = yield* collectWithoutRefusedImages(body, mapping, upstreamBody, bufferingChunk, signal, send)
  let acceptedRequest = mapping.request
  let message = null
  // what the turn cost upstream, reported in `usage.venice_web`: attempts sent
  // and how many of them Venice's own tool loop cut off
  const trace = { attempts: 0, tool_loops: 0, first_attempt_loop: false }

  if (mapping.emulatedTools) {
    const available = [...mapping.toolNames]
    if (mapping.repeated) trace.repeated_result = true
    let attempt = 0
    const read = (text, collected) => {
      // every attempt, not only the one that is kept: discarded retries are where
      // the odd replies hide
      debugRaw(
        `${body.model} attempt ${++attempt} • ${collected.steps.size} venice step(s)` +
          `${collected.nativeTools.size ? ` • native calls ${[...collected.nativeTools].join(',')}` : ''}` +
          `${collected.serverLoop ? ' • stopped' : ''} • ${JSON.stringify(collected.events)}`,
        text,
      )
      trace.attempts = attempt
      if (collected.compacted) trace.compaction_detected = true
      if (collected.serverLoop) trace.tool_loops++
      if (collected.serverLoop && attempt === 1) trace.first_attempt_loop = true
      if (collected.serverLoop) {
        log(`  ~ venice tool loop stopped after ${collected.steps.size} steps (native calls: ${[...collected.nativeTools].join(', ') || '?'})`)
        return serverLoopMessage(collected.nativeTools)
      }
      const parsed = parseToolReply(text)
      for (const rename of inspectCalls(parsed, mapping.toolSchemas)) log(`  ~ tool name ${rename}`)
      return parsed
    }
    message = read(state.text, state)
    const lastIndex = (body.messages ?? []).findLastIndex((item) => item?.role !== 'system' && item?.role !== 'developer')
    // a user message that only carries a tool's images (Codex's view_image) ends a tool turn, not a user turn
    const last = isToolOutputMessage(body.messages, lastIndex) ? { role: 'tool' } : body.messages?.[lastIndex]
    let judged = 0
    let formatRetries = 0
    let noReasoning = false

    // Up to two extra attempts while the reply is unhelpful. Every trigger is
    // structural (see shouldRetry); a reply that ends the turn right after a tool
    // result is checked by the judge instead. The two budgets are separate: when
    // they were shared, two format retries used everything up and the answer the
    // last retry produced reached the user without the judge ever seeing it
    // (a made-up "the tools all returned Tool not found", 2026-11-05).
    // a retry that Venice's tool loop cut off leaves its own decision here, so
    // the next attempt answers the loop instead of ending the turn
    let pending = null
    let reasoningShown = false
    for (;;) {
      let decision = pending ?? shouldRetry({ message, lastRole: last?.role, available })
      pending = null
      // A valid call may be an intentional poll. Give the model one chance
      // to reconsider within the format budget; never execute or drop it here.
      const recheck = judgeEnabled && judged < 2 && !decision.retry && !trace.repeat_recheck && formatRetries < 2 && repeatsOnly(message.tool_calls, mapping.repeated)
      if (recheck) {
        trace.repeat_recheck = true
        decision = { retry: true, reason: 'repeated lookup', reminder: RECHECK_CALL }
      }
      if (decision.judge) {
        if (!judgeEnabled || judged >= 2) break
        judged++
        const verdict = await judge(body, message, signal)
        if (verdict) log(`  ~ judge: ${verdict.verdict}${verdict.reason && logContent ? ` (${preview(verdict.reason, 100)})` : ''}`)
        decision = judgeDecision(verdict?.verdict)
      }
      if (!decision.retry) break
      if (!decision.reason.startsWith('judge:') && formatRetries++ >= 2) break

      log(`  ~ ${decision.reason}, retrying...`)
      try {
        // the retry resends the same image parts, so their bytes go along again
        if (decision.disableReasoning && (loopPolicy === 'off' || trace.tool_loops >= 2)) noReasoning = true
        const retryRequest = withRetryReminder(mapping.request, decision.reminder)
        if (noReasoning) retryRequest.reasoningMode = 'disabled'
        const retryResponse = await send(retryRequest, mapping, signal, 'chat-tool-retry')
        if (!retryResponse.ok) {
          const { status } = retryResponse
          await retryResponse.body?.cancel().catch(() => {})
          const code = status === 401 ? 'venice_signed_out' : status === 429 ? 'venice_rate_limited' : 'upstream_error'
          throw new UpstreamUnavailableError(`Venice rejected the chat retry (HTTP ${status})`, { status, code })
        }
        // A speculative recheck may be discarded in favour of a valid call.
        // Delay its reasoning until we know which decision will be sent.
        const separate = state.reasoning || reasoningShown
        if (separate && !recheck && !bufferReasoning) yield chunk({ reasoning_content: '\n\n' })
        // Never let the final attempt run Venice's own tool loop unchecked.
        const retryState = yield* collectStream(retryResponse.body, mapping, recheck ? () => null : bufferingChunk, {
          stopServerLoop: true,
        })
        const retryMessage = read(retryState.text, retryState)
        if (recheck) {
          if (!retryState.terminal || !retryMessage.sawEnvelope || retryMessage.brokenEnvelope || retryMessage.problems?.length) break
          if (retryMessage.tool_calls) {
            if (!newReadsOnly(retryMessage.tool_calls, body.messages, requestIndex(body.messages))) break
          } else if (retryMessage.status !== 'done' || !retryMessage.content?.trim()) break
          // Repetition may be intentional. Require an independent verdict
          // for both a different lookup and a final answer.
          judged++
          if ((await judge(body, retryMessage, signal, message))?.verdict !== 'redirect') break
          if (retryState.reasoning) { yield chunk({ reasoning_content: (separate ? '\n\n' : '') + retryState.reasoning }); reasoningFlushed = true }
          trace.repeat_redirected = true
          acceptedRequest = retryRequest
          state = retryState
          message = retryMessage
          break
        }
        if (retryState.reasoning) reasoningShown = true
        if (preferAnswer(retryMessage, message, { replaceAnswer: decision.replaceAnswer })) {
          acceptedRequest = retryRequest
          state = retryState
          message = retryMessage
          log('  ~ retry improved the reply')
        } else {
          log('  ~ retry did not improve the reply, keeping the first')
          // a judge retry cut off by native calls is retried for the loop (a
          // "my shell tool is unavailable" answer stayed otherwise, 2026-11-26)
          if (retryMessage.serverLoop) pending = shouldRetry({ message: retryMessage, lastRole: last?.role, available })
          else if (decision.reason.startsWith('judge:')) break
        }
      } catch (error) {
        if (recheck && !signal?.aborted) {
          warn(`  ~ lookup recheck failed (${upstreamFailure(error).code}), keeping the valid call`)
          break
        }
        // A stopped loop has no usable answer. Hiding this error would turn a
        // failed request into a successful completion containing '(empty reply)'.
        if (isEmptyAnswer(message) || message.status === 'continue' || message.problems?.length || message.brokenEnvelope) {
          if (error instanceof SignInError || error instanceof UpstreamUnavailableError) throw error
          throw new UpstreamUnavailableError('Venice chat retry failed before a usable response arrived', { status: 502, code: 'chat_retry_failed' })
        }
        warn(`  ~ retry failed (${upstreamFailure(error).code}), keeping the earlier answer`)
        break
      }
    }

    if (message.serverLoop) {
      throw new UpstreamUnavailableError('Venice repeatedly attempted a native tool call. No client tool call was returned.', { status: 502, code: 'venice_tool_loop' })
    }
    if (message.problems?.length) {
      throw new UpstreamUnavailableError('The model did not return a valid call to an available client tool.', { status: 502, code: 'invalid_tool_call' })
    }
    if (message.status === 'continue' && !message.tool_calls && !isEmptyAnswer(message)) {
      throw new UpstreamUnavailableError('The model requested another step without a client tool call.', { status: 502, code: 'incomplete_tool_turn' })
    }
    const blank = isEmptyAnswer(message)
    applyFallback(message, state.text)
    if (blank && message.content === EMPTY_MARKER) {
      throw new UpstreamUnavailableError('Venice returned no usable answer after retries.', { status: 502, code: 'empty_reply' })
    }
  }

  if (!state.terminal) throw new Error('the Venice stream ended before response.completed')
  // the agent route may name the model by its catalogue id or its agent id
  const asked = upstreamId(body.model, mapping.route)
  if (state.servedModel && state.servedModel !== asked && state.servedModel !== upstreamId(body.model)) warn(`   ~ asked for ${asked}, Venice answered with ${state.servedModel}`)
  if (state.compacted) {
    warn(`   ~ Venice compacted the prompt of ${body.model} (${state.compacted.originalTokens ?? '?'} estimated tokens, summary of ${state.compacted.summaryChars} characters)`)
  }
  if (bufferReasoning && !reasoningFlushed && state.reasoning) {
    yield chunk({ reasoning_content: state.reasoning })
    reasoningFlushed = true
  }
  for (const buffered of state.chunks) yield buffered

  let finish = 'stop'
  let contentForUsage = state.answer

  if (mapping.emulatedTools) {
    contentForUsage = message.content ?? ''
    if (message.tool_calls) {
      finish = 'tool_calls'
      log(`  <- tools: ${message.tool_calls.map((call) => `${call.function.name}(${logContent ? call.function.arguments.slice(0, 80) : `${call.function.arguments.length} characters`})`).join(' | ')}`)
      yield chunk({
        content: message.content || '',
        tool_calls: message.tool_calls.map((call, index) => ({ index, ...call })),
      })
    } else {
      log(`  <- no tools${message.status ? ` • status ${message.status}` : ''} • text: ${excerpt(message.content ?? '', 110)}`)
      yield chunk({ content: message.content ?? '' })
    }
  }

  const prompt = chatPromptTokens(body, mapping, acceptedRequest)
  const reasoningTokens = countTokens(state.reasoning)
  const completion = countTokens(contentForUsage) + reasoningTokens
  yield chunk({}, finish, {
    usage: {
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: prompt + completion,
      // clients show reasoning statistics from this, as they do for OpenAI and DeepSeek
      completion_tokens_details: { reasoning_tokens: reasoningTokens },
      // the model Venice says answered (null when it did not say)
      venice_web: { served_model: state.servedModel ?? null, ...(mapping.emulatedTools ? trace : {}) },
    },
  })
}

/**
 * Image usage per day (src/lib/usage.mjs). Kept in memory; the proxy entry
 * point names a file with `setUsageFile()` so the count survives a restart.
 * Tests never write the user's file.
 */
let usageFile = null
let usageState = null
const resetMinutes = parseResetTime(usageReset) ?? 0
const usageLimits = { images: parseLimit(imageDailyLimit), edits: parseLimit(editDailyLimit) }

export function setUsageFile(file) {
  usageFile = file || null
  usageState = null
  if (!usageFile) return
  try {
    usageState = JSON.parse(readFileSync(usageFile, 'utf8'))
  } catch {
    /* no count yet, or an unreadable file: start from zero */
  }
}

function trackUsage(change) {
  usageState = change(usageState, Date.now(), resetMinutes)
  if (!usageFile) return
  try {
    mkdirSync(path.dirname(usageFile), { recursive: true })
    const temp = `${usageFile}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(usageState), { mode: 0o600 })
    renameSync(temp, usageFile)
  } catch (error) {
    warn('could not save the image usage:', error.message)
  }
}

export const currentUsageReport = () => usageReport(usageState, { now: Date.now(), resetMinutes, limits: usageLimits })

/**
 * How often the account's plan is re-read when there is no known future
 * moment to wait for: a free account (so paying for Pro shows up within
 * minutes), a Pro account in its payment-failure grace period, and an
 * unknown plan. A paid period with a known end is re-read at that end
 * instead (see `planRefreshDelayMs`), so a healthy Pro account costs one
 * plan read per period, not one every few minutes.
 */
export const PLAN_FREE_REFRESH_MS = 5 * 60 * 1000

/**
 * Milliseconds until this plan should be re-read (`now` is epoch ms; the
 * subscription end is an absolute UTC instant from the claims). A current
 * paid period with a future end and no failed renewal waits until that end;
 * everything else rechecks after `PLAN_FREE_REFRESH_MS`.
 */
export function planRefreshDelayMs(plan, now = Date.now()) {
  const expires = Date.parse(plan?.subscription?.expires_at ?? '')
  if (plan?.pro === true && !plan.subscription?.payment_failed && Number.isFinite(expires)) {
    const delay = expires - now
    if (delay > 0) return delay
  }
  return PLAN_FREE_REFRESH_MS
}

let planCache = null
let planFlight = null

/**
 * The account's Venice plan (`accountPlan()`), reused until its next due
 * check (`planRefreshDelayMs`) unless `force`; concurrent reads share one
 * upstream call. Successful reads include `checked_at`. A failure is cached
 * for the regular five-minute retry interval and treated as an unknown plan.
 */
export async function currentPlan({ force = false } = {}) {
  if (!force && planCache && Date.now() < planCache.nextCheckAt) return planCache.value
  if (planFlight) return planFlight
  planFlight = (async () => {
    try {
      const value = { ...(await accountPlan()), checked_at: new Date().toISOString() }
      if (planCache?.lastKnownPlan && value.plan && value.plan !== planCache.lastKnownPlan) warn(`   ~ the Venice plan changed: ${planCache.lastKnownPlan} -> ${value.plan}`)
      const at = Date.now()
      planCache = { value, lastKnownPlan: value.plan ?? planCache?.lastKnownPlan, nextCheckAt: at + planRefreshDelayMs(value, at) }
      return value
    } catch (error) {
      const value = { error: upstreamFailure(error).code, detail: error.message }
      planCache = { value, lastKnownPlan: planCache?.lastKnownPlan, nextCheckAt: Date.now() + PLAN_FREE_REFRESH_MS }
      return value
    } finally {
      planFlight = null
    }
  })()
  return planFlight
}

/** The plan reader `createServer` uses (an injected stub in tests wins). */
function resolvePlan(option) {
  if (typeof option === 'function') return option
  if (option && typeof option === 'object') return async () => option
  return currentPlan
}

/** `GET /v1/usage`: this proxy's picture counts, plus the account's plan and Venice's own remaining limits. */
async function usageWithPlan(planNow = currentPlan) {
  const report = currentUsageReport()
  const plan = await planNow()
  if (plan.error) return { ...report, account: { error: plan.error, detail: plan.detail } }
  const { limits, ...account } = plan
  return { ...report, account, venice_limits: limits }
}

/**
 * The refusal to answer with when `model` needs Pro on an account the plan
 * read says is free, or null when the request may go ahead. An unknown plan
 * (never read, or the read failed) refuses nothing: Venice has the last word.
 */
function proOnlyGate(model, plan) {
  if (plan?.pro !== false || !proOnly(model)) return null
  const message = `${model} needs a Pro Venice plan (this account is ${describePlan(plan)}). GET /v1/models lists the models this account can use.`
  warn(`   ~ refused ${model}: ${message}`)
  return message
}

/** What is left of `kind` today, as response headers of an image answer. */
function setUsageHeaders(res, kind) {
  for (const [name, value] of Object.entries(usageHeaders(currentUsageReport(), kind))) res.setHeader(name, value)
}

/** The rate-limit headers of a Venice image answer, and a 429 as "limit reached". */
function noteImageResponse(kind, upstream, text = '') {
  trackUsage((state, now, reset) => recordVeniceHeaders(state, kind, upstream.headers, now, reset))
  if (upstream.status === 429) trackUsage((state, now, reset) => recordLimited(state, kind, text, now, reset))
}

/** A failed upstream image request, answered with `status`. */
class UpstreamImageError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/** Runs one agent image request and returns its images. */
/**
 * A picture Venice refused or failed to draw: flagged as a content violation,
 * or all black (it answers those with HTTP 200, sometimes unflagged). The
 * client gets an error instead, so an agent does not take a black picture for
 * a result. VENICE_WEB_IMAGE_KEEP_REFUSED=1 returns them as they came.
 */
const keepRefused = process.env.VENICE_WEB_IMAGE_KEEP_REFUSED === '1'
const isRefusedImage = (image) => image.flags?.is_content_violation === true || isBlankImage(image.data) === true

/** The images worth returning, or `null` after answering the client with the refusal. */
function withoutRefused(res, images) {
  if (keepRefused) return images.map((image, index) => ({ image, index }))
  const kept = images.map((image, index) => ({ image, index })).filter(({ image }) => !isRefusedImage(image))
  const dropped = images.length - kept.length
  if (dropped) warn(`   ~ ${dropped} of ${images.length} image(s) came back black or flagged by Venice${kept.length ? '; returning the others' : ''}`)
  if (kept.length) return kept
  json(res, 400, {
    error: {
      message:
        'Venice did not draw this picture: it came back black or flagged (its content filter refused the prompt, or the generation failed). The request itself is fine; change the prompt or try again.',
      type: 'invalid_request_error',
      code: 'content_policy_violation',
    },
  })
  return null
}

const usageKind = (label) => (label === 'image edit' ? 'edits' : 'images')

async function imageRequest(label, body, files, requestedModel, signal) {
  let upstream
  try {
    upstream = await upstreamChat(body, AGENT_IMAGE_PATH, signal, files, 'agent-image')
  } catch (error) {
    // sign-out and passing failures are answered with their own status and code
    if (error instanceof SignInError || error instanceof UpstreamUnavailableError) throw error
    throw new UpstreamImageError(502, error.message)
  }
  if (upstream.ok) noteImageResponse(usageKind(label), upstream)
  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '')
    noteImageResponse(usageKind(label), upstream, text)
    throw new UpstreamImageError(upstream.status, `${apiBase} responded HTTP ${upstream.status}: ${text.slice(0, 400)}`)
  }
  const collector = imageCollector()
  const reader = upstream.body.getReader()
  const stream = sseReader()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      for (const event of stream.feed(value, done)) collector.feed(event)
      if (done) break
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw new UpstreamImageError(502, `${label} failed: ${error.message}`)
  }
  const { images, text } = collector.result()
  if (!images.length) {
    throw new UpstreamImageError(502, `${label} failed: Venice returned no image${text.trim() ? ` (agent said: ${preview(text, 200)})` : ''}`)
  }
  for (const image of images) {
    if (image.model && image.model !== requestedModel) warn(`   ~ asked for ${requestedModel}, Venice used ${image.model}`)
    if (image.flags.is_blurred || image.flags.is_content_violation) warn(`   ~ Venice flagged an image: ${JSON.stringify(image.flags)}`)
  }
  return images
}

/**
 * Runs one agent call per image, in parallel, and answers the client. Several
 * images in one call come back identical, so `n` is `n` calls.
 */
async function answerImages(res, label, instructions, files, model, format) {
  const abort = new AbortController()
  res.on('close', () => abort.abort())
  let batches
  try {
    batches = await Promise.all(instructions.map((text) => imageRequest(label, agentRequest(text, files), files, model, abort.signal)))
  } catch (error) {
    abort.abort()
    if (error instanceof UpstreamImageError) return openaiError(res, error.status, error.message)
    throw error
  }
  const all = batches.flat()
  log(`   <- ${all.length} image(s) • ${all.map((image) => `${image.width ?? '?'}x${image.height ?? '?'} ${image.data.length} B`).join(', ')}`)
  // Venice made them all, refused ones included
  trackUsage((state, now, reset) => recordUsage(state, usageKind(label), all.length, now, reset))
  setUsageHeaders(res, usageKind(label))
  const kept = withoutRefused(res, all)
  if (!kept) return
  return json(res, 200, imagesResponse(kept.map(({ image }) => image), format))
}

/** A JSON body, with a 400 instead of a 500 when it does not parse. */
function imageJson(raw) {
  try {
    return parseJsonText(raw.toString('utf8'))
  } catch {
    throw new ImageRequestError('the request body is not valid JSON')
  }
}

/** Runs one Studio image request (docs/PROTOCOL.md §5c) and returns its picture. */
async function studioRequest(body, signal, size = body) {
  let upstream
  try {
    upstream = await upstreamChat(body, STUDIO_IMAGE_PATH, signal, [], 'studio-image')
  } catch (error) {
    // sign-out and passing failures are answered with their own status and code
    if (error instanceof SignInError || error instanceof UpstreamUnavailableError) throw error
    throw new UpstreamImageError(502, error.message)
  }
  const meta = studioImageMeta(upstream.headers)
  const data = Buffer.from(await upstream.arrayBuffer().catch(() => new ArrayBuffer(0)))
  noteImageResponse('images', upstream, upstream.ok ? '' : data.toString('utf8'))
  if (!upstream.ok || !String(upstream.headers.get('content-type') ?? '').startsWith('image/') || !data.length) {
    const text = data.toString('utf8')
    throw new UpstreamImageError(upstream.ok ? 502 : upstream.status, `${apiBase} responded HTTP ${upstream.status}: ${text.slice(0, 400) || 'no image'}`)
  }
  if (meta.model && meta.model !== body.modelId) warn(`   ~ asked for ${body.modelId}, Venice used ${meta.model}`)
  if (meta.flags.is_blurred || meta.flags.is_content_violation) warn(`   ~ Venice flagged an image: ${JSON.stringify(meta.flags)}`)
  const real = imageSize(data) ?? size
  return { data, mimeType: meta.mimeType, width: real.width, height: real.height, model: meta.model, prompt: null, flags: meta.flags }
}

/** Generation on the Studio route: one request per picture, in parallel. */
async function answerStudioImages(res, prompt, model, n, body, format) {
  const options = parseStudioOptions(body, model, IMAGE_MODELS[model])
  const seeds = studioSeeds(n, options.seed)
  log(`-> image ${model} • n=${n} • ${options.width}x${options.height}${options.negativePrompt ? ' • negative' : ''} • seed ${seeds[0]} • prompt ${excerpt(prompt, 80)}`)
  const abort = new AbortController()
  res.on('close', () => abort.abort())
  let images
  try {
    images = await Promise.all(seeds.map((seed) => studioRequest(studioImageRequest({ prompt, model, options, seed }), abort.signal, options)))
  } catch (error) {
    abort.abort()
    if (error instanceof UpstreamImageError) return openaiError(res, error.status, error.message)
    throw error
  }
  log(`   <- ${images.length} image(s) • ${images.map((image) => `${image.width}x${image.height} ${image.data.length} B`).join(', ')}`)
  trackUsage((state, now, reset) => recordUsage(state, 'images', images.length, now, reset))
  setUsageHeaders(res, 'images')
  const kept = withoutRefused(res, images)
  if (!kept) return
  const answer = imagesResponse(kept.map(({ image }) => image), format)
  answer.data.forEach((item, at) => {
    item.seed = seeds[kept[at].index]
  })
  return json(res, 200, answer)
}

/** `POST /v1/images/generations` (OpenAI shape) on the free image models. */
async function handleImageGenerations(req, res, planNow = currentPlan) {
  const body = imageJson(await readRaw(req, MAX_IMAGE_BODY))
  if (typeof body.prompt !== 'string' || !body.prompt.trim()) throw new ImageRequestError('prompt is required')
  const model = pickImageModel(body.model, { route: imageRoute })
  const gate = proOnlyGate(model, await planNow())
  if (gate) return openaiError(res, 403, gate, 'permission_error', 'pro_only_model')
  const n = parseCount(body.n)
  const format = parseResponseFormat(body.response_format)
  if (imageRoute === 'studio') return answerStudioImages(res, body.prompt, model, n, body, format)
  checkPromptLimit(body.prompt, IMAGE_MODELS[model], model)
  const size = parseSize(body.size)
  log(`-> image ${model} • n=${n}${size ? ` • ${size.width}x${size.height}` : ''} • prompt ${excerpt(body.prompt, 80)}`)
  const instructions = seedsFor(n).map((seed) => generationInstruction({ prompt: body.prompt, model, size, seed }))
  return answerImages(res, 'image generation', instructions, [], model, format)
}

/** The reference images of an edit request, from multipart files or JSON data URLs. */
async function editImages(values) {
  const images = []
  for (const value of values) {
    let image = null
    if (value && typeof value === 'object' && typeof value.arrayBuffer === 'function') {
      image = imageFromBytes(value.type, Buffer.from(await value.arrayBuffer()))
      if (!image) throw new ImageRequestError(`image must be PNG, JPEG, WebP or GIF, got ${value.type || 'an untyped file'}`)
    } else {
      const url = typeof value === 'string' ? value : (value?.image_url?.url ?? value?.image_url ?? value?.url)
      image = imageFromDataUrl(url)
      if (!image) {
        throw new ImageRequestError(
          typeof url === 'string' && /^https?:/i.test(url)
            ? 'image URLs are not fetched; send the image as a file or a base64 data URL'
            : 'image must be a file or a base64 data URL of a PNG, JPEG, WebP or GIF',
        )
      }
    }
    if (!images.some((known) => known.mediaId === image.mediaId)) images.push(image)
  }
  if (!images.length) throw new ImageRequestError('image is required')
  if (images.length > MAX_IMAGES) throw new ImageRequestError(`at most ${MAX_IMAGES} images per edit`)
  return images
}

/** `POST /v1/images/edits` (OpenAI shape, multipart or JSON) on the free edit models. */
async function handleImageEdits(req, res, planNow = currentPlan) {
  const raw = await readRaw(req, MAX_IMAGE_BODY)
  const type = String(req.headers['content-type'] ?? '')
  let fields
  let values
  if (type.toLowerCase().startsWith('multipart/form-data')) {
    let form
    try {
      form = await new Response(raw, { headers: { 'content-type': type } }).formData()
    } catch {
      throw new ImageRequestError('the multipart body could not be read')
    }
    fields = Object.fromEntries([...form.entries()].filter(([, value]) => typeof value === 'string'))
    values = [...form.getAll('image'), ...form.getAll('image[]')]
    if (form.has('mask')) throw new ImageRequestError('mask is not supported; describe the change in the prompt')
  } else {
    fields = imageJson(raw)
    values = [fields.image, fields.images].flat().filter((value) => value != null)
    if (fields.mask != null) throw new ImageRequestError('mask is not supported; describe the change in the prompt')
  }
  if (typeof fields.prompt !== 'string' || !fields.prompt.trim()) throw new ImageRequestError('prompt is required')
  const model = pickEditModel(fields.model)
  const gate = proOnlyGate(model, await planNow())
  if (gate) return openaiError(res, 403, gate, 'permission_error', 'pro_only_model')
  checkPromptLimit(fields.prompt, EDIT_MODELS[model], model)
  const n = parseCount(fields.n)
  const format = parseResponseFormat(fields.response_format)
  const images = await editImages(values)
  log(`-> edit ${model} • n=${n} • ${images.length} reference(s) • prompt ${excerpt(fields.prompt, 80)}`)
  const instructions = seedsFor(n).map((seed) => editInstruction({ prompt: fields.prompt, model, seed }))
  return answerImages(res, 'image edit', instructions, images, model, format)
}

/** mediaId -> extracted text of the documents the classic route already read, for the token estimate. */
function documentTexts(documents) {
  const texts = new Map()
  for (const [mediaId, document] of documents ?? []) if (typeof document?.text === 'string') texts.set(mediaId, document.text)
  return texts
}

function chatPromptTokens(body, mapping, request = mapping.request) {
  const texts = documentTexts(mapping.documents)
  return mapping.emulatedTools ? mappedPromptTokens(mapping, request, texts) : promptTokens(body.messages, { texts })
}

/** Warned once per reason, so a stale OpenCode config does not flood the log. */
const staleWarned = new Set()

/** Logged once per message, so a missing prompt file does not flood the log. */
const promptWarned = new Set()

async function handleChat(req, res, chat, planNow = currentPlan) {
  let body = await readJson(req)
  const requested = body.model
  body.model = resolveModelId(body.model)
  // VENICE_WEB_SYSTEM_PROMPT(_<MODEL>): only for requests without a system prompt of their own
  // a model that ignores system prompts gets none (MODELS[id].systemPrompt === false)
  const configured = followsSystemPrompt(body.model)
    ? configuredSystemPrompt([requested, body.model], process.env, (file) => readFileSync(file, 'utf8'))
    : { prompt: '' }
  if (configured.error && !promptWarned.has(configured.error)) {
    promptWarned.add(configured.error)
    warn(configured.error)
  }
  body = withDefaultSystemPrompt(body, configured.prompt)
  const route = routeFor(body.model, chatRoute)
  const mapping = toVeniceRequest(body, { reasoning: reasoningOverride, route })
  mapping.route = route
  mapping.request.modelId = upstreamId(body.model, mapping.route)
  // the same request without the images Venice refused (collectWithoutRefusedImages)
  mapping.rebuild = (refused) => {
    const next = toVeniceRequest(body, { reasoning: reasoningOverride, refused, route })
    next.request.modelId = upstreamId(body.model, mapping.route)
    deepStripNulls(next.request)
    Object.assign(mapping, { request: next.request, images: next.images, files: next.files, media: next.media })
  }
  const stale = staleConfigHint(requested, chatPromptTokens(body, mapping), mapping.route)
  const staleKey = stale && (MODELS[requested] ? `window:${requested}` : `alias:${requested}`)
  if (stale && !staleWarned.has(staleKey)) {
    staleWarned.add(staleKey)
    warn(`   ~ ${stale}. If OpenCode's config is from an older version, rerun venice-web-sync (node src/sync.mjs) where OpenCode runs and restart OpenCode.`)
  }
  // honoured on the classic route only; the agent route ignores them
  mapping.sampling = samplingOptions(body, MODELS[body.model])
  mapping.documents = new Map()

  // Venice rejects null bytes ("String must not contain null bytes", HTTP 400)
  // and a nested leak in the system prompt breaks the whole session, so scrub
  // the outgoing payload. Tool results are the usual source (grep/cat/tail over
  // a binary file).
  const scrubbed = deepStripNulls(mapping.request)
  const scrubbedBody = deepStripNulls(body)
  const nulls = scrubbed + scrubbedBody
  if (nulls) log(`   ~ scrubbed ${nulls} NUL byte(s) before sending upstream`)

  if (dumpFile) {
    try {
      const strip = ({ mediaId, mimeType, data, filename }) => ({ mediaId, mimeType, filename, bytes: data.length })
      const images = mapping.images.map(strip)
      const files = mapping.files.map(strip)
      writeFileSync(dumpFile, JSON.stringify({ body, mapping: { ...mapping, images, files, media: undefined } }, null, 1))
    } catch {
      /* ignore */
    }
  }

  const names = [...mapping.toolNames]
  log(
    `-> ${body.model} (${mapping.route}) • ${body.messages?.length ?? 0} msgs • ${names.length} tools${names.length ? ` [${names.join(',')}]` : ''}${mapping.images.length ? ` • ${mapping.images.length} image(s)` : ''}${mapping.files.length ? ` • ${mapping.files.length} file(s)${logContent ? ` [${mapping.files.map((file) => file.filename).join(',')}]` : ''}` : ''} • stream=${body.stream !== false}`,
  )

  const plan = await planNow()
  const gate = proOnlyGate(body.model, plan)
  if (gate) return openaiError(res, 403, gate, 'permission_error', 'pro_only_model')

  const abort = new AbortController()
  req.on('aborted', () => abort.abort())

  const send = chatSender(chat)
  let upstream
  try {
    if (mapping.route === 'classic' && mapping.files.length) mapping.documents = await readDocuments(mapping.files, abort.signal)
    upstream = await send(mapping.request, mapping, abort.signal, 'chat-initial')
  } catch (error) {
    return upstreamError(res, error, 'chat request failed')
  }

  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '')
    const model = MODELS[body.model]
    const tokens = chatPromptTokens(body, mapping)
    const tooLong = promptTooLongError(upstream.status, text, (model && windowFor(model, mapping.route)) ?? model?.context, tokens)
    if (tooLong) {
      warn(`   ~ Venice refused a ~${tokens}-token prompt for ${body.model} (${mapping.route}) as too long (userPromptTooLong); answered context_length_exceeded so the app compacts`)
      return json(res, tooLong.status, tooLong.body)
    }
    const code = upstream.status === 401 ? 'venice_signed_out' : upstream.status === 429 ? 'venice_rate_limited' : 'upstream_error'
    warn(`   x chat request failed: ${upstream.status} ${code}: Venice answered HTTP ${upstream.status}`)
    return openaiError(res, upstream.status, `${apiBase} responded HTTP ${upstream.status}: ${text.slice(0, 400)}`, errorType(upstream.status), code)
  }

  const chunks = openaiChunks(body, mapping, upstream.body, abort.signal, send, chat)

  if (body.stream === false) {
    const message = { role: 'assistant', content: '' }
    let finish = 'stop'
    let usage = null
    for await (const part of chunks) {
      if (part.usage) usage = part.usage
      const choice = part.choices?.[0]
      if (!choice) continue
      if (choice.delta.content) message.content += choice.delta.content
      if (choice.delta.reasoning_content) message.reasoning = (message.reasoning ?? '') + choice.delta.reasoning_content
      if (choice.delta.tool_calls) message.tool_calls = choice.delta.tool_calls.map(({ index, ...call }) => call)
      if (choice.finish_reason) finish = choice.finish_reason
    }
    if (message.tool_calls && !message.content) message.content = null
    if (!message.content && !message.tool_calls) message.content = ''
    // `reasoning` (OpenRouter's name) and `reasoning_content` (DeepSeek's, which
    // streamed answers use too): clients read one or the other
    if (message.reasoning) message.reasoning_content = message.reasoning
    return json(res, 200, {
      id: `chatcmpl-${randomUUID().replaceAll('-', '')}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: body.model,
      choices: [{ index: 0, message, finish_reason: finish }],
      usage,
    })
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })

  // Emulated tool calls can stay silent for minutes while the reply is parsed
  // and retried; a comment line keeps the client from dropping the connection.
  const keepalive = setInterval(() => {
    if (!res.writableEnded) res.write(': keepalive\n\n')
  }, 15_000)
  const stopKeepalive = () => {
    clearInterval(keepalive)
    req.off('aborted', stopKeepalive)
  }
  req.on('aborted', stopKeepalive)

  try {
    for await (const part of chunks) res.write(`data: ${JSON.stringify(part)}\n\n`)
    res.write('data: [DONE]\n\n')
  } catch (error) {
    const { status, code } = upstreamFailure(error)
    warn(`stream error: ${status} ${code}: ${error.message}`)
    res.write(`data: ${JSON.stringify({ error: { message: error.message, type: errorType(status), code, status } })}\n\n`)
  } finally {
    stopKeepalive()
  }
  res.end()
}

/** The key a request carries: `Authorization: Bearer <key>` (OpenAI clients) or `x-api-key`. */
export function requestKey(headers) {
  const bearer = /^Bearer\s+(.+)$/i.exec(headers?.authorization ?? '')?.[1]
  return (bearer ?? headers?.['x-api-key'] ?? '').trim()
}

/** Constant-time check of a request's key against `expected`; any request passes when no key is set. */
export function keyMatches(headers, expected) {
  if (!expected) return true
  const digest = (value) => createHash('sha256').update(String(value)).digest()
  return timingSafeEqual(digest(requestKey(headers)), digest(expected))
}

/**
 * @param {{ apiKey?: string | null, chat?: {send?: Function, retryMs?: number, loopPolicy?: string, judge?: Function}, plan?: Function | object }} [options] the key clients must send
 *   (default: `VENICE_WEB_API_KEY` / `VENICE_WEB_API_KEY_FILE`); null = open.
 *   `plan` overrides how the account plan is read (a reader or a plan object; tests).
 */
export function createServer({ apiKey = configApiKey, chat, plan: planOption } = {}) {
  const planNow = resolvePlan(planOption)
  return async function handler(req, res) {
    const url = new URL(req.url, `http://${req.headers.host}`)
    try {
      const allowed = keyMatches(req.headers, apiKey)
      if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
        const session = await loadSession().catch(() => null)
        // without the key, say only whether it is up: the account is the user's email
        if (!allowed) return json(res, 200, { ok: !!session, auth: 'api key required' })
        const body = {
          ok: !!session,
          account: session?.email ?? null,
          provider: providerID,
          models: Object.keys(MODELS).length,
        }
        // ?check=venice: ask Clerk whether the login still works (doctor uses it)
        if (url.searchParams.get('check') === 'venice') {
          try {
            const account = await probeAccount()
            body.venice = { state: 'ok', account: account.email ?? null, plan: await planNow({ force: true }) }
          } catch (error) {
            body.venice = accountProblem(error)
          }
        }
        return json(res, 200, body)
      }

      if (!allowed) {
        return openaiError(res, 401, 'missing or wrong API key: send Authorization: Bearer <VENICE_WEB_API_KEY>', 'invalid_api_key')
      }

      if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
        return json(res, 200, modelList(process.env, await planNow()))
      }

      if (req.method === 'GET' && (url.pathname === '/v1/images/models' || url.pathname === '/images/models')) {
        return json(res, 200, imageModelCatalog(imageRoute, planVisibleImageModels(process.env, await planNow())))
      }

      if (req.method === 'GET' && (url.pathname === '/v1/usage' || url.pathname === '/usage')) {
        return json(res, 200, await usageWithPlan(planNow))
      }

      if (req.method === 'POST' && url.pathname.endsWith('/images/generations')) {
        return await handleImageGenerations(req, res, planNow)
      }

      if (req.method === 'POST' && url.pathname.endsWith('/images/edits')) {
        return await handleImageEdits(req, res, planNow)
      }

      if (req.method === 'POST' && url.pathname.endsWith('/chat/completions')) {
        return await handleChat(req, res, chat, planNow)
      }

      if (req.method === 'POST' && url.pathname === '/reload') {
        resetSessionCache()
        const session = await loadSession({ force: true })
        return json(res, 200, { ok: true, account: session.email ?? null })
      }

      openaiError(res, 404, `unknown endpoint: ${req.method} ${url.pathname}`, 'not_found')
    } catch (error) {
      if (error instanceof SignInError || error instanceof UpstreamUnavailableError) return upstreamError(res, error, `${req.method} ${url.pathname} failed`)
      if (error instanceof ImageRequestError || error instanceof AttachmentError) return openaiError(res, error.status ?? 400, error.message, 'invalid_request_error')
      warn('request error:', error.stack ?? error.message)
      if (!res.headersSent) openaiError(res, 500, error.message)
      else res.end()
    }
  }
}

export { host, port }
