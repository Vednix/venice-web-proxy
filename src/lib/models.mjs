/**
 * Models that venice.ai serves over the web. The main catalogue is curated
 * around models included in a subscription. Explicitly supported models
 * that use credits are labelled and require operator opt-in.
 *
 * Catalogue read again 2026-12-20 (Pro session, web model picker): Venice
 * replaced DeepSeek V4.1 Flash 1017 (`deepseek-v4-1-flash`, gone from the
 * catalogue) with `deepseek-v4-1-flash-1214`, shown without a price in both
 * pickers (agentic: Auto, GLM 5.3 Flash, DeepSeek 1214 are the free ones).
 * The 1214 entries keep 1017's measured limits until they are measured again.
 * `nvidia-nemotron-3-nano-30b-a3b` and `gemma4-uncensored` are gone;
 * `nvidia-nemotron-3-5-lightning-30b-a3b` is new and free; Nemotron 3 Ultra is
 * marked "to be discontinued soon". The free image and edit models are
 * unchanged.
 *
 * Catalogue read again 2026-12-25 (signed-in web session): Nemotron 3 Ultra
 * is gone entirely (alias to Lightning 30B below); `krea-2-turbo` now costs
 * credits and is out of `IMAGE_MODELS`; `e2ee-qwen3-8-27b` is back in the
 * catalogue (262144 context, proOnly) but stays an alias to `qwen-3-8-27b`
 * until it is retested (it answered HTTP 500 in November and is disabled in
 * the picker on a free account). The other free text models kept their
 * catalogue context, output, vision and reasoning flags.
 *
 * `z-ai-glm-5-3-flash` and `deepseek-v4-1-flash` (1017) were Pro-only and
 * `usesCredits: false` in `GET /api/app/models` (read live
 * from a Pro session on 2026-11-25; an earlier read had them `true`). Both
 * answer on the web endpoint. The `pricing` block the catalogue shows on every
 * model is the API price, not a web charge.
 *
 * The credit-billed DeepSeek 1214 Unrestricted is separate from both DeepSeek
 * 1214 and the older Unrestricted model. Its id is in the web app's agent
 * model options and the agent route answers as itself (checked 2026-12-26),
 * so it uses that route like DeepSeek 1214; the classic route reads only
 * about 38k tokens of it (`classicWindow`).
 *
 * `reasoning: true` marks models that emit reasoning deltas. `context`/`output`
 * are the web catalogue limits, used to build the OpenCode model config.
 * `vision: true` marks models that read an attached image themselves; OpenCode
 * only sends images to those. Measured 2026-11-25 with a photo of a red apple,
 * checking the model the stream names: on the classic route Venice answers an
 * image sent to a text-only model with Qwen 3.5 35B A3B instead (14 models) or
 * fails (Venice Role Play, HTTP 500), so those are `vision: false`. The
 * earlier "every model reads images and PDFs" result was measured on the agent
 * route, where all of them were DeepSeek V4.1 Flash Uncensored.
 *
 * `route` is the chat route (docs/PROTOCOL.md §2d). The agent route
 * (`/agents/ad-hoc`) runs the models marked `route: 'agent'`; for every other
 * id it silently answers with DeepSeek V4.1 Flash Uncensored (24 of the 27
 * models then listed, measured 2026-11-25 from the stream's `model_id`; the
 * credit-billed 1214 Unrestricted joined the agent picker later and answers
 * as itself), so those use the classic route (`/api/inference/chat`), which
 * serves the model asked for.
 *
 * `window` is the prompt the classic route really reads, measured with markers
 * every ~5k tokens in a 355k-token prompt: past it the route drops the START of
 * the prompt silently (the system prompt survives) or, on some TEE models,
 * answers 413 `userPromptTooLong`. It is far below the catalogue's
 * `maxContextLength` for most models (about 40k tokens), so it is what OpenCode
 * gets as the context limit, and OpenCode compacts before Venice truncates.
 * Models without `window` read their whole catalogue context (checked up to
 * ~355k tokens).
 *
 * On the three agent-route models `window` is the agent route's limit, which
 * is not truncation but **compaction** (measured 2026-11-25 with the same
 * markers plus a record quoted word for word, up to and past the catalogue
 * context): once Venice's own estimate of the prompt (characters / 3.2) passes
 * about 77% of `context`, the stream starts with a `veniceai:compaction` item,
 * and a little further the model sees only that item's ~5k-character summary
 * (the prompt's details are gone; `context_metadata.total_tokens` drops to
 * ~4.3k). No HTTP error comes back even past the catalogue context. The
 * largest prompts read whole without compaction were 1.24M characters on
 * DeepSeek Uncensored, 2.36M on DeepSeek 1017 and 2.57M on GLM 5.3 Flash; the
 * windows are those divided by 4, the proxy's own token count (`countTokens()`,
 * what OpenCode compacts on), rounded down. The trigger counts characters, so
 * the window holds for prose and code alike. `classicWindow` is the same
 * model's limit on the classic route (`VENICE_WEB_CHAT_ROUTE=classic`), which
 * kept only the end of a longer prompt (2026-11-25: the last ~36k tokens on
 * DeepSeek Uncensored, ~550k on DeepSeek 1017, ~580k on GLM 5.3 Flash) and
 * since 2026-12-20 refuses DeepSeek 1017 prompts past ~40k tokens with HTTP 413
 * `userPromptTooLong` (the proxy answers it as `context_length_exceeded`,
 * `promptTooLongError()` in server.mjs). `scripts/measure-context.mjs` measures
 * the limits again against a running proxy.
 *
 * Measured again 2026-12-20 (Pro session, every model, `measure-context.mjs`):
 * DeepSeek 1214 and GLM 5.2 on the classic route read 640k tokens whole and
 * dropped the start at 680k, GLM 5.3 Flash 680k / 720k (no 413 any more), so
 * their classic windows are 600k, 600k and 640k. Qwen 3.8 27B read 145k (150k
 * cut, 147.5k once refused): 140k. Aion 3.0 read 38.8k, Aion 3.0 Mini 34.4k
 * (and once only 9.9k). The ~40k models read 39.4k and lost the start at 40k;
 * the TEE models 20.3k / 12.5k, past that 413. On the agent route 1214 is
 * `deepseek-v4-1-flash` (`agentUpstream`): asked for by its catalogue id the
 * agent answered with Uncensored. It read 640k tokens without compaction; its
 * window stays 1017's until the compaction point is measured.
 *
 * `systemPrompt: false` marks a model that ignores a custom system prompt
 * (`scripts/check-system-prompt.mjs`): the proxy adds no VENICE_WEB_SYSTEM_PROMPT
 * to it and the menu does not offer it. Checked 2026-11-29, 2 runs each: every
 * model followed it at least once, so none carries the flag yet.
 *
 * Ids are the catalogue's own `id`s. Ids the catalogue renamed live on in
 * `MODEL_ALIASES` so existing OpenCode configs keep working until the next sync.
 */
