/**
 * Static checks of the installers, which have no runtime tests here:
 * install.sh must parse as POSIX sh, install.ps1 must suit Windows
 * PowerShell 5.1 run through `irm | iex` (see CLAUDE.md).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const shPath = fileURLToPath(new URL('../install.sh', import.meta.url))
const ps1 = readFileSync(new URL('../install.ps1', import.meta.url), 'utf8')
const code = ps1.replace(/<#[\s\S]*?#>/g, '').replace(/(^|\s)#.*$/gm, '$1')

test('install.sh parses as POSIX sh', (t) => {
  if (process.platform === 'win32') return t.skip('no sh on Windows')
  const run = spawnSync('sh', ['-n', shPath], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
})

test('install.ps1: ASCII only (5.1 reads a file without BOM as ANSI)', () => {
  const bad = [...ps1].findIndex((char) => char.charCodeAt(0) > 127)
  assert.equal(bad, -1, `non-ASCII character at offset ${bad}`)
})

test('install.ps1: no exit (it would close the window under irm | iex), no 7.x-only syntax', () => {
  assert.doesNotMatch(code, /^\s*exit\b|[;{]\s*exit\b/m)
  assert.doesNotMatch(code, /\?\?|\s&&\s|\s\|\|\s/)
  assert.doesNotMatch(code, /\$\w+\s*\?\s*[^:]+\s:\s/)
})

test('install.ps1: brackets balance outside strings and comments', () => {
  const text = code.replace(/@"[\s\S]*?"@/g, '""')
  const stack = []
  const pairs = { '(': ')', '{': '}', '[': ']' }
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '`') { i++; continue }
    if (char === "'") { i = text.indexOf("'", i + 1); while (text[i + 1] === "'") i = text.indexOf("'", i + 2); continue }
    if (char === '"') { i++; while (i < text.length && text[i] !== '"') { if (text[i] === '`') i++; i++ } continue }
    if (pairs[char]) stack.push(char)
    else if (')}]'.includes(char)) assert.equal(pairs[stack.pop()], char, `unbalanced ${char} at ${i}`)
  }
  assert.deepEqual(stack, [])
})

test('both installers download the same repository', () => {
  const sh = readFileSync(shPath, 'utf8')
  const repo = /REPO_URL=.*?github\.com\/([\w-]+\/[\w-]+)/.exec(sh)[1]
  assert.match(ps1, new RegExp(`\\$RepoSlug = '${repo}'`))
  assert.match(ps1, /github\.com\/\$RepoSlug\/archive\//)
})

test('install.ps1: no "$name:" in a string (PowerShell reads it as a drive-qualified variable)', () => {
  const bad = code
    .split('\n')
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => /\$[A-Za-z_]\w*:(?![A-Za-z_])/.test(line.replace(/\$(script|env|global|local|using|private):/gi, '')))
  assert.deepEqual(bad, [], 'write ${name}: instead')
})
