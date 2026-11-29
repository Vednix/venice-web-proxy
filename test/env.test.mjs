/**
 * The settings file (`<config dir>/env`) the installer writes and the entry
 * points load before reading the environment.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { defaultConfigDir, envFilePath, loadEnvFile, parseEnvFile } from '../src/lib/env.mjs'

test('parseEnvFile: VENICE_WEB_ keys only, comments, export, quotes', () => {
  const text = [
    '# written by install.sh',
    'VENICE_WEB_HOST=0.0.0.0',
    'export VENICE_WEB_PORT = 4000',
    'VENICE_WEB_API_KEY="abc=def"',
    "VENICE_WEB_REASONING='disabled'",
    'PATH=/evil',
    '',
    'not a line',
  ].join('\r\n')
  assert.deepEqual(parseEnvFile(text), {
    VENICE_WEB_HOST: '0.0.0.0',
    VENICE_WEB_PORT: '4000',
    VENICE_WEB_API_KEY: 'abc=def',
    VENICE_WEB_REASONING: 'disabled',
  })
})

test('envFilePath: config dir by default, VENICE_WEB_ENV_FILE overrides, empty disables', () => {
  assert.equal(envFilePath({ VENICE_WEB_CONFIG_DIR: '/x/y' }), path.resolve('/x/y', 'env'))
  assert.equal(envFilePath({ VENICE_WEB_ENV_FILE: '/a/b' }), '/a/b')
  assert.equal(envFilePath({ VENICE_WEB_ENV_FILE: '' }), null)
  assert.equal(defaultConfigDir({ XDG_CONFIG_HOME: '/cfg' }, () => false), path.resolve('/cfg/venice-web-proxy'))
})

test('defaultConfigDir: the folder from before the rename is used while it is the only one', () => {
  const only = (...dirs) => (dir) => dirs.map((d) => path.resolve(d)).includes(dir)
  const env = { XDG_CONFIG_HOME: '/cfg' }
  assert.equal(defaultConfigDir(env, only('/cfg/opencode/venice-web')), path.resolve('/cfg/opencode/venice-web'))
  assert.equal(defaultConfigDir(env, only('/cfg/opencode/venice-web', '/cfg/venice-web-proxy')), path.resolve('/cfg/venice-web-proxy'))
  assert.equal(defaultConfigDir(env, only('/cfg/venice-web-proxy')), path.resolve('/cfg/venice-web-proxy'))
  assert.equal(defaultConfigDir({ ...env, VENICE_WEB_CONFIG_DIR: '/x' }, only('/cfg/opencode/venice-web')), path.resolve('/x'))
})

test('loadEnvFile: fills unset keys only, a missing file is fine', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'venice-env-'))
  try {
    const file = path.join(dir, 'env')
    const env = { VENICE_WEB_PORT: '5000' }
    assert.deepEqual(loadEnvFile(env, path.join(dir, 'missing')), [])
    writeFileSync(file, 'VENICE_WEB_HOST=0.0.0.0\nVENICE_WEB_PORT=4000\nVENICE_WEB_CONFIG_DIR=/elsewhere\n')
    assert.deepEqual(loadEnvFile(env, file), ['VENICE_WEB_HOST'])
    assert.deepEqual(env, { VENICE_WEB_PORT: '5000', VENICE_WEB_HOST: '0.0.0.0' })
    assert.deepEqual(loadEnvFile(env, null), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an entry point reads the settings file before config.mjs', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'venice-env-'))
  try {
    writeFileSync(path.join(dir, 'env'), 'VENICE_WEB_PORT=4567\nVENICE_WEB_API_KEY=from-file\n')
    const loader = new URL('../src/lib/load-env.mjs', import.meta.url).href
    const config = new URL('../src/lib/config.mjs', import.meta.url).href
    const script = `await import(${JSON.stringify(loader)}); const c = await import(${JSON.stringify(config)}); console.log(c.port, c.apiKey)`
    const env = { ...process.env, VENICE_WEB_CONFIG_DIR: dir }
    delete env.VENICE_WEB_PORT
    delete env.VENICE_WEB_API_KEY
    delete env.VENICE_WEB_API_KEY_FILE
    delete env.VENICE_WEB_ENV_FILE
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env })
    assert.equal(run.status, 0, run.stderr)
    assert.equal(run.stdout.trim(), '4567 from-file')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('clientFromString: Cookie header, bare value, JSON export', async () => {
  const { clientFromString } = await import('../src/lib/cookies.mjs')
  const value = 'abcDEF0123456789.ghiJKL_mno-pqr'
  assert.equal(clientFromString(`cookie: a=1; __client=${value}; b=2`), value)
  assert.equal(clientFromString(`  ${value}\n`), value)
  assert.equal(clientFromString(JSON.stringify([{ name: '__client', value }])), value)
  assert.throws(() => clientFromString('hello world'), /no __client cookie/)
  // a venice.ai request's cookie line: __client goes to clerk.venice.ai only
  assert.throws(() => clientFromString('__client_uat=1764380000; __session=x'), /request to clerk\.venice\.ai/)
})

test('chromeMajor / linuxUserAgent: the installed browser version, else a recent default', async () => {
  const { chromeMajor, linuxUserAgent } = await import('../src/lib/cookies.mjs')
  assert.equal(chromeMajor('Google Chrome 142.0.7444.59'), '142')
  assert.equal(chromeMajor('Chromium 141.0.7390.65 snap'), '141')
  assert.equal(chromeMajor('Microsoft Edge 142.0.3595.65'), '142')
  assert.equal(chromeMajor('Brave Browser 142.1.84.132'), '142')
  assert.equal(chromeMajor(''), null)
  assert.match(linuxUserAgent('141'), /X11; Linux x86_64.*Chrome\/141\.0\.0\.0 Safari/)
  assert.match(linuxUserAgent(null), /Chrome\/142\.0\.0\.0/)
})