export const MODELS = {
  'deepseek-v4-1-flash-uncensored': { name: 'DeepSeek V4.1 Flash Unrestricted (web)', route: 'agent', context: 524288, window: 300000, classicWindow: 35000, output: 131072, reasoning: true, vision: true },
  // the agent route runs 1214 under the old id (the web app's agent picker,
  // 2026-12-20): sent as `deepseek-v4-1-flash-1214` it answers with Uncensored
  'deepseek-v4-1-flash-1214': { name: 'DeepSeek V4.1 Flash 1214 (web)', route: 'agent', agentUpstream: 'deepseek-v4-1-flash', context: 1000000, window: 580000, classicWindow: 600000, output: 131072, reasoning: true, vision: true },
  'deepseek-v4-1-flash-1214-unrestricted': { name: 'DeepSeek V4.1 Flash 1214 Unrestricted (credits)', route: 'agent', context: 1000000, window: 580000, classicWindow: 38000, output: 131072, reasoning: true, vision: true, usesCredits: true },
  'qwen-3-8-27b': { name: 'Qwen 3.8 27B (web)', context: 262144, window: 140000, output: 65536, reasoning: true, vision: true },
  'qwen3-6-27b': { name: 'Qwen 3.6 27B (web)', context: 256000, window: 40000, output: 65536, reasoning: true, vision: true },
  'qwen3-5-35b-a3b': { name: 'Qwen 3.5 35B A3B (web)', context: 256000, window: 40000, output: 16384, reasoning: true, vision: true },
  'zai-org-glm-5.2': { name: 'GLM 5.2 (web)', context: 1000000, window: 600000, output: 131072, reasoning: true, vision: false },
  'z-ai-glm-5-3-flash': { name: 'GLM 5.3 Flash (web)', route: 'agent', context: 1048576, window: 640000, classicWindow: 640000, output: 131072, reasoning: true, vision: true },
  // the same two models on the classic route (§2d): temperature / top_p /
  // max_tokens work, no hidden Venice prompt, faster first token, but since
  // 2026-12-20 Venice refuses prompts past about 40k tokens there (HTTP 413
  // userPromptTooLong; DeepSeek 1017: 157,812 characters passed, 165,625 did
  // not). They read ~540k / ~570k until then. GLM is set the same until it is
  // measured. `upstream` is the id sent to Venice. DeepSeek Uncensored has no
  // such variant: the classic route reads only ~36k tokens of it.
  'deepseek-v4-1-flash-1214-classic': { name: 'DeepSeek V4.1 Flash 1214 Classic (web)', upstream: 'deepseek-v4-1-flash-1214', route: 'classic', context: 1000000, window: 600000, output: 131072, reasoning: true, vision: true },
  'z-ai-glm-5-3-flash-classic': { name: 'GLM 5.3 Flash Classic (web)', upstream: 'z-ai-glm-5-3-flash', route: 'classic', context: 1048576, window: 640000, output: 131072, reasoning: true, vision: true },
  'zai-org-glm-4.7-app': { name: 'GLM 4.7 (web)', context: 198000, window: 40000, output: 16384, reasoning: false, vision: false },
  'olafangensan-glm-4.7-flash-heretic': { name: 'GLM 4.7 Flash Heretic (web)', context: 200000, window: 40000, output: 24000, reasoning: true, vision: false },
  'qwen3-coder-480b-a35b-instruct-turbo': { name: 'Qwen 3 Coder 480B Turbo (web)', context: 256000, window: 40000, output: 65536, reasoning: false, vision: false },
  'qwen3-vl-235b-a22b': { name: 'Qwen3 VL 235B (web)', context: 128000, window: 40000, output: 16384, reasoning: false, vision: true },
  'nvidia-nemotron-3-5-lightning-30b-a3b': { name: 'NVIDIA Nemotron 3.5 Lightning 30B (web)', context: 262144, window: 40000, output: 32768, reasoning: true, vision: false },
  'venice-uncensored-1-2': { name: 'Venice Unrestricted 1.2 (web)', context: 128000, window: 40000, output: 8192, reasoning: false, vision: true },
  'venice-uncensored-role-play': { name: 'Venice Role Play Unrestricted (web)', context: 128000, window: 40000, output: 4096, reasoning: false, vision: true },
  'google-gemma-4-31b-it': { name: 'Gemma 4 31B Instruct (web)', context: 256000, window: 40000, output: 16384, reasoning: true, vision: true },
  'google-gemma-4-26b-a4b-it': { name: 'Gemma 4 26B A4B Instruct (web)', context: 256000, window: 40000, output: 8192, reasoning: true, vision: true },
  'aion-labs-aion-3-0': { name: 'Aion 3.0 (web)', context: 128000, window: 38000, output: 32768, reasoning: true, vision: false },
  'aion-labs-aion-3-0-mini': { name: 'Aion 3.0 Mini (web)', context: 128000, window: 32000, output: 32768, reasoning: true, vision: false },
  'deepseek-ai-DeepSeek-V3.2': { name: 'DeepSeek V3.2 (web)', context: 160000, window: 40000, output: 32768, reasoning: true, vision: false },
  'e2ee-qwen3-6-35b-a3b': { name: 'Qwen 3.6 35B A3B FP8 TEE (web)', context: 32000, window: 20000, output: 4096, reasoning: true, vision: false },
  'e2ee-gemma-4-26b-a4b-uncensored-p': { name: 'Gemma 4 26B A4B Unrestricted TEE (web)', context: 64000, window: 40000, output: 4096, reasoning: false, vision: false },
  'e2ee-qwen-2-5-7b-p': { name: 'Qwen 2.5 7B TEE (web)', context: 32000, window: 20000, output: 4096, reasoning: false, vision: false },
  'e2ee-qwen3-vl-30b-a3b-p': { name: 'Qwen3 VL 30B A3B TEE (web)', context: 128000, window: 12000, output: 4096, reasoning: false, vision: true },
}

