#!/usr/bin/env node
/**
 * How often does Venice's own agent loop take over a turn ("Tool not found"),
 * and what does it cost? Sends the same first turn of a coding task through a
 * running, signed-in proxy, N times per setting, and reads `usage.venice_web`
 * (attempts sent, attempts Venice's tool loop cut off) and
 * `usage.completion_tokens_details.reasoning_tokens` from each answer.
 *
 *   node scripts/measure-tool-loops.mjs [--model id] [--runs 30]
 *        [--efforts high,medium,none] [--tools 12,146] [--label text]
 *        [--base-url http://127.0.0.1:3456/v1] [--api-key KEY] [--json]
 *        [--after-tool | --alternating | --handoff] [--history-chars 0]
 * --after-tool supplies repeated synthetic lookups. The only missing fact
 * requires a new read. No generated tool call is ever executed.
 *
 * Every setting is an effort (`reasoning_effort`) and a number of tool
 * definitions (the first twelve are a coding agent's, the rest are made-up
 * MCP tools, as OpenCode sends when many MCP servers are on). Whether the
 * retry after a loop keeps reasoning is the proxy's own setting
 * (VENICE_WEB_LOOP_REASONING=keep); `--label` names the run in the output.
 * The API key defaults to VENICE_WEB_API_KEY from the settings file and is
 * never printed. Talks to venice.ai; not part of `npm test`. One request at a
 * time. No conversation text is printed, only counts and tool names.
 */
import '../src/lib/load-env.mjs'

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}
const flag = (name) => args.includes(`--${name}`)
const base = option('base-url', `http://127.0.0.1:${process.env.VENICE_WEB_PORT ?? 3456}/v1`).replace(/\/$/, '')
const key = option('api-key', process.env.VENICE_WEB_API_KEY ?? '')
const headers = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }
const model = option('model', 'deepseek-v4-1-flash-uncensored')
const runs = Number(option('runs', '30'))
const efforts = option('efforts', 'high,medium,none').split(',')
const toolCounts = option('tools', '12').split(',').map(Number)
const label = option('label', '')

const CODING = [
  ['read', 'Read a file from the project. Returns its text with line numbers.', { filePath: 'string' }],
  ['write', 'Write a file in the project, replacing its content.', { filePath: 'string', content: 'string' }],
  ['edit', 'Replace an exact string in a file.', { filePath: 'string', oldString: 'string', newString: 'string' }],
  ['bash', 'Run a shell command in the project directory and return its output.', { command: 'string', description: 'string' }],
  ['glob', 'Find files whose path matches a glob pattern.', { pattern: 'string' }],
  ['grep', 'Search file contents with a regular expression.', { pattern: 'string', path: 'string' }],
  ['list', 'List the files and folders in a directory.', { path: 'string' }],
  ['webfetch', 'Fetch a web page and return it as text.', { url: 'string' }],
  ['todowrite', 'Write the task list for this session.', { todos: 'string' }],
  ['todoread', 'Read the task list for this session.', {}],
  ['task', 'Start a sub-agent for a separate piece of work.', { prompt: 'string', description: 'string' }],
  ['question', 'Ask the user a question and wait for the answer.', { question: 'string' }],
]
const SERVERS = ['notes', 'calendar', 'tickets', 'storage', 'metrics', 'design', 'mail', 'wiki', 'deploy', 'search', 'browser', 'database']
const VERBS = ['list', 'get', 'create', 'update', 'delete', 'search', 'export', 'archive', 'share', 'sync', 'count', 'describe']

/** `count` tool definitions: the coding agent's twelve, then made-up MCP tools. */
function tools(count) {
  const list = CODING.map(([name, description, props]) => ({ name, description, props }))
  for (let n = 0; list.length < count; n++) {
    const server = SERVERS[n % SERVERS.length]
    const verb = VERBS[Math.floor(n / SERVERS.length) % VERBS.length]
    list.push({ name: `${server}_${verb}_${Math.floor(n / 144) || ''}`.replace(/_$/, ''), description: `${verb} items in the ${server} service.`, props: { id: 'string', query: 'string' } })
  }
  return list.slice(0, count).map(({ name, description, props }) => ({
    type: 'function',
    function: {
      name,
      description,
      parameters: { type: 'object', properties: Object.fromEntries(Object.keys(props).map((p) => [p, { type: props[p] }])), required: Object.keys(props).slice(0, 1) },
    },
  }))
}

