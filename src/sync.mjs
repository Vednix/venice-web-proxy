#!/usr/bin/env node
/**
 * venice-web sync - writes the `venice-web` provider into an OpenCode config
 * file, pointing it at the local proxy. Existing settings are preserved.
 *
 *   node src/sync.mjs                 # add/update the provider
 *   node src/sync.mjs --default       # also make it the default + small model
 *   node src/sync.mjs --remove        # remove provider (and default if ours)
 *   node src/sync.mjs --config <path> # target another config file
 *   node src/sync.mjs --base-url <url> # proxy on another machine (kept on later syncs)
 *   node src/sync.mjs --api-key <key>  # the proxy's VENICE_WEB_API_KEY (kept on later syncs)
 *   node src/sync.mjs --no-images      # without the image tools (MCP server venice-images)
 *   node src/sync.mjs --mcp-script <path> # the image MCP server to register (default: the one next to this file)
 *
 * Only the models the proxy lists are written: VENICE_WEB_MODELS here, or,
 * for a proxy on another machine, that proxy's own /v1/models.
 *
 * It also registers the image tools (src/mcp-images.mjs) as the local MCP
 * server `venice-images`, pointed at the same proxy, so OpenCode can make
 * pictures; `--no-images` (or VENICE_WEB_MCP=off) leaves them out.
 */
import './lib/load-env.mjs'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apiKey, chatRoute, opencodeConfig, port, providerID } from './lib/config.mjs'
import { DEFAULT_MODEL, DEFAULT_SMALL_MODEL, MODEL_ALIASES, MODELS, openCodeModel, routeFor } from './lib/models.mjs'
import { log, warn } from './lib/log.mjs'
import { excludeProOnly, visibleTextModels } from './lib/model-filter.mjs'

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}

const configPath = path.resolve(flag('config') ?? opencodeConfig)

/** The local MCP server with the image tools (src/mcp-images.mjs). */
export const MCP_ID = 'venice-images'
// --mcp-script: a copy that outlives this run (the --connect installers sync from a temporary download)
const mcpScript = path.resolve(flag('mcp-script') ?? fileURLToPath(new URL('./mcp-images.mjs', import.meta.url)))
const wantImages = !args.includes('--no-images') && !/^(0|off|false|no)$/i.test(process.env.VENICE_WEB_MCP ?? '')

function removeImageTools(config) {
  if (!config.mcp?.[MCP_ID]) return
  delete config.mcp[MCP_ID]
  if (!Object.keys(config.mcp).length) delete config.mcp
}

/**
 * `--base-url` wins; else a base URL the user pointed at another machine (the
 * proxy on a VM or server) is kept, so a sync after an update does not cut
 * OpenCode off; else the local proxy on `port`.
 */
function providerBaseURL(current, wanted) {
  if (wanted) return wanted
  try {
    const { hostname } = new URL(current)
    if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostname)) {
      log(`keeping baseURL ${current} (pass --base-url to change it)`)
      return current
    }
  } catch {
    /* no or broken base URL: write the default */
  }
  return `http://127.0.0.1:${port}/v1`
}

/**
 * `--api-key` wins; else this machine's VENICE_WEB_API_KEY (proxy and
 * OpenCode on one machine); else a key written before is kept; else the
 * placeholder the open proxy ignores.
 */
function providerApiKey(current, wanted) {
  if (wanted) return wanted
  if (apiKey) return apiKey
  if (current && current !== providerID) return current
  return providerID
}

const isLocal = (url) => {
  try {
    return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(new URL(url).hostname)
  } catch {
    return true
  }
}