/**
 * The chat route for model `id`: `agent` (`/agents/ad-hoc`) or `classic`
 * (`/api/inference/chat`). `override` is `VENICE_WEB_CHAT_ROUTE` (`auto` keeps
 * the model's own). docs/PROTOCOL.md §2d.
 */
export function routeFor(id, override = 'auto') {
  // a route variant exists to pick its route; the override does not move it
  if (MODELS[id]?.upstream) return MODELS[id].route
  if (override === 'agent' || override === 'classic') return override
  return MODELS[id]?.route === 'agent' ? 'agent' : 'classic'
}

/** Whether model `id` follows a custom system prompt (see `systemPrompt` above). */
export const followsSystemPrompt = (id) => MODELS[id]?.systemPrompt !== false

/**
 * The model id Venice gets for `id` on `route`: `agentUpstream` on the agent
 * route when the model has one (the agent picker can name a model differently
 * from the catalogue), else a route variant's `upstream`, else `id`.
 */
export const upstreamId = (id, route) => (route === 'agent' && MODELS[id]?.agentUpstream) || (MODELS[id]?.upstream ?? id)

/**
 * Models the web catalogue (`GET /api/app/models`) flags `proOnly: true`, read
 * 2026-12-20. A free account has the others: on the agent route only
 * `deepseek-v4-1-flash-uncensored`, and `z-image-turbo` for pictures; both edit
 * models are free. The opt-in credit model also requires Pro in this proxy.
 * Keyed by the id Venice gets (`upstreamId()`).
 */
