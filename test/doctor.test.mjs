/**
 * doctor: the advice it gives for each problem, and how a failed login probe
 * is classified.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { accountAdvice, menuHint } from '../src/doctor.mjs'
import { SignInError, accountProblem } from '../src/lib/venice.mjs'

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
