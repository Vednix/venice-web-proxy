#!/usr/bin/env node
/**
 * venice-web proxy - exposes the venice.ai web session as a local
 * OpenAI-compatible endpoint.
 *
 *   node src/proxy.mjs            # listens on 127.0.0.1:3456
 *
 * Environment: see src/lib/config.mjs (VENICE_WEB_PORT, VENICE_WEB_CONFIG_DIR, …)
 */
import './lib/load-env.mjs'
import { createServer as createHttpServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { createServer, currentPlan, setUsageFile } from './lib/server.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { apiKey, chatRoute, debug, host, isLoopback, logLevel, usageFile, opencodeConfig, port, providerID, requestTimeoutMs, sessionFile } from './lib/config.mjs'
import { log, setLogLevel, warn } from './lib/log.mjs'
import { loadSession, mintToken } from './lib/venice.mjs'
import { configDrift, describeDrift, modelIds, routeFor } from './lib/models.mjs'
import { visibleTextModels } from './lib/model-filter.mjs'

// VENICE_WEB_LOG_LEVEL: off writes not one line, errors only problems
setLogLevel(logLevel)
// the image usage count survives a restart
setUsageFile(usageFile)

const loginCmd = fileURLToPath(new URL('./login.mjs', import.meta.url))
const syncCmd = fileURLToPath(new URL('./sync.mjs', import.meta.url))

/**
 * After an update the OpenCode config still holds the old model list and
 * limits until the sync runs again; nothing else would tell the user. Only
 * the config on this machine can be checked (OpenCode elsewhere: the proxy
 * warns per request instead, see handleChat).
 */
function checkOpenCodeConfig() {
  try {
    if (!existsSync(opencodeConfig)) return
    const provider = JSON.parse(readFileSync(opencodeConfig, 'utf8')).provider?.[providerID]
    if (!provider) return
    const drift = describeDrift(configDrift(provider.models, (id) => routeFor(id, chatRoute), visibleTextModels(process.env, chatRoute)))
    if (drift) warn(`OpenCode config ${opencodeConfig} is out of date (${drift}) - run: node ${syncCmd}  (or venice-web-sync), then restart OpenCode`)
  } catch (error) {
    warn(`could not check ${opencodeConfig}:`, error.message)
  }
}

const http = createHttpServer({ requestTimeout: 0, headersTimeout: 0 })
const handler = createServer()

http.on('request', (req, res) => {
  handler(req, res).catch((error) => {
    warn('unhandled error:', error.stack ?? error.message)
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: error.message } }))
    } else res.end()
  })
})

http.listen(port, host, async () => {
  log(`venice-web proxy on http://${host}:${port}/v1 - ${modelIds.length} free web models`)
  log(`session: ${sessionFile}`)
  log(`log level: ${logLevel}${logLevel === 'full' ? ' (prompts, replies and tool arguments in plain text)' : ' (no message text)'}`)
  if (debug) warn('VENICE_WEB_DEBUG is on: debug.log keeps every model reply in full')
  if (apiKey) log('API key required (Authorization: Bearer …)')
  else if (!isLoopback(host)) {
    warn(`listening on ${host} WITHOUT an API key: anyone who reaches this port uses your Venice account. Set VENICE_WEB_API_KEY (or VENICE_WEB_API_KEY_FILE) and restart.`)
  }
  checkOpenCodeConfig()
  // Keep the plan fresh in the background: paying for Pro shows up within
  // five minutes on a free account, and a paid period is re-read at its end
  // (planRefreshDelayMs in server.mjs), with no restart either way. The tick
  // is local only; currentPlan goes upstream solely when a check is due, and
  // never throws (a failed read answers { error }).
  await currentPlan()
  const planTimer = setInterval(() => { currentPlan() }, 60 * 1000)
  planTimer.unref?.()
  const session = await loadSession().catch((error) => {
    warn('could not read the session:', error.message)
    return null
  })
  if (!session) {
    warn(`no usable session yet - sign in with: node ${loginCmd}  (or run the login command)`)
    return
  }
  log(`account: ${session.email ?? session.uid ?? 'unknown'} (UA: ${session.userAgent.slice(0, 40)}…)`)
  mintToken()
    .then(() => log('Clerk session token ready'))
    .catch((error) => warn('token mint failed:', error.message))
})

http.keepAliveTimeout = 65_000
http.requestTimeout = 0
http.setTimeout?.(Math.max(requestTimeoutMs, 0))

// Finish what is in flight, but never hang a stop (systemd waits 90 s, a
// client holding a stream or a keep-alive connection would otherwise keep
// the process alive): after a few seconds, or at a second signal, cut them.
let stopping = false
const shutdown = () => {
  if (stopping) process.exit(0)
  stopping = true
  http.close(() => process.exit(0))
  http.closeIdleConnections?.()
  setTimeout(() => {
    http.closeAllConnections?.()
    process.exit(0)
  }, 3000).unref()
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
