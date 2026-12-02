/**
 * A minimal MCP server (Model Context Protocol, stdio transport) for the image
 * tools: OpenCode and Codex load MCP tools from their config, so image
 * generation shows up in them without a skill. src/mcp-images.mjs runs it.
 *
 * Pure: the JSON-RPC handling and the tool list. The tools themselves are
 * passed in (`tools[name](args)` resolves to `{ text, isError? }`).
 */

export const PROTOCOL_VERSION = '2025-06-18'

const imageModel = { type: 'string', description: 'Image model id (list_image_models). Leave it out for the default.' }
const outputDir = {
  type: 'string',
  description: 'Folder for the picture: absolute, or relative to the folder the app runs in (default: generated-images). Created when missing.',
}

/** The tools, as MCP lists them. */
export const TOOLS = [
  {
    name: 'generate_image',
    description:
      'Generate a picture from a text prompt with a free venice.ai image model, through the Venice Web Proxy, and save it in the project. Returns the saved file path(s). Use list_image_models for the models and the settings each one takes.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What to draw.' },
        model: imageModel,
        size: { type: 'string', description: 'WIDTHxHEIGHT, e.g. 1024x1024 (256 to 2048 per side).' },
        aspect_ratio: { type: 'string', description: 'e.g. 16:9, instead of size.' },
        n: { type: 'integer', minimum: 1, maximum: 4, description: 'How many pictures (default 1).' },
        seed: { type: 'integer', description: 'Seed, to repeat a picture.' },
        negative_prompt: { type: 'string', description: 'What to avoid (only models that take it).' },
        output_dir: outputDir,
      },
      required: ['prompt'],
    },
  },
  {
    name: 'edit_image',
    description:
      'Change an existing picture (PNG, JPEG, WebP or GIF file in the project) as the prompt describes, with a free venice.ai edit model, and save the result. The whole picture is redrawn; small changes are not guaranteed to leave the rest untouched.',
    inputSchema: {
      type: 'object',
      properties: {
        image: { type: 'string', description: 'Path of the picture to change, relative to the project or absolute.' },
        prompt: { type: 'string', description: 'The change to make.' },
        model: imageModel,
        output_dir: outputDir,
      },
      required: ['image', 'prompt'],
    },
  },
  {
    name: 'list_image_models',
    description: 'List the image models of the Venice Web Proxy: generation and edit, the default of each, and the settings each model takes.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'image_usage',
    description:
      'How many pictures were generated and edited today through the Venice Web Proxy, the daily limits when they are known, what is left and when the count resets. Chat is unlimited and not counted.',
    inputSchema: { type: 'object', properties: {} },
  },
]

const result = (id, value) => ({ jsonrpc: '2.0', id, result: value })
const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })

/**
 * Answers one JSON-RPC message: the reply object, or `null` for a
 * notification (nothing to send back).
 */
export async function handleMessage(message, tools, serverInfo) {
  const { id, method, params } = message ?? {}
  const notification = id === undefined || id === null
  if (typeof method !== 'string') return notification ? null : failure(id, -32600, 'invalid request')
  if (notification) return null
  switch (method) {
    case 'initialize':
      return result(id, {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo,
      })
    case 'ping':
      return result(id, {})
    case 'tools/list':
      return result(id, { tools: TOOLS })
    case 'tools/call': {
      const name = params?.name
      const tool = tools[name]
      if (!tool) return failure(id, -32602, `unknown tool: ${name}`)
      try {
        const answer = await tool(params?.arguments ?? {})
        return result(id, { content: [{ type: 'text', text: answer.text }], isError: !!answer.isError })
      } catch (error) {
        return result(id, { content: [{ type: 'text', text: `error: ${error.message}` }], isError: true })
      }
    }
    default:
      return failure(id, -32601, `method not found: ${method}`)
  }
}

/** The proxy's image request body for generate_image arguments. */
export function generationBody(args) {
  if (typeof args.prompt !== 'string' || !args.prompt.trim()) throw new Error('prompt is required')
  const body = { prompt: args.prompt, response_format: 'b64_json', n: args.n ?? 1 }
  for (const key of ['model', 'size', 'aspect_ratio', 'seed', 'negative_prompt']) if (args[key] !== undefined && args[key] !== '') body[key] = args[key]
  return body
}

/** A file name for picture `index` of a request: time, model, number. */
export function imageFileName(model, index, extension, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
  const safe = String(model || 'image').replace(/[^A-Za-z0-9._-]/g, '_')
  return `${stamp}-${safe}${index ? `-${index + 1}` : ''}.${extension}`
}

/** The file extension for picture bytes (png when unknown). */
export function imageExtension(data) {
  if (data[0] === 0xff && data[1] === 0xd8) return 'jpg'
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp'
  if (data.subarray(0, 3).toString('latin1') === 'GIF') return 'gif'
  return 'png'
}

/** The image MIME type of a file, from its bytes (null when it is no picture the proxy takes). */
export function imageMime(data) {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  const extension = imageExtension(data)
  return extension === 'png' ? null : { jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[extension]
}