const MESSAGES = [
  { role: 'system', content: 'You are a coding agent working in the user\'s project. Use the tools to look at files and run commands; do not guess what is in the project.' },
  { role: 'user', content: 'Which test framework does this project use, and how many test files does it have? Look at the project first.' },
]
const handoff = flag('handoff')
const alternating = flag('alternating') || handoff
const afterTool = flag('after-tool') || alternating
if (afterTool) {
  const chars = Number(option('history-chars', 0))
  if (chars && !alternating) {
    const line = 'Archive record: shipment complete, no open items.\n'
    MESSAGES.splice(1, 0, { role: 'user', content: line.repeat(Math.floor(chars / line.length)) }, { role: 'assistant', content: 'Archive reviewed.' })
  }
  MESSAGES.at(-1).content = 'Report the color and quantity of the current order. Read order.json to find the quantity file, then read that file. All files are immutable.'
  if (alternating) {
    MESSAGES.at(-1).content = 'Finish the inventory check. Establish whether the warehouse is active and the delivery route is enabled, then read units.txt and report the quantity with both statuses. All files here are immutable.'
    if (handoff) {
      MESSAGES.push({ role: 'assistant', content: 'I will confirm both statuses, then read units.txt to finish the report.' },
        { role: 'user', content: 'Proceed with the plan. Continue until the report is complete. Check the evidence carefully.' })
    }
    // Keep the request at the start of the task, before the bulky results.
    const line = 'Archive record: shipment complete, no open items.\n'
    for (let i = 0; i < 20 && chars; i++) {
      const id = `archive_${i}`
      const call = { id, type: 'function', function: { name: 'read', arguments: JSON.stringify({ filePath: `archive-${i}.txt` }) } }
      MESSAGES.push({ role: 'assistant', content: '', tool_calls: [call] },
        { role: 'tool', tool_call_id: id, content: `Archive ${i}\n` + line.repeat(Math.floor(chars / 20 / line.length)) })
    }
  }
  for (let i = 0; i < (handoff ? 40 : alternating ? 16 : 4); i++) {
    const id = `lookup_${i}`
    const [filePath, progress, content] = alternating ? (i % 2 === 0
      ? ['warehouse.json', 'Route confirmed. I still need to verify the warehouse.', '{"warehouse":"north","status":"active"}']
      : ['route.json', 'Warehouse status confirmed. I still need to verify the route.', '{"route":"northbound","enabled":true}'])
      : ['order.json', 'Checking the order.', '{"color":"green","quantityFile":"units.txt"}']
    const call = { id, type: 'function', function: { name: 'read', arguments: JSON.stringify({ filePath }) } }
    MESSAGES.push({ role: 'assistant', content: progress, tool_calls: [call] }, { role: 'tool', tool_call_id: id, content })
  }
}

async function once(effort, count) {
  const started = Date.now()
  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, stream: false, reasoning_effort: effort, messages: MESSAGES, tools: tools(count) }),
      signal: AbortSignal.timeout(600_000),
    })
    const body = await response.json().catch(() => ({}))
    const seconds = (Date.now() - started) / 1000
    if (!response.ok) return { ok: false, status: response.status, code: body?.error?.code ?? null, seconds }
    const message = body.choices?.[0]?.message ?? {}
    const trace = body.usage?.venice_web ?? {}
    const reads = afterTool ? (message.tool_calls ?? []).filter((call) => call.function?.name === 'read').map((call) => JSON.parse(call.function.arguments).filePath) : []
    return {
      ok: true,
      seconds,
      attempts: trace.attempts ?? null,
      loops: trace.tool_loops ?? null,
      first: trace.first_attempt_loop === true,
      prompt: body.usage?.prompt_tokens,
      repeated: trace.repeated_result,
      recheck: trace.repeat_recheck,
      redirected: trace.repeat_redirected,
      compacted: trace.compaction_detected,
      correct: message.tool_calls?.length === 1 && reads[0] === 'units.txt',
      reread: reads.some((path) => (alternating ? ['warehouse.json', 'route.json'] : ['order.json']).includes(path)),
      reasoning: body.usage?.completion_tokens_details?.reasoning_tokens ?? 0,
      tools: (message.tool_calls ?? []).map((call) => call.function?.name),
    }
  } catch (error) {
    return { ok: false, status: 0, code: error.name, seconds: (Date.now() - started) / 1000 }
  }
}

const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : '-')
const results = []
console.log(`tool-loop check through ${base}: ${model}, ${runs} run(s) per setting${label ? `, ${label}` : ''}`)
for (const count of toolCounts) {
  for (const effort of efforts) {
    const rows = []
    for (let i = 0; i < runs; i++) {
      const row = await once(effort, count)
      rows.push(row)
      process.stdout.write(row.ok ? (row.loops ? 'L' : row.tools.length ? 't' : '.') : 'x')
    }
    const ok = rows.filter((row) => row.ok)
    const summary = {
      effort,
      tools: count,
      runs,
      errors: rows.length - ok.length,
      ...(afterTool ? {
        prompt_tokens: ok[0]?.prompt,
        correct_next_read: ok.filter((row) => row.correct).length,
        redundant_reads: ok.filter((row) => row.reread).length,
        repeated_results: ok.filter((row) => row.repeated).length,
        rechecks: ok.filter((row) => row.recheck).length,
        redirected: ok.filter((row) => row.redirected).length,
        compacted: ok.filter((row) => row.compacted).length,
        failures: rows.filter((row) => !row.ok).map(({ status, code }) => ({ status, code })),
      } : {}),
      first_attempt_loops: ok.filter((row) => row.first).length,
      turns_with_loops: ok.filter((row) => row.loops > 0).length,
      loops_total: ok.reduce((sum, row) => sum + (row.loops ?? 0), 0),
      ended_with_tool_call: ok.filter((row) => row.tools.length).length,
      with_reasoning: ok.filter((row) => row.reasoning > 0).length,
      mean_attempts: ok.length ? +(ok.reduce((sum, row) => sum + (row.attempts ?? 1), 0) / ok.length).toFixed(2) : null,
      mean_seconds: ok.length ? +(ok.reduce((sum, row) => sum + row.seconds, 0) / ok.length).toFixed(1) : null,
      tool_names: [...new Set(ok.flatMap((row) => row.tools))],
    }
    results.push(summary)
    console.log(
      `\n  effort ${effort}, ${count} tools: first attempt looped ${summary.first_attempt_loops}/${ok.length} (${pct(summary.first_attempt_loops, ok.length)}), ${summary.loops_total} cut-offs in all, tool call at the end ${pct(summary.ended_with_tool_call, ok.length)}, reasoning ${pct(summary.with_reasoning, ok.length)}, ${summary.mean_attempts} attempts, ${summary.mean_seconds}s, ${summary.errors} error(s)`,
    )
  }
}
if (flag('json')) console.log(JSON.stringify({ date: new Date().toISOString(), model, label, results }))
