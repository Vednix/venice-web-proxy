/**
 * doctor: the advice it gives for each problem, and how a failed login probe
 * is classified.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { accountAdvice, menuHint } from '../src/doctor.mjs'
import { SignInError, UpstreamUnavailableError, accountProblem, clerkError, upstreamFailure } from '../src/lib/venice.mjs'

test('menuHint: the Start menu on Windows, the menu command elsewhere', () => {
  assert.match(menuHint('Sign in again', 'win32'), /Start menu and pick "Sign in again"/)
  assert.match(menuHint('Sign in again', 'linux', '/opt/venice'), /venice-web-proxy {2}\(or {2}sh \/opt\/venice\/install\.sh\) {2}and pick "Sign in again"/)
})

test('accountAdvice: signed out, never signed in, blocked, unreachable', () => {
  assert.match(accountAdvice('signed_out', 'win32'), /stopped working.*Sign in again/)
  assert.match(accountAdvice('no_session', 'darwin', '/x'), /not signed in yet.*install\.sh/)
  assert.match(accountAdvice('blocked'), /Cloudflare/)
  assert.match(accountAdvice('error'), /internet connection/)
})

test('accountProblem: what a failed login probe means', () => {
  assert.equal(accountProblem(new SignInError('Clerk rejected the stored session (HTTP 401)')).state, 'signed_out')
  assert.equal(accountProblem(new SignInError('no active Venice session in the stored cookies')).state, 'signed_out')
  assert.equal(accountProblem(new SignInError('Venice asked for a Cloudflare challenge (curl); refresh')).state, 'blocked')
  assert.equal(accountProblem(Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })).state, 'no_session')
  assert.equal(accountProblem(new Error('fetch failed')).state, 'error')
})

test('upstreamFailure: only a real sign-out is a 401', () => {
  // OpenCodex and Codex show any 401 as "the provider rejected the configured credentials"
  assert.deepEqual(upstreamFailure(clerkError('could not mint a Venice session token', 401)), { status: 401, code: 'venice_signed_out' })
  assert.deepEqual(upstreamFailure(clerkError('could not mint a Venice session token', 404)), { status: 401, code: 'venice_signed_out' })
  assert.deepEqual(upstreamFailure(clerkError('could not mint a Venice session token', 429)), { status: 429, code: 'clerk_rate_limited' })
  assert.deepEqual(upstreamFailure(clerkError('could not mint a Venice session token', 502)), { status: 503, code: 'clerk_unavailable' })
  const challenge = new UpstreamUnavailableError('Venice asked for a Cloudflare challenge (curl, HTTP 403); usually passes', { code: 'cloudflare_challenge' })
  assert.deepEqual(upstreamFailure(challenge), { status: 503, code: 'cloudflare_challenge' })
  assert.equal(accountProblem(challenge).state, 'blocked')
  assert.deepEqual(upstreamFailure(new Error('fetch failed')), { status: 502, code: 'upstream_error' })
})
