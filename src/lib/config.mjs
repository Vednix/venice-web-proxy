/**
 * Shared configuration: paths, endpoints, tunables.
 *
 * Everything is overridable through the environment so the tool can run from a
 * checkout, from a global install, or under a service manager. The entry points
 * first load `<configDir>/env` into the environment (env.mjs).
 */
import path from 'node:path'
import os from 'node:os'
import { readFileSync } from 'node:fs'
import { defaultConfigDir } from './env.mjs'

/** Where the session file, the settings file (`env`, see env.mjs), logs and cookie accounts live. */
export const configDir = defaultConfigDir()

export const sessionFile = process.env.VENICE_WEB_SESSION ?? path.join(configDir, 'session.json')

export const host = process.env.VENICE_WEB_HOST ?? '127.0.0.1'
export const port = Number(process.env.VENICE_WEB_PORT ?? 3456)

/**
 * Key every client must send (`Authorization: Bearer <key>` or `x-api-key`)
 * when set: `VENICE_WEB_API_KEY`, or the first line of the file named by
 * `VENICE_WEB_API_KEY_FILE` (keep it mode 600). Without it the proxy answers
 * anyone who can reach `host`, which is fine on 127.0.0.1 and not on 0.0.0.0.
 */
export const apiKey = readApiKey(process.env)

export function readApiKey(env) {
  if (env.VENICE_WEB_API_KEY?.trim()) return env.VENICE_WEB_API_KEY.trim()
  if (!env.VENICE_WEB_API_KEY_FILE) return null
  try {
    return readFileSync(env.VENICE_WEB_API_KEY_FILE, 'utf8').split(/\r?\n/)[0].trim() || null
  } catch (error) {
    throw new Error(`VENICE_WEB_API_KEY_FILE: ${error.message}`)
  }
}

/** True for an address only this machine can reach. */
export const isLoopback = (address) => ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(address) || /^127\./.test(address)

/**
 * User agent for a session signed in by hand (`login --cookie`) without
 * `--ua`, and for the Cloudflare preflight before any sign-in: a current
 * desktop Chrome. Pass the browser's own one when you can.
 */
export const defaultUserAgent =
  process.env.VENICE_WEB_USER_AGENT ?? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

/** Venice web backends (undocumented, used by venice.ai itself). */
export const clerkBase = 'https://clerk.venice.ai'
export const apiBase = 'https://outerface.venice.ai'

/**
 * Clerk frontend API version. Venice's own bundle sends these; a mismatching
 * version is normally still accepted, but keeping them close to the web client
 * avoids surprises.
 */
export const clerkVersion = process.env.VENICE_WEB_CLERK_VERSION ?? '?__clerk_api_version=2026-05-12&_clerk_js_version=6.39.0'

/** Version header the web client sends to the inference backend. */
export const middlefaceVersion = process.env.VENICE_WEB_MIDDLEFACE ?? '0.1.1128'

/** Hard cap for one upstream generation. */
export const requestTimeoutMs = Number(process.env.VENICE_WEB_TIMEOUT ?? 15 * 60 * 1000)

/** How long a minted Clerk JWT is reused before it is refreshed (the real JWT lives ~60s). */
export const tokenRefreshSkewMs = 15_000

/** How long a minted client attestation token is cached. */
export const attestationTtlMs = 5 * 60 * 1000

/** OpenCode provider id written by `sync.mjs`. */
export const providerID = process.env.VENICE_WEB_PROVIDER_ID ?? 'venice-web'

/** The OpenCode config file that `sync` writes and the proxy and doctor check. */
export const opencodeConfig = process.env.OPENCODE_CONFIG ?? path.join(os.homedir(), '.config', 'opencode', 'opencode.json')

export const debug = !!process.env.VENICE_WEB_DEBUG

/**
 * `VENICE_WEB_LOG_CONTENT=1`: log lines quote what was written (the start of
 * each answer, tool arguments, the judge's reason, image prompts). Off by
 * default: the log then keeps times, models, tool names and sizes only.
 */
/**
 * `VENICE_WEB_LOG_LEVEL`: what the proxy writes to its log.
 * - `off`: nothing at all
 * - `errors`: problems and warnings only
 * - `standard` (default): every request too, as times, models, tool names
 *   and sizes, never what a person or a model wrote
 * - `full`: also the start of each answer, tool arguments, the judge's reason
 *   and image prompts, in plain text (for troubleshooting)
 * `VENICE_WEB_LOG=off` and `VENICE_WEB_LOG_CONTENT=1` (the first names) still
 * mean `off` and `full` when the level is not set.
 */