export const PRO_ONLY_MODELS = new Set([
  'deepseek-v4-1-flash-1214',
  'deepseek-v4-1-flash-1214-unrestricted',
  'z-ai-glm-5-3-flash',
  'qwen-3-8-27b',
  'qwen3-6-27b',
  'qwen3-5-35b-a3b',
  'zai-org-glm-5.2',
  'zai-org-glm-4.7-app',
  'qwen3-vl-235b-a22b',
  'venice-uncensored-role-play',
  'google-gemma-4-31b-it',
  'google-gemma-4-26b-a4b-it',
  'aion-labs-aion-3-0',
  'aion-labs-aion-3-0-mini',
  'deepseek-ai-DeepSeek-V3.2',
  'e2ee-qwen3-6-35b-a3b',
  'e2ee-gemma-4-26b-a4b-uncensored-p',
  'e2ee-qwen-2-5-7b-p',
  'e2ee-qwen3-vl-30b-a3b-p',
  'chroma',
  'wai-illu',
  'stable-diffusion-3.5-rev2',
  'lustify-sdxl',
  'lustify-v8',
])

/** Whether model `id` (text, image or edit; route variants too) needs a Pro account. */
export const proOnly = (id) => PRO_ONLY_MODELS.has(upstreamId(id))

/** Default model, used by the installer and `sync --default`. */
export const DEFAULT_MODEL = 'deepseek-v4-1-flash-uncensored'

/**
 * Old ids -> current ids. Accepted on requests and migrated by the sync, never
 * advertised. `deepseek-v4-1-flash-free` was renamed by Venice (it is still in
 * the new id's `aliasIds`, checked 2026-11-25).
 */
export const MODEL_ALIASES = {
  'deepseek-v4-1-flash-free': 'deepseek-v4-1-flash-uncensored',
  // gone from the catalogue on 2026-12-20; their successors (DeepSeek 1214,
  // Nemotron 3.5 Lightning 30B) or the closest free model (the TEE Gemma 4
  // Uncensored) answer instead
  'deepseek-v4-1-flash': 'deepseek-v4-1-flash-1214',
  'deepseek-v4-1-flash-classic': 'deepseek-v4-1-flash-1214-classic',
  'nvidia-nemotron-3-nano-30b-a3b': 'nvidia-nemotron-3-5-lightning-30b-a3b',
  // Nemotron 3 Ultra was gone from the catalogue by 2026-12-25
  'nvidia-nemotron-3-ultra-550b-a55b': 'nvidia-nemotron-3-5-lightning-30b-a3b',
  'gemma4-uncensored': 'e2ee-gemma-4-26b-a4b-uncensored-p',
  // answered HTTP 500 on the classic route every time (2026-11-25, 6 tries) and
  // was DeepSeek on the agent route; the same model without TEE works. It is
  // back in the catalogue (2026-12-25) but untested since: keep the alias
  // until a Pro session can retest it.
  'e2ee-qwen3-8-27b': 'qwen-3-8-27b',
}

