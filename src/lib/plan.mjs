/**
 * The Venice plan of the signed-in account (pure).
 *
 * `GET /api/user/session` (Bearer: the Clerk session JWT) answers
 * `{"token":"<JWT>"}`; the token's claims are what the web app knows about the
 * account. Only the plan fields are read here, never the e-mail, name, ids,
 * wallets or referral data that sit next to them:
 *
 *   userType                "PRO" on a paid account
 *   subscriptionExpiresAt   end of the paid period (ms)
 *   subscriptionPastDueAt   set once a renewal payment failed (ms); the web app
 *                           then says the benefits stay for a grace period
 *   rateLimits              { chat|conversation|image|inpaint|scrape:
 *                             { remaining, resetAt (ms) } }, the same object
 *                             `GET /api/inference/rate-limits` answers
 *
 * Seen on a Pro account whose renewal failed, 2026-12-20. On a free account
 * (2026-12-25) the web picker disabled every Pro-only model and refused a
 * credit-billed one for lack of credits, which is the behaviour this reading
 * drives; the exact `userType` spelling a free account carries has not been
 * read from its claims, so anything but a known paid type counts as not Pro
 * only when it is a known free type, and as unknown otherwise.
 */

const PAID_TYPES = new Set(['pro', 'max', 'pro_plus', 'premium'])
const FREE_TYPES = new Set(['free', 'anon', 'anonymous', 'guest', 'basic'])
export const RATE_LIMIT_KINDS = ['chat', 'conversation', 'image', 'inpaint', 'scrape']

/** The claims of a JWT, or null when it is not one. */
export function jwtClaims(token) {
  const part = String(token ?? '').split('.')[1]
  if (!part) return null
  try {
    const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
    return claims && typeof claims === 'object' ? claims : null
  } catch {
    return null
  }
}

const iso = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null)

/** `rateLimits` as `{ chat: { remaining, resets_at }, … }`; null without any. */
export function rateLimitReport(limits) {
  if (!limits || typeof limits !== 'object') return null
  const report = {}
  for (const kind of RATE_LIMIT_KINDS) {
    const item = limits[kind]
    if (!item || typeof item !== 'object') continue
    report[kind] = { remaining: Number.isFinite(item.remaining) ? item.remaining : null, resets_at: iso(item.resetAt) }
  }
  return Object.keys(report).length ? report : null
}

/**
 * The plan from the session token's claims:
 * `{ plan, pro, subscription, limits }`. `pro` is true, false or null
 * (unknown type). `subscription` is null on an account that never paid.
 */
export function planFromClaims(claims, now = Date.now()) {
  if (!claims || typeof claims !== 'object') return null
  const type = typeof claims.userType === 'string' && claims.userType ? claims.userType.toLowerCase() : null
  const pro = type == null ? null : PAID_TYPES.has(type) ? true : FREE_TYPES.has(type) ? false : null
  const expires = claims.subscriptionExpiresAt
  const pastDue = claims.subscriptionPastDueAt
  const subscription =
    Number.isFinite(expires) || Number.isFinite(pastDue)
      ? {
          expires_at: iso(expires),
          expired: Number.isFinite(expires) ? expires <= now : null,
          payment_failed: Number.isFinite(pastDue) && pastDue > 0,
          payment_failed_at: iso(pastDue),
        }
      : null
  return { plan: type, pro, subscription, limits: rateLimitReport(claims.rateLimits) }
}

/** One line for people: "pro", "pro (renewal payment failed 2026-12-16; …)", "free". */
export function describePlan(plan) {
  if (!plan) return 'unknown'
  const name = plan.plan ?? 'unknown'
  const sub = plan.subscription
  if (!sub || !plan.pro) return name
  if (sub.payment_failed) {
    return `${name} (the renewal payment failed on ${sub.payment_failed_at.slice(0, 10)}; Venice keeps Pro for a grace period, then the account becomes free)`
  }
  return sub.expires_at ? `${name} (renews or ends ${sub.expires_at.slice(0, 10)})` : name
}
