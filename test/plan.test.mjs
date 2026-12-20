import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describePlan, jwtClaims, planFromClaims, rateLimitReport } from '../src/lib/plan.mjs'
import { IMAGE_MODELS, EDIT_MODELS, MODELS, PRO_ONLY_MODELS, proOnly } from '../src/lib/models.mjs'
import { planNotes } from '../src/doctor.mjs'

const token = (claims) => `xx.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.yy`
const NOW = Date.parse('2026-12-20T22:00:00Z')
// the shape of a Pro account whose renewal failed (made-up values)
const PAST_DUE = {
  userType: 'PRO',
  email: 'someone@example.com',
  userName: 'someone',
  subscriptionExpiresAt: Date.parse('2026-12-16T10:00:00Z'),
  subscriptionPastDueAt: Date.parse('2026-12-16T11:00:00Z'),
  rateLimits: { chat: { remaining: 9000, resetAt: Date.parse('2026-12-21T00:00:00Z') }, image: { remaining: 990, resetAt: Date.parse('2026-12-21T00:00:00Z') } },
}

test('jwtClaims: reads the payload, null for anything else', () => {
  assert.deepEqual(jwtClaims(token({ a: 1 })), { a: 1 })
  assert.equal(jwtClaims('not a token'), null)
  assert.equal(jwtClaims(undefined), null)
  assert.equal(jwtClaims('a.%%%.b'), null)
})

test('planFromClaims: a Pro account in its grace period, and nothing private', () => {
  const plan = planFromClaims(jwtClaims(token(PAST_DUE)), NOW)
  assert.equal(plan.plan, 'pro')
  assert.equal(plan.pro, true)
  assert.deepEqual(plan.subscription, {
    expires_at: '2026-12-16T10:00:00.000Z',
    expired: true,
    payment_failed: true,
    payment_failed_at: '2026-12-16T11:00:00.000Z',
  })
  assert.deepEqual(plan.limits.chat, { remaining: 9000, resets_at: '2026-12-21T00:00:00.000Z' })
  assert.equal(plan.limits.scrape, undefined)
  assert.doesNotMatch(JSON.stringify(plan), /someone|example/)
  assert.match(describePlan(plan), /^pro \(the renewal payment failed on 2026-12-16; .*free\)$/)
})

test('planFromClaims: free, unknown and never-paid accounts', () => {
  assert.equal(planFromClaims({ userType: 'FREE' }).pro, false)
  assert.equal(planFromClaims({ userType: 'SOMETHING_NEW' }).pro, null)
  assert.equal(planFromClaims({}).plan, null)
  assert.equal(planFromClaims({ userType: 'FREE' }).subscription, null)
  assert.equal(describePlan(planFromClaims({ userType: 'FREE' })), 'free')
  assert.equal(describePlan(null), 'unknown')
  assert.equal(planFromClaims(null), null)
  assert.equal(rateLimitReport(null), null)
  assert.equal(rateLimitReport({ other: {} }), null)
})

test('proOnly: route variants follow the model Venice gets; every listed id is in the catalogue', () => {
  assert.equal(proOnly('deepseek-v4-1-flash-1214'), true)
  assert.equal(proOnly('deepseek-v4-1-flash-1214-classic'), true)
  assert.equal(proOnly('deepseek-v4-1-flash-uncensored'), false)
  assert.equal(proOnly('z-image-turbo'), false)
  assert.equal(proOnly('firered-image-edit'), false)
  const known = new Set([...Object.keys(MODELS), ...Object.keys(IMAGE_MODELS), ...Object.keys(EDIT_MODELS)])
  for (const id of PRO_ONLY_MODELS) assert.ok(known.has(id), id)
})

test('planNotes: the plan, and the Pro-only models a free account lists', () => {
  assert.deepEqual(planNotes(undefined), [])
  assert.match(planNotes({ error: 'plan_unavailable', detail: 'HTTP 500' })[0], /could not read the Venice plan: HTTP 500/)
  const free = planNotes(planFromClaims({ userType: 'FREE' }), ['deepseek-v4-1-flash-uncensored', 'qwen-3-8-27b'])
  assert.equal(free[0], 'Venice plan: free')
  assert.match(free[1], /^1 listed model\(s\) need Pro on Venice: qwen-3-8-27b; /)
  assert.equal(planNotes(planFromClaims(PAST_DUE, NOW), ['qwen-3-8-27b']).length, 1)
})