/** The current id for `id` (itself when it is not an old alias). */
export const resolveModelId = (id) => MODEL_ALIASES[id] ?? id

/** Cheap model for titles/summaries. */
export const DEFAULT_SMALL_MODEL = 'qwen3-5-35b-a3b'

export const modelIds = Object.keys(MODELS)

/**
 * The prompt the model really reads on `route` (`agent` or `classic`, default
 * its own route): `classicWindow` on the classic route when the model has one,
 * else `window`; undefined when the model reads its whole catalogue context.
 */
export function windowFor(model, route = model.route === 'agent' ? 'agent' : 'classic') {
  return (route === 'classic' ? model.classicWindow : undefined) ?? model.window
}

/**
 * The OpenCode config entry for a text model. Every model here reads documents
 * (measured 2026-11-25: a PDF with a code word, all 27 answered it; .txt and .md
 * too on the ones tried), so `pdf` input is advertised unless a model says
 * `documents: false`. Without it OpenCode does not send an attached PDF.
 *
 * `route` is the route the proxy will use for this model (`routeFor()` with
 * `VENICE_WEB_CHAT_ROUTE`): an agent-route model forced onto the classic route
 * gets its `classicWindow`.
 */
export function openCodeModel(model, route) {
  const input = ['text', ...(model.vision ? ['image'] : []), ...(model.documents === false ? [] : ['pdf'])]
  const window = windowFor(model, route)
  const context = window ?? model.context
  // OpenCode compacts at `context - output`; with a small window the full
  // output limit would leave almost no room for the conversation
  const output = window ? Math.min(model.output, Math.floor(window / 5)) : model.output
  return {
    name: model.name,
    tool_call: true,
    reasoning: model.reasoning,
    ...(input.length > 1 ? { attachment: true, modalities: { input, output: ['text'] } } : {}),
    limit: { context, output },
  }
}

/**
 * How the `models` of an OpenCode provider entry differ from what the sync
 * would write now, with `routeOf(id)` the route the proxy uses for `id`.
 * Pure. An OpenCode config written by an older version keeps old ids, misses
 * new models and advertises old limits until the sync runs again; the proxy
 * and the doctor use this to say so. `visible` is the ids the user chose to
 * list (VENICE_WEB_MODELS, `model-filter.mjs`); null means all.
 * @returns {{missing: string[], removed: string[], changed: string[], hidden: string[]}}
 */
export function configDrift(configured = {}, routeOf = (id) => routeFor(id), visible = null) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const shown = (id) => !visible || visible.includes(id)
  const missing = []
  const changed = []
  for (const [id, model] of Object.entries(MODELS)) {
    const entry = configured[id]
    if (!shown(id)) continue
    if (!entry) missing.push(id)
    else {
      const want = openCodeModel(model, routeOf(id))
      if (entry.name !== want.name || !same(entry.limit, want.limit) || !same(entry.modalities ?? null, want.modalities ?? null)) changed.push(id)
    }
  }
  const removed = Object.keys(configured).filter((id) => !MODELS[id])
  const hidden = Object.keys(configured).filter((id) => MODELS[id] && !shown(id))
  return { missing, removed, changed, hidden }
}

/** One line for a drift, or null when the config is current. */
export function describeDrift({ missing, removed, changed, hidden = [] }) {
  const parts = []
  if (hidden.length) parts.push(`${hidden.length} model(s) you hid still listed`)
  if (missing.length) parts.push(`${missing.length} new model(s) missing`)
  if (removed.length) parts.push(`${removed.length} old id(s) still listed (${removed.slice(0, 3).join(', ')}${removed.length > 3 ? ', …' : ''})`)
  if (changed.length) parts.push(`${changed.length} model(s) with outdated limits, input types or display names`)
  return parts.length ? parts.join('; ') : null
}