/** The ids a proxy on another machine lists, or null when it does not answer. */
async function remoteModels(baseURL, key) {
  try {
    const response = await fetch(`${String(baseURL).replace(/\/$/, '')}/models`, {
      headers: key && key !== providerID ? { authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) return null
    const ids = (await response.json()).data?.map((model) => model.id).filter((id) => MODELS[id])
    return Array.isArray(ids) ? ids : null
  } catch {
    return null
  }
}

/**
 * The plan a proxy at `baseURL` reports (`/health?check=venice`, read inside
 * that process so this one never rotates the Clerk cookie), or null when it
 * does not answer. Skipped under the test isolation (`VENICE_WEB_ENV_FILE=''`),
 * where whatever happens to listen on the port is not the fixture's proxy.
 */
async function remotePlan(baseURL, key) {
  if (process.env.VENICE_WEB_ENV_FILE === '') return null
  try {
    const root = String(baseURL).replace(/\/v1\/?$/, '')
    const response = await fetch(`${root}/health?check=venice`, {
      headers: key && key !== providerID ? { authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(2500),
    })
    if (!response.ok) return null
    return (await response.json())?.venice?.plan ?? null
  } catch {
    return null
  }
}

const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : {}

if (args.includes('--remove')) {
  delete config.provider?.[providerID]
  removeImageTools(config)
  if (String(config.model ?? '').startsWith(`${providerID}/`)) delete config.model
  if (String(config.small_model ?? '').startsWith(`${providerID}/`)) delete config.small_model
} else {
  config.$schema ??= 'https://opencode.ai/config.json'
  config.provider ??= {}
  const baseURL = providerBaseURL(config.provider[providerID]?.options?.baseURL, flag('base-url'))
  const key = providerApiKey(config.provider[providerID]?.options?.apiKey, flag('api-key'))
  let visible = isLocal(baseURL) ? null : await remoteModels(baseURL, key)
  if (!visible) {
    visible = visibleTextModels(process.env, chatRoute)
    // The proxy's lists follow the account plan on their own; a local sync
    // asks for the plan (inside the proxy) and hides Pro-only models on a
    // free account the same way. An unreadable plan hides nothing.
    const plan = await remotePlan(baseURL, key)
    if (plan?.pro === false) {
      const kept = excludeProOnly(visible)
      if (kept.length !== visible.length) log(`Venice plan is free: ${visible.length - kept.length} Pro-only model(s) left out (the proxy rechecks every few minutes)`)
      visible = kept
    }
  }
  if (!visible.length) warn('no model is listed (VENICE_WEB_MODELS=none): OpenCode gets the provider without models')
  config.provider[providerID] = {
    name: 'Venice Web (unlimited)',
    npm: '@ai-sdk/openai-compatible',
    options: { baseURL, apiKey: key },
    models: Object.fromEntries(
      Object.entries(MODELS).filter(([id]) => visible.includes(id)).map(([id, model]) => [id, openCodeModel(model, routeFor(id, chatRoute))]),
    ),
  }
  if (wantImages) {
    config.mcp ??= {}
    const environment = { VENICE_WEB_MCP_BASE_URL: baseURL }
    if (key && key !== providerID) environment.VENICE_WEB_MCP_API_KEY = key
    config.mcp[MCP_ID] = { type: 'local', command: [process.execPath, mcpScript], environment, enabled: config.mcp[MCP_ID]?.enabled ?? true }
  } else removeImageTools(config)
  // a default the user hid moves to the first model still listed
  const listed = (id) => visible.includes(id)
  const firstListed = (preferred) => (listed(preferred) ? preferred : visible[0])
  for (const key of ['model', 'small_model']) {
    const [provider, id] = String(config[key] ?? '').split(/\/(.*)/s)
    if (provider === providerID && MODELS[id] && !listed(id) && visible.length) {
      config[key] = `${providerID}/${visible[0]}`
      log(`${key}: ${providerID}/${id} is hidden -> ${config[key]}`)
    }
  }
  // move `model` / `small_model` off ids Venice renamed
  for (const key of ['model', 'small_model']) {
    const [provider, id] = String(config[key] ?? '').split(/\/(.*)/s)
    if (provider === providerID && MODEL_ALIASES[id]) {
      config[key] = `${providerID}/${MODEL_ALIASES[id]}`
      log(`${key}: ${providerID}/${id} -> ${config[key]}`)
    }
  }
  if (args.includes('--default') && visible.length) {
    config.model = `${providerID}/${firstListed(DEFAULT_MODEL)}`
    config.small_model = `${providerID}/${firstListed(DEFAULT_SMALL_MODEL)}`
  }
}

mkdirSync(path.dirname(configPath), { recursive: true })
const tmp = `${configPath}.tmp`
writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`)
renameSync(tmp, configPath)

const count = Object.keys(config.provider?.[providerID]?.models ?? {}).length
if (!args.includes('--remove')) log(`updated ${configPath} - provider "${providerID}" with ${count} models${config.mcp?.[MCP_ID] ? `, image tools (MCP "${MCP_ID}")` : ''}`)
if (args.includes('--default') && config.model) log(`default model: ${config.model}`)
if (args.includes('--remove')) warn(`provider "${providerID}" removed`)
