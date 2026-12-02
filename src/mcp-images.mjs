#!/usr/bin/env node
/**
 * venice-web mcp-images - an MCP server (stdio) with generate_image,
 * edit_image and list_image_models, so OpenCode and Codex can make pictures
 * through the proxy on their own. The sync (src/sync.mjs) registers it in
 * OpenCode; for Codex, see docs/IMAGES.md (`--codex-config` prints the lines).
 *
 *   node src/mcp-images.mjs                 # speaks MCP on stdin/stdout
 *   node src/mcp-images.mjs --codex-config  # the Codex config.toml section
 *
 * The proxy: VENICE_WEB_MCP_BASE_URL (e.g. http://192.0.2.10:3456/v1), else
 * this machine's proxy on VENICE_WEB_PORT. The key: VENICE_WEB_MCP_API_KEY,
 * else VENICE_WEB_API_KEY. Pictures are saved under the folder the client
 * starts it in (the project), in generated-images/ unless output_dir says
 * otherwise. Logs go to stderr: stdout carries only the protocol.
 */
import './lib/load-env.mjs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { TOOLS, generationBody, handleMessage, imageExtension, imageFileName, imageMime } from './lib/mcp.mjs'

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const base = String(process.env.VENICE_WEB_MCP_BASE_URL || `http://127.0.0.1:${process.env.VENICE_WEB_PORT || 3456}/v1`).replace(/\/+$/, '')
const key = process.env.VENICE_WEB_MCP_API_KEY || process.env.VENICE_WEB_API_KEY || ''
const headers = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }
const IMAGE_TIMEOUT = 300_000

async function proxy(route, body) {
  let response
  try {
    response = await fetch(`${base}${route}`, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(body ? IMAGE_TIMEOUT : 15_000),
    })
  } catch (error) {
    throw new Error(`the Venice Web Proxy at ${base} did not answer (${error.cause?.code ?? error.message}); is it running?`)
  }
  const answer = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = answer.error?.message ?? `HTTP ${response.status}`
    return { failed: answer.error?.code === 'content_policy_violation' ? `Venice refused or failed this picture: ${message}` : `HTTP ${response.status}: ${message}` }
  }
  return { answer }
}

function folder(dir) {
  const target = path.resolve(process.cwd(), dir || 'generated-images')
  mkdirSync(target, { recursive: true })
  return target
}

function save(answer, model, dir) {
  const target = folder(dir)
  const now = new Date()
  return (answer.data ?? []).map((item, index) => {
    const data = Buffer.from(item.b64_json ?? '', 'base64')
    const file = path.join(target, imageFileName(model, index, imageExtension(data), now))
    writeFileSync(file, data)
    return `${file}${item.seed !== undefined ? ` (seed ${item.seed})` : ''}`
  })
}

const tools = {
  async generate_image(args) {
    const body = generationBody(args)
    const { answer, failed } = await proxy('/images/generations', body)
    if (failed) return { text: failed, isError: true }
    const files = save(answer, args.model, args.output_dir)
    if (!files.length) return { text: 'the proxy answered without a picture', isError: true }
    return { text: `saved ${files.length} picture(s):\n${files.join('\n')}` }
  },
  async edit_image(args) {
    if (typeof args.prompt !== 'string' || !args.prompt.trim()) throw new Error('prompt is required')
    if (typeof args.image !== 'string' || !args.image) throw new Error('image (a file path) is required')
    const file = path.resolve(process.cwd(), args.image)
    const data = readFileSync(file)
    const mime = imageMime(data)
    if (!mime) throw new Error(`${file} is not a PNG, JPEG, WebP or GIF picture`)
    const body = { prompt: args.prompt, response_format: 'b64_json', images: [`data:${mime};base64,${data.toString('base64')}`] }
    if (args.model) body.model = args.model
    const { answer, failed } = await proxy('/images/edits', body)
    if (failed) return { text: failed, isError: true }
    const files = save(answer, args.model || 'edit', args.output_dir)
    if (!files.length) return { text: 'the proxy answered without a picture', isError: true }
    return { text: `saved ${files.length} picture(s):\n${files.join('\n')}` }
  },
  async list_image_models() {
    const { answer, failed } = await proxy('/images/models')
    if (failed) return { text: failed, isError: true }
    return { text: JSON.stringify(answer, null, 1) }
  },
  async image_usage() {
    const { answer, failed } = await proxy('/usage')
    if (failed) return { text: failed, isError: true }
    return { text: JSON.stringify(answer, null, 1) }
  },
}

/** The Codex `config.toml` section for this server, with this machine's paths. */
export function codexConfig() {
  const script = fileURLToPath(import.meta.url)
  const env = [`VENICE_WEB_MCP_BASE_URL = ${JSON.stringify(base)}`, ...(key ? [`VENICE_WEB_MCP_API_KEY = ${JSON.stringify(key)}`] : [])]
  return [
    '[mcp_servers.venice-images]',
    `command = ${JSON.stringify(process.execPath)}`,
    `args = [${JSON.stringify(script)}]`,
    'tool_timeout_sec = 300',
    `env = { ${env.join(', ')} }`,
  ].join('\n')
}

if (process.argv.includes('--codex-config')) {
  process.stdout.write(`${codexConfig()}\n`)
} else if (process.argv.includes('--list-tools')) {
  process.stdout.write(`${TOOLS.map((tool) => tool.name).join('\n')}\n`)
} else {
  const serverInfo = { name: 'venice-web-proxy-images', version }
  const lines = createInterface({ input: process.stdin, terminal: false })
  lines.on('line', async (line) => {
    if (!line.trim()) return
    let message
    try {
      message = JSON.parse(line)
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })}\n`)
      return
    }
    const reply = await handleMessage(message, tools, serverInfo)
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`)
  })
  process.stderr.write(`venice-web-proxy images MCP server ${version}, proxy ${base}\n`)
}