/**
 * Signs in one chat request that the client's OpenCode config predates this
 * version: an old model id, or a prompt longer than the model really reads
 * (OpenCode compacts at the advertised limit, so an old config lets the prompt
 * grow past it). Works when OpenCode runs on another machine, where the proxy
 * cannot read its config. Pure; returns a reason or null.
 */
export function staleConfigHint(requested, promptTokens, route) {
  if (MODEL_ALIASES[requested]) return `OpenCode asked for the old id ${requested} (now ${MODEL_ALIASES[requested]})`
  const model = MODELS[requested]
  const window = model && windowFor(model, route)
  if (window && promptTokens > window) return `a ~${promptTokens}-token prompt for ${requested}, which reads about ${window} (Venice refuses it, drops or summarises the rest)`
  return null
}

/**
 * Image models that are free (`GET /api/app/models`, section `image`,
 * `usesCredits: false`, or shown without a price in the web model picker).
 *
 * They run on the Studio route (`POST /api/inference/image`, docs/PROTOCOL.md
 * §5c), which takes the model id and every setting directly. `agent: true` marks
 * the ones Venice's agent also runs (`/agents/venice?paidImagesMode=block`,
 * §5b); the agent refuses the others and swaps in another model silently
 * (checked 2026-11-16), so on `VENICE_WEB_IMAGE_ROUTE=agent` only those are
 * offered.
 *
 * Settings mirror the catalogue and were measured one model at a time
 * (2026-11-25, same seed with one setting changed, pixel difference against
 * the base picture): `promptLimit` (longer prompts are refused upstream with
 * "String must contain at most N character(s)"), `steps` default/max
 * (`fixed`: the catalogue's `supportsSteps: false`, and the picture does not
 * change with steps, negative prompt or CFG; Venice ignores them silently),
 * `cfg` scale range (absent: the model takes none), `negativePrompt`,
 * `divisor` (width and height are multiples of it), and for models that only
 * take fixed sizes, `sizes[resolution][aspect]`.
 */
/**
 * `nsfw`: the catalogue serves the model uncensored (`apiUncensored`, and for
 * generation also `trainedOnAdultContent`; read 2026-11-26). On the Studio
 * route adult pictures still come back blurred unless the request sets
 * `safe_mode: false`. z-image-turbo, Venice SD35 and FireRed are not
 * uncensored models.
 */
export const IMAGE_MODELS = {
  'z-image-turbo': { name: 'Z-Image Turbo', nsfw: false, agent: true, promptLimit: 7500, steps: { default: 8, max: 8, fixed: true }, negativePrompt: false, divisor: 8 },
  chroma: { name: 'Chroma', nsfw: true, agent: true, promptLimit: 7500, steps: { default: 10, max: 10, fixed: true }, negativePrompt: false, divisor: 8 },
  'wai-illu': { name: 'Anime (WAI)', nsfw: true, agent: true, promptLimit: 1500, steps: { default: 25, max: 30 }, cfg: { default: 5, min: 0, max: 10 }, negativePrompt: true, divisor: 16 },
  'stable-diffusion-3.5-rev2': { name: 'Venice SD35', nsfw: false, agent: false, promptLimit: 1500, steps: { default: 25, max: 30 }, cfg: { default: 3.5, min: 0, max: 20 }, negativePrompt: true, divisor: 16 },
  'lustify-sdxl': { name: 'Lustify SDXL', nsfw: true, agent: false, promptLimit: 1500, steps: { default: 20, max: 50 }, cfg: { default: 5, min: 0, max: 10 }, negativePrompt: true, divisor: 8 },
  'lustify-v8': { name: 'Lustify v8', nsfw: true, agent: false, promptLimit: 1500, steps: { default: 30, max: 50 }, cfg: { default: 3.5, min: 1.5, max: 10 }, negativePrompt: true, divisor: 8 },
}

export const DEFAULT_IMAGE_MODEL = 'z-image-turbo'

/** Free image *editing* models (the catalogue's `inpaint` section). */
export const EDIT_MODELS = {
  'firered-image-edit': { name: 'FireRed', nsfw: false, promptLimit: 1500 },
  'qwen-edit-uncensored': { name: 'Qwen Edit Unrestricted', nsfw: true, promptLimit: 1500 },
}

export const DEFAULT_EDIT_MODEL = 'firered-image-edit'