export const LOG_LEVELS = ['standard', 'full', 'errors', 'off']

export function logLevelFrom(env = process.env) {
  const level = String(env.VENICE_WEB_LOG_LEVEL ?? '').trim().toLowerCase()
  if (LOG_LEVELS.includes(level)) return level
  if (/^(0|off|false|no)$/i.test(env.VENICE_WEB_LOG ?? '')) return 'off'
  if (/^(1|true|on|yes)$/i.test(env.VENICE_WEB_LOG_CONTENT ?? '')) return 'full'
  return 'standard'
}

export const logLevel = logLevelFrom()

/**
 * Image usage per day (src/lib/usage.mjs, `GET /v1/usage`): the daily limits
 * of the account, when known (empty: unknown, only the count is shown), and
 * when the usage day starts, as HH:MM UTC.
 */
export const usageFile = process.env.VENICE_WEB_USAGE_FILE ?? path.join(configDir, 'usage.json')
export const imageDailyLimit = process.env.VENICE_WEB_IMAGE_DAILY_LIMIT ?? ''
export const editDailyLimit = process.env.VENICE_WEB_EDIT_DAILY_LIMIT ?? ''
export const usageReset = process.env.VENICE_WEB_USAGE_RESET ?? '00:00'
export const logContent = logLevel === 'full'
export const dumpFile = process.env.VENICE_WEB_DUMP

/**
 * HTTP client for the inference host (`outerface.venice.ai`). Cloudflare blocks
 * Node's own client there, so `auto` uses the system curl when it is installed
 * (see src/lib/curl.mjs). `fetch` forces Node's client, `curl` requires curl.
 * Clerk calls always use Node's fetch.
 */
export const transport = process.env.VENICE_WEB_TRANSPORT ?? 'auto'

/**
 * The judge: a second model call that decides whether a reply without tool
 * calls may end the turn (see emulate.mjs `buildJudgeRequest`). `VENICE_WEB_JUDGE=0`
 * turns it off; `VENICE_WEB_JUDGE_MODEL` picks the model (an empty value means the
 * request's own model). The default is the model the judge measurements in
 * docs/PROTOCOL.md §4.7 really ran on: they asked for Qwen 3.5 35B A3B, which the
 * agent route served as DeepSeek V4.1 Flash Uncensored (§2d). A judge that fails
 * or times out never blocks the reply.
 */
export const judgeEnabled = process.env.VENICE_WEB_JUDGE !== '0'
export const judgeModel = process.env.VENICE_WEB_JUDGE_MODEL ?? 'deepseek-v4-1-flash-uncensored'
export const judgeTimeoutMs = Number(process.env.VENICE_WEB_JUDGE_TIMEOUT ?? 45_000)

/**
 * Which upstream route makes images: `studio` (default) is the web app's Studio
 * route, which takes the model and every setting directly (docs/PROTOCOL.md
 * §5c); `agent` is Venice's agent (§5b), the route used before, kept as a
 * fallback. Edits always go through the agent.
 */
export const imageRoute = process.env.VENICE_WEB_IMAGE_ROUTE === 'agent' ? 'agent' : 'studio'

/**
 * Which chat route text models use. `auto` (default) follows each model's
 * `route` in models.mjs: the agent route (`/agents/ad-hoc`) for the three models
 * it really runs, the classic route (`/api/inference/chat`) for the rest, which
 * the agent route would silently answer with another model (docs/PROTOCOL.md
 * §2d). `classic` or `agent` forces one route for every model.
 */
/**
 * Forces the reasoning switch of every chat request: `disabled`, `adaptive`
 * or `enabled`. Unset (or anything else) follows each request's
 * `reasoning_effort` (emulate.mjs `reasoningMode`).
 */
export const reasoningOverride = ['disabled', 'adaptive', 'enabled'].includes(process.env.VENICE_WEB_REASONING) ? process.env.VENICE_WEB_REASONING : undefined

/**
 * Turn reasoning off after the first native tool loop (the default: a retry
 * that keeps it usually loops again). `keep` preserves the requested mode
 * after one loop and disables reasoning after a second.
 */
export const loopReasoning = process.env.VENICE_WEB_LOOP_REASONING === 'keep' ? 'keep' : 'off'

export const chatRoute = ['classic', 'agent'].includes(process.env.VENICE_WEB_CHAT_ROUTE) ? process.env.VENICE_WEB_CHAT_ROUTE : 'auto'
