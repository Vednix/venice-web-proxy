/**
 * VENICE_WEB_SYSTEM_PROMPT: the proxy's prompt for apps that send none.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { configuredSystemPrompt, hasSystemPrompt, systemPromptKey, withDefaultSystemPrompt } from '../src/lib/system-prompt.mjs'

const noFile = () => {
  throw new Error('no file expected')
}

test('systemPromptKey: capitals, everything else _', () => {
  assert.equal(systemPromptKey('deepseek-v4-1-flash-1214'), 'VENICE_WEB_SYSTEM_PROMPT_DEEPSEEK_V4_1_FLASH_1214')
  assert.equal(systemPromptKey('zai-org-glm-5.2'), 'VENICE_WEB_SYSTEM_PROMPT_ZAI_ORG_GLM_5_2')
})

test('configuredSystemPrompt: the model key wins over the general one, \\n is a line break', () => {
  const env = { VENICE_WEB_SYSTEM_PROMPT: 'general', VENICE_WEB_SYSTEM_PROMPT_QWEN3_6_27B: 'line one\\nline two' }
  assert.deepEqual(configuredSystemPrompt(['qwen3-6-27b'], env, noFile), { key: 'VENICE_WEB_SYSTEM_PROMPT_QWEN3_6_27B', prompt: 'line one\nline two' })
  assert.deepEqual(configuredSystemPrompt(['zai-org-glm-5.2'], env, noFile), { key: 'VENICE_WEB_SYSTEM_PROMPT', prompt: 'general' })
  assert.deepEqual(configuredSystemPrompt(['zai-org-glm-5.2'], {}, noFile), { key: null, prompt: '' })
  // an alias and the model it resolves to: either key matches
  assert.equal(configuredSystemPrompt(['old-id', 'qwen3-6-27b'], env, noFile).prompt, 'line one\nline two')
  // an empty value counts as unset
  assert.equal(configuredSystemPrompt(['qwen3-6-27b'], { VENICE_WEB_SYSTEM_PROMPT_QWEN3_6_27B: '', VENICE_WEB_SYSTEM_PROMPT: 'g' }, noFile).prompt, 'g')
})

test('configuredSystemPrompt: @file reads the file, a missing one is an error, not a crash', () => {
  const read = (file) => {
    if (file === '/p.txt') return 'from the file\n'
    throw new Error('ENOENT')
  }
  assert.equal(configuredSystemPrompt(['m'], { VENICE_WEB_SYSTEM_PROMPT: '@/p.txt' }, read).prompt, 'from the file')
  const missing = configuredSystemPrompt(['m'], { VENICE_WEB_SYSTEM_PROMPT: '@/nope.txt' }, read)
  assert.equal(missing.prompt, '')
  assert.match(missing.error, /cannot read \/nope\.txt/)
})

test('withDefaultSystemPrompt: only when the app sent none of its own', () => {
  const user = { role: 'user', content: 'hi' }
  assert.deepEqual(withDefaultSystemPrompt({ model: 'm', messages: [user] }, 'P').messages, [{ role: 'system', content: 'P' }, user])
  for (const own of [{ role: 'system', content: 'mine' }, { role: 'developer', content: 'mine' }, { role: 'system', content: [{ type: 'text', text: 'mine' }] }]) {
    const body = { model: 'm', messages: [own, user] }
    assert.equal(withDefaultSystemPrompt(body, 'P'), body)
  }
  // an empty system message is no prompt
  assert.equal(hasSystemPrompt([{ role: 'system', content: '  ' }, user]), false)
  const body = { model: 'm', messages: [user] }
  assert.equal(withDefaultSystemPrompt(body, ''), body)
})

test('followsSystemPrompt: only a model flagged systemPrompt: false is left out', async () => {
  const { MODELS, followsSystemPrompt } = await import('../src/lib/models.mjs')
  for (const id of Object.keys(MODELS)) assert.equal(followsSystemPrompt(id), MODELS[id].systemPrompt !== false, id)
  assert.equal(followsSystemPrompt('not-a-model'), true)
  const id = Object.keys(MODELS)[0]
  const saved = MODELS[id].systemPrompt
  MODELS[id].systemPrompt = false
  try {
    assert.equal(followsSystemPrompt(id), false)
  } finally {
    if (saved === undefined) delete MODELS[id].systemPrompt
    else MODELS[id].systemPrompt = saved
  }
})
