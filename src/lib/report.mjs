/**
 * A diagnosis report to paste into a GitHub issue (`doctor --report`):
 * versions, system, settings, the checks and the end of the log, with
 * everything private taken out. Pure: the caller gathers the facts.
 */

const SETTINGS_SHOWN = ['VENICE_WEB_PORT', 'VENICE_WEB_CHAT_ROUTE', 'VENICE_WEB_IMAGE_ROUTE', 'VENICE_WEB_TRANSPORT', 'VENICE_WEB_CURL_TLS_ARGS', 'VENICE_WEB_MODELS', 'VENICE_WEB_IMAGE_MODELS', 'VENICE_WEB_REASONING', 'VENICE_WEB_DEBUG', 'VENICE_WEB_LOG_LEVEL', 'VENICE_WEB_LOG', 'VENICE_WEB_LOG_CONTENT', 'VENICE_WEB_IMAGE_KEEP_REFUSED', 'VENICE_WEB_IMAGE_DAILY_LIMIT', 'VENICE_WEB_EDIT_DAILY_LIMIT', 'VENICE_WEB_USAGE_RESET', 'VENICE_WEB_MCP']
// only whether they are set: their values are private or long
const SETTINGS_SET = ['VENICE_WEB_API_KEY', 'VENICE_WEB_API_KEY_FILE', 'VENICE_WEB_SYSTEM_PROMPT', 'VENICE_WEB_USER_AGENT', 'VENICE_WEB_CONFIG_DIR', 'VENICE_WEB_SESSION']

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The text with private things replaced: e-mail addresses, IP addresses other
 * than loopback / any, API keys and tokens, cookies, the home folder and the
 * user name. `home` and `user` are this machine's.
 */
/**
 * A log line without what a person or a model wrote, for a public report:
 * lines written at VENICE_WEB_LOG_LEVEL=full, or by versions before it,
 * quote tool arguments, answers, the judge's reason and image prompts.
 */
export function hideConversationText(line) {
  return String(line)
    .replace(/(<- tools: )(?!(?:[\w.-]+\(\d+ characters\)(?: \| |$))+$).*$/, '$1[conversation text hidden]')
    .replace(/(• text: )".*$/, '$1[conversation text hidden]')
    .replace(/(~ judge: \w+) \(.*$/, '$1')
    .replace(/(~ judge: unreadable verdict )".*?(, keeping the reply)?$/, '$1[conversation text hidden]$2')
    .replace(/(-> (?:image|edit) .*• )(?:prompt )?".*$/, '$1prompt [conversation text hidden]')
    .replace(/(no text extracted from )(?!\d+ attached file\(s\)$).*$/, '$1[file names hidden]')
}

export function redact(text, { home = '', user = '' } = {}) {
  let out = String(text)
  out = out.replace(/(__client|__session|cf_clearance|__cf_bm)=[^;\s"']+/g, '$1=<secret>')
  out = out.replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, '<token>')
  out = out.replace(/\b(Bearer\s+)[^\s"']+/gi, '$1<key>')
  out = out.replace(/\bvw-[A-Za-z0-9_-]{8,}/g, '<key>')
  out = out.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
  out = out.replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, (ip, a) => (ip === '127.0.0.1' || ip === '0.0.0.0' || (a === '127') ? ip : '<ip>'))
  out = out.replace(/\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/gi, '<ip>')
  if (home && home.length > 1) out = out.replace(new RegExp(escape(home), 'gi'), '~')
  // home folders of other machines in the log (a client's paths in its tool calls)
  out = out.replace(/\b([A-Za-z]:[\\/]+Users[\\/]+)(?!<user>)[^\\/\s'"`)]+/gi, '$1<user>')
  out = out.replace(/(^|[\s'"`(=])(\/home\/|\/Users\/)(?!<user>)[^/\s'"`)]+/g, '$1$2<user>')
  if (user && user.length > 1) out = out.replace(new RegExp(`(?<![\\w-])${escape(user)}(?![\\w-])`, 'gi'), '<user>')
  return out
}

/** What the address setting says about reach, without the address itself. */
export function hostKind(host) {
  if (!host || host === '127.0.0.1' || host === 'localhost' || host === '::1' || /^127\./.test(host)) return 'this computer only (loopback)'
  if (host === '0.0.0.0' || host === '::') return 'all network interfaces'
  return 'one network address'
}

/**
 * The report as Markdown. `facts`: { version, commit, branch, os, node, curl,
 * tlsArgs, transport, host, env, checks: [{ok, label, detail}], notes: [text], log: [lines] }.
 */
export function buildReport(facts, private_ = {}) {
  const env = facts.env ?? {}
  const settings = [
    `address: ${hostKind(facts.host)}`,
    ...SETTINGS_SHOWN.filter((key) => env[key] !== undefined && env[key] !== '').map((key) => `${key}=${env[key]}`),
    ...SETTINGS_SET.filter((key) => env[key]).map((key) => `${key}: set`),
    ...Object.keys(env)
      .filter((key) => key.startsWith('VENICE_WEB_SYSTEM_PROMPT_') && env[key])
      .map((key) => `${key}: set`),
  ]
  const lines = [
    '### Diagnosis report',
    '',
    `- Venice Web Proxy ${facts.version}${facts.commit ? ` (${facts.commit.slice(0, 7)}${facts.branch ? `, branch ${facts.branch}` : ''})` : ' (commit unknown)'}`,
    `- ${facts.os}, Node ${facts.node}`,
    `- curl: ${facts.curl || 'not found'}${facts.tlsArgs?.length ? ` (flags: ${facts.tlsArgs.join(' ')})` : ''}; transport ${facts.transport}`,
    '',
    '**Settings**',
    '',
    ...settings.map((line) => `- ${line}`),
    '',
    '**Checks**',
    '',
    ...(facts.checks ?? []).map((check) => `- ${check.ok ? '[ok]' : '[x]'} ${check.label}${check.detail ? ` - ${check.detail}` : ''}`),
    ...(facts.notes ?? []).map((note) => `- [i] ${note}`),
    '',
    `**End of the log** (${(facts.log ?? []).length} lines)`,
    '',
    '```',
    ...(facts.log?.length ? facts.log.map(hideConversationText) : ['(no log)']),
    '```',
    '',
    'Private data (e-mail, IP addresses, keys, cookies, home folder, user name) and the conversation text in log lines were replaced before this was written. Read it once anyway before posting.',
  ]
  return redact(lines.join('\n'), private_)
}
