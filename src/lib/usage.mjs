/**
 * Image usage per day: chat is unlimited on the web plan, picture generation
 * and editing are not. The proxy counts the pictures Venice made per usage
 * day (generation and edit apart), keeps the last `x-ratelimit-*` headers
 * Venice sent, and reports both on `GET /v1/usage` (docs/IMAGES.md).
 *
 * Pure: the caller loads and saves the state (server.mjs, `<config dir>/usage.json`).
 */

export const USAGE_KINDS = ['images', 'edits']

const DAY = 24 * 60 * 60 * 1000

/** "HH:MM" (UTC) to minutes after midnight; null when it is not a time. */
export function parseResetTime(value) {
  const match = /^\s*([01]?\d|2[0-3]):([0-5]\d)\s*$/.exec(String(value ?? ''))
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

/** A daily limit from a setting: a whole number of 0 or more, else null (unknown). */
export function parseLimit(value) {
  const text = String(value ?? '').trim()
  return /^\d+$/.test(text) ? Number(text) : null
}

/** The usage day `now` falls in, as YYYY-MM-DD of its start, with the day starting at `resetMinutes` UTC. */
export function usageDay(now, resetMinutes = 0) {
  return new Date(now - resetMinutes * 60 * 1000).toISOString().slice(0, 10)
}

/** When the usage day of `now` ends (the next reset), as a Date. */
export function nextReset(now, resetMinutes = 0) {
  const start = Date.parse(`${usageDay(now, resetMinutes)}T00:00:00Z`) + resetMinutes * 60 * 1000
  return new Date(start + DAY)
}

export function emptyUsage(day) {
  return { day, images: 0, edits: 0, limited: {}, venice: null }
}

/** The state for `now`: the same object while the day lasts, a new empty one after the reset (the Venice headers are kept). */
export function currentUsage(state, now, resetMinutes = 0) {
  const day = usageDay(now, resetMinutes)
  if (state && state.day === day) return state
  return { ...emptyUsage(day), venice: state?.venice ?? null }
}

/** `count` more pictures of `kind` ("images" or "edits"). Returns the new state. */
export function recordUsage(state, kind, count, now, resetMinutes = 0) {
  if (!USAGE_KINDS.includes(kind)) throw new Error(`unknown usage kind: ${kind}`)
  const next = { ...currentUsage(state, now, resetMinutes) }
  next[kind] = (next[kind] ?? 0) + Math.max(0, Math.floor(count) || 0)
  return next
}

/** Venice answered "too many" (HTTP 429) for `kind`: remembered until the reset. */
export function recordLimited(state, kind, message, now, resetMinutes = 0) {
  const next = { ...currentUsage(state, now, resetMinutes) }
  next.limited = { ...next.limited, [kind]: { at: new Date(now).toISOString(), message: String(message ?? '').slice(0, 200) } }
  return next
}

/** The `x-ratelimit-*` headers of a Venice answer, lower-case names; null when there are none. */
export function rateLimitHeaders(headers) {
  const found = {}
  const entries = typeof headers?.entries === 'function' ? headers.entries() : Object.entries(headers ?? {})
  for (const [name, value] of entries) {
    const key = String(name).toLowerCase()
    if (key.startsWith('x-ratelimit-')) found[key] = String(value)
  }
  return Object.keys(found).length ? found : null
}

/** Keeps the last rate-limit headers Venice sent, with the time and the kind of request. */
export function recordVeniceHeaders(state, kind, headers, now, resetMinutes = 0) {
  const found = rateLimitHeaders(headers)
  const next = { ...currentUsage(state, now, resetMinutes) }
  if (found) next.venice = { kind, at: new Date(now).toISOString(), headers: found }
  return next
}

function kindReport(state, kind, limit) {
  const used = state[kind] ?? 0
  const limited = state.limited?.[kind] ?? null
  return {
    used,
    limit,
    remaining: limited ? 0 : limit == null ? null : Math.max(0, limit - used),
    limit_reached: !!limited || (limit != null && used >= limit),
    ...(limited ? { limited_at: limited.at, venice_message: limited.message } : {}),
  }
}

/**
 * What `GET /v1/usage` answers. `limits` are the daily limits from the
 * settings (null: unknown); the counts are this proxy's own, so pictures made
 * in the browser or by another proxy on the same account are not in them.
 */
export function usageReport(state, { now, resetMinutes = 0, limits = {} }) {
  const current = currentUsage(state, now, resetMinutes)
  const reset = nextReset(now, resetMinutes)
  return {
    object: 'usage',
    period: 'day',
    day: current.day,
    resets_at: reset.toISOString(),
    resets_in_seconds: Math.max(0, Math.round((reset.getTime() - now) / 1000)),
    chat: { limited: false },
    images: kindReport(current, 'images', limits.images ?? null),
    edits: kindReport(current, 'edits', limits.edits ?? null),
    venice: current.venice,
    counted_by: 'this proxy (pictures made elsewhere on the same account are not included)',
  }
}

/** Response headers for an image answer: what is left of `kind` today. */
export function usageHeaders(report, kind) {
  const item = report[kind]
  const headers = { 'x-usage-used': String(item.used), 'x-usage-reset': report.resets_at }
  if (item.limit != null) headers['x-usage-limit'] = String(item.limit)
  if (item.remaining != null) headers['x-usage-remaining'] = String(item.remaining)
  return headers
}
