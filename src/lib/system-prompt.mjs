/**
 * A system prompt set in the proxy, for apps that send none.
 *
 *   VENICE_WEB_SYSTEM_PROMPT=Answer in Portuguese.            every model
 *   VENICE_WEB_SYSTEM_PROMPT_QWEN3_6_27B=You are a reviewer.  one model
 *   VENICE_WEB_SYSTEM_PROMPT=@/path/to/prompt.txt             from a file
 *
 * The per-model key is the model id in capitals with every other character
 * as `_` (`deepseek-v4-1-flash-1214` -> `VENICE_WEB_SYSTEM_PROMPT_DEEPSEEK_V4_1_FLASH_1214`)
 * and wins over the general one. A value starting with `@` names a file,
 * read at each request (multi-line prompts do not fit a settings line).
 * Nothing is added when the request already has a system (or developer)
 * message: the app's own prompt always wins. Pure apart from the file read,
 * which is passed in.
 */

export const SYSTEM_PROMPT_KEY = 'VENICE_WEB_SYSTEM_PROMPT'

/** The settings key for one model's prompt. */
export function systemPromptKey(model) {
  return `${SYSTEM_PROMPT_KEY}_${String(model).toUpperCase().replace(/[^A-Z0-9]/g, '_')}`
}

/**
 * The prompt the proxy has for a model ('' when none): the model's own key,
 * else the general one. `readFile(path)` returns a file's text.
 */
export function configuredSystemPrompt(models, env, readFile) {
  for (const key of [...new Set(models.filter(Boolean).map(systemPromptKey)), SYSTEM_PROMPT_KEY]) {
    const value = env[key]
    if (value === undefined || value === '') continue
    if (value.startsWith('@')) {
      try {
        return { key, prompt: String(readFile(value.slice(1))).trim() }
      } catch (error) {
        return { key, prompt: '', error: `${key}: cannot read ${value.slice(1)} (${error.message})` }
      }
    }
    // a settings line cannot hold a line break: \n in the value stands for one
    return { key, prompt: value.replace(/\\n/g, '\n').trim() }
  }
  return { key: null, prompt: '' }
}

const isSystem = (message) => message?.role === 'system' || message?.role === 'developer'

/** Whether the app sent a system prompt of its own (an empty one counts as none). */
export function hasSystemPrompt(messages) {
  return (messages ?? []).some((message) => {
    if (!isSystem(message)) return false
    const content = message.content
    if (typeof content === 'string') return content.trim() !== ''
    return Array.isArray(content) && content.some((part) => typeof part?.text === 'string' && part.text.trim() !== '')
  })
}

/** The body with the proxy's prompt as the first message, when the app sent none. */
export function withDefaultSystemPrompt(body, prompt) {
  if (!prompt || hasSystemPrompt(body.messages)) return body
  return { ...body, messages: [{ role: 'system', content: prompt }, ...(body.messages ?? [])] }
}
