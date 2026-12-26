/**
 * Which models the proxy lists: `VENICE_WEB_MODELS` (text) and
 * `VENICE_WEB_IMAGE_MODELS` (image generation and editing), usually set in
 * the settings file by `choose-models.mjs`.
 *
 *   all  (or unset)   every model (the default)
 *   long              text only: the models that really read a long prompt
 *   none              no model
 *   id,id,...         these models; `long` may be one of the items
 *
 * Only the lists change (`/v1/models`, `/v1/images/models`, the OpenCode
 * provider): a request naming a selection-hidden model is still served, so an
 * app that remembers one keeps working. The Venice plan is separate: on a
 * free account the proxy also hides Pro-only models and refuses requests for
 * them. The credit-billed entry also requires opt-in and a confirmed Pro plan.
 */
import { EDIT_MODELS, IMAGE_MODELS, MODELS, MODEL_ALIASES, proOnly, routeFor, windowFor } from './models.mjs'

/** A model "reads a long prompt" when it really reads this many tokens or more. */
export const LONG_CONTEXT_TOKENS = 100_000

/** The tokens model `id` really reads on its route (the measured window, else the catalogue context). */
export function readsTokens(id, chatRoute = 'auto') {
  const model = MODELS[id]
  if (!model) return 0
  return windowFor(model, routeFor(id, chatRoute)) ?? model.context
}

export function creditModelEnabled(env = process.env) {
  return env.VENICE_WEB_ENABLE_1214_UNRESTRICTED === '1'
}

function enabledTextModels(env) {
  return Object.keys(MODELS).filter((id) => !MODELS[id].usesCredits || creditModelEnabled(env))
}

export const longContextModels = (chatRoute = 'auto', env = process.env) => enabledTextModels(env).filter((id) => readsTokens(id, chatRoute) >= LONG_CONTEXT_TOKENS)

export const imageModelIds = () => [...Object.keys(IMAGE_MODELS), ...Object.keys(EDIT_MODELS)]

/**
 * `value` to `{ ids, unknown }`: the selected ids in catalogue order, and the
 * items that name no model (to warn about). `ids` null means all.
 */
export function parseSelection(value, all, { long = [] } = {}) {
  const text = String(value ?? '').trim().toLowerCase()
  if (!text || text === 'all') return { ids: null, unknown: [] }
  if (text === 'none') return { ids: [], unknown: [] }
  const wanted = new Set()
  const unknown = []
  const byLower = new Map(all.map((id) => [id.toLowerCase(), id]))
  for (const item of String(value).split(/[\s,]+/).filter(Boolean)) {
    const lower = item.toLowerCase()
    if (lower === 'all') return { ids: null, unknown: [] }
    if (lower === 'long') for (const id of long) wanted.add(id)
    else if (byLower.has(lower)) wanted.add(byLower.get(lower))
    // an id Venice renamed or retired: its successor (MODEL_ALIASES)
    else if (byLower.has(String(MODEL_ALIASES[lower] ?? '').toLowerCase())) wanted.add(byLower.get(MODEL_ALIASES[lower].toLowerCase()))
    else unknown.push(item)
  }
  return { ids: all.filter((id) => wanted.has(id)), unknown }
}

/** The text model ids to list. */
export function visibleTextModels(env = process.env, chatRoute = 'auto') {
  const all = enabledTextModels(env)
  return parseSelection(env.VENICE_WEB_MODELS, all, { long: longContextModels(chatRoute, env) }).ids ?? all
}

/** The image model ids (generation and editing) to list. */
export function visibleImageModels(env = process.env) {
  const all = imageModelIds()
  return parseSelection(env.VENICE_WEB_IMAGE_MODELS, all).ids ?? all
}

/** `ids` without the ones that need a Pro Venice account. */
export function excludeProOnly(ids) {
  return ids.filter((id) => !proOnly(id))
}

/** A credit-billed model is listed only when enabled and Pro is confirmed. */
export function planVisibleTextModels(env = process.env, chatRoute = 'auto', plan = null) {
  const ids = visibleTextModels(env, chatRoute)
  if (plan?.pro === false) return excludeProOnly(ids)
  return plan?.pro === true ? ids : ids.filter((id) => !MODELS[id].usesCredits)
}

/** The image model ids to list for `plan`. */
export function planVisibleImageModels(env = process.env, plan = null) {
  const ids = visibleImageModels(env)
  return plan?.pro === false ? excludeProOnly(ids) : ids
}

/**
 * The value to store for a set of ids: `all` when every model is in it,
 * `long` when it is exactly the long-context set, `none` when empty, else the
 * ids.
 */
export function selectionValue(ids, all, { long } = {}) {
  const set = new Set(ids)
  if (all.every((id) => set.has(id))) return 'all'
  if (!set.size) return 'none'
  if (long && long.length === set.size && long.every((id) => set.has(id))) return 'long'
  return all.filter((id) => set.has(id)).join(',')
}

/**
 * "1,3-5 8" to zero-based indexes below `count`; null when an item is not a
 * number or range in 1..count.
 */
export function parseNumbers(text, count) {
  const picked = new Set()
  for (const item of String(text).split(/[\s,]+/).filter(Boolean)) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(item)
    if (!match) return null
    const from = Number(match[1])
    const to = Number(match[2] ?? match[1])
    if (from < 1 || to > count || from > to) return null
    for (let n = from; n <= to; n++) picked.add(n - 1)
  }
  return [...picked].sort((a, b) => a - b)
}
