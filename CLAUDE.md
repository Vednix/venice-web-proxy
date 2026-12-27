# CLAUDE.md

Project notes for agents (and humans) working in this repository.

## What this is

A dependency-free Node proxy that turns a venice.ai **web** session into a local OpenAI-compatible endpoint, so OpenCode, Codex, Open WebUI or any OpenAI client can use the unlimited web models instead of the metered API. It lives at github.com/Vednix/venice-web-proxy (continued from CanArslanDev/opencode-venice-web). Installs from before the rename (`~/.local/share/opencode-venice-web`, `~/.config/opencode/venice-web`, service `ai.opencode.venice-web`) are moved to the `venice-web-proxy` names by `migrate_old_names` in install.sh and `Move-OldConfig` in install.ps1; `defaultConfigDir()` keeps reading the old settings folder while it is the only one. `docs/PROTOCOL.md` documents the reverse-engineered upstream; read it before touching `src/lib/venice.mjs` or `src/lib/emulate.mjs`.

## Layout

```
install.sh                    installer (macOS launchd + Linux systemd): Cloudflare check, host/port/key, manual sign-in, rerun menu, --uninstall/--purge
install.ps1                   Windows installer (PowerShell 5.1+): installs Node via winget, same questions and menu, Startup-folder launcher
src/preflight.mjs             Cloudflare check: can this machine reach the inference route? (no cookie sent)
src/lib/env.mjs               settings file `<config dir>/env` (VENICE_WEB_* lines); load-env.mjs loads it, first import of every entry point
src/proxy.mjs                 HTTP server entry point
src/login.mjs                 browser-cookie login CLI
src/sync.mjs                  writes the OpenCode provider into opencode.json (only the listed models)
src/choose-models.mjs         which models the apps see: writes VENICE_WEB_MODELS / VENICE_WEB_IMAGE_MODELS into the settings file
src/mcp-images.mjs            image tools as an MCP server (stdio) for OpenCode/Codex; registered by sync.mjs
src/doctor.mjs                diagnostics
src/set-system-prompt.mjs     sets VENICE_WEB_SYSTEM_PROMPT(_<MODEL>) in the settings file (menu: Set a system prompt)
src/log-settings.mjs          VENICE_WEB_LOG_LEVEL (standard/full/errors/off) and deleting the log (menu: Logs)
src/lib/config.mjs            paths, endpoints, tunables (all env-overridable)
src/lib/models.mjs            free web model catalogue
src/lib/model-filter.mjs      VENICE_WEB_MODELS / VENICE_WEB_IMAGE_MODELS: which models /v1/models, /v1/images/models and the sync list (pure)
src/lib/venice.mjs            session file, Clerk JWT, attestation, upstream fetch, account plan (`accountPlan()`)
src/lib/plan.mjs              the account's plan from the `/api/user/session` token: Pro or not, failed renewal, rate limits (pure)
src/lib/classic.mjs           classic chat route: request conversion, line-stream reader, document helpers (pure)
src/lib/curl.mjs              curl transport for the inference host (Cloudflare blocks Node's fetch there)
src/lib/imagegen.mjs          image generation/editing: agent instructions, image event reader (pure)
src/lib/blank-image.mjs        all-black PNG detection for refused image generations (pure)
src/lib/mcp.mjs               MCP JSON-RPC handling and the image tool list (pure)
src/lib/report.mjs            diagnosis report for GitHub issues, private data replaced (pure)
src/lib/load-env.mjs          side-effect import for entry points: loads the settings file first
src/lib/log.mjs               timestamped log lines (stdout + VENICE_WEB_LOG_FILE)
src/lib/studio.mjs            image generation on the Studio route: options, request body, response headers (pure)
src/lib/image-catalog.mjs     GET /v1/images/models: models + controls per route, from the validation constants (pure)
src/lib/usage.mjs             GET /v1/usage: pictures generated/edited per usage day, limits, reset, Venice rate-limit headers (pure)
src/lib/emulate.mjs           tool-call emulation: prompt, envelope parser, SSE reader, translation, retry heuristics
src/lib/server.mjs            routing + live chunk translation (reasoning, keepalive) + retry logic
src/lib/cookies.mjs           Chromium cookie decryption (macOS Keychain / Linux secret-tool)
src/lib/browser-signin.mjs    "sign in with a browser window": temp-profile Chromium window, cookie + UA over DevTools
src/lib/lenient-json.mjs      structural JSON reader for broken envelopes (pure)
src/lib/sanitize.mjs          NUL byte scrubbing + lenient JSON control character repair
src/lib/system-prompt.mjs     VENICE_WEB_SYSTEM_PROMPT(_<MODEL>): a system prompt for requests without one (pure)
test/emulate.test.mjs         unit tests (node --test)
test/lenient-json.test.mjs    unit tests for the structural JSON reader
test/fixtures/real-replies.mjs  real broken model replies (anonymised); every shape must keep parsing
test/browser-signin.test.mjs  browser-window sign-in: detection, signed-in check, a real headless Chromium when present
test/curl.test.mjs            curl transport: helpers, TLS flags, and real curl against a local HTTPS server
test/imagegen.test.mjs        image generation/editing: validation, instructions, event reader
test/blank-image.test.mjs      black picture detection on generated PNGs
test/mcp.test.mjs              MCP handling and the image MCP server against a fake proxy
test/skill-venice.test.mjs     the Codex skill's script against a fake proxy (skipped without python)
test/report.test.mjs           nothing private gets into the issue report
test/doctor.test.mjs           doctor advice and menu hints
test/installers.test.mjs       static checks of install.sh / install.ps1
test/sanitize.test.mjs         NUL scrubbing and control character repair
test/system-prompt.test.mjs    VENICE_WEB_SYSTEM_PROMPT and the per-model flag
test/studio.test.mjs          Studio image route: option parsing, request body, headers
test/image-catalog.test.mjs   /v1/images/models: catalogue vs validation, Studio and agent modes, /v1/models contract
test/usage.test.mjs           daily image usage: usage day, reset, report, /v1/usage with a usage file
test/images.test.mjs          image input: data URLs, which images are sent, placement, multipart encoding
test/tool-images.test.mjs     images a tool returned (in the tool message or a user message after it): sent, noted, tool turn kept
test/refused-image.test.mjs   a request Venice refuses for its newest image (in-stream 400/413/415/422) is sent again without it
test/classic.test.mjs         classic route: routes per model, request conversion, stream reader, merged runs, limits
test/files.test.mjs           document input: file parts -> input_file, accepted types, 400s, OpenCode pdf modality
test/preflight.test.mjs       Cloudflare preflight: verdicts, curl arguments, real curl against a local HTTPS server
test/env.test.mjs             settings file parsing/loading, cookie parsing
test/model-filter.test.mjs    model selection: parsing, lists, settings file writer, sync (local and a remote proxy's /v1/models)
test/server-loop.test.mjs     Venice tool-loop detection in collectStream (fake SSE)
test/sync.test.mjs            OpenCode config drift, stale-config hints, sync output, base URL and API key
test/api-key.test.mjs         VENICE_WEB_API_KEY: 401 without the key, Bearer / x-api-key, /health without the account
test/tokens.test.mjs          prompt token estimate: images by pixels not bytes, documents, long text, tool calls
test/log.test.mjs             log levels; log lines keep no conversation text below level full
test/plan.test.mjs            plan from the session token, Pro-only models, doctor notes
test/prompt-too-long.test.mjs  413 userPromptTooLong -> 400 context_length_exceeded; classic windows under the refusal
test/smoke.mjs                end-to-end check against a running proxy
scripts/stress/               multilingual OpenCode stress tasks with their own verification (not in npm test)
scripts/check-system-prompt.mjs  asks every model whether it follows a custom system prompt (live, not in npm test)
scripts/measure-context.mjs   bisects how long a prompt each model reads whole / truncates / refuses (live, not in npm test)
scripts/measure-tool-loops.mjs  how often Venice's own tool loop takes a turn, per effort and tool count (live, not in npm test)
scripts/check-plan-access.mjs  which models the signed-in account really gets: status, code, serving model, Pro-only (live, not in npm test)
scripts/cf-probe.sh           which curl TLS flag sets pass Cloudflare (no cookie sent)
docs/MODELS.md                models, measured limits, routes (user-facing)
docs/IMAGES.md                image generation and editing (user-facing)
docs/REFERENCE.md             how it works, commands, settings, security, limitations
docs/ORCHESTRATOR.md          the opencode-orchestrator skill
docs/PROTOCOL.md              upstream protocol + why tools are emulated + measurements
docs/TROUBLESHOOTING.md       user-facing problem solving
skills/venice/                Codex skill: pictures through the proxy (Python stdlib script, optional, not part of the proxy)
skills/opencode-orchestrator/ Claude Code skill: Claude orchestrates `opencode run` workers (generic, no machine-specific data)
packaging/                    launchd plist / systemd unit templates venice-web-proxy.* (__NODE__ __PROXY__ __LOG__)
```

## Commands

```sh
npm test                       # unit tests, no network
node test/smoke.mjs            # needs a running, signed-in proxy
node src/login.mjs             # refresh cookies (browser must be signed in)
VENICE_WEB_PORT=4000 node src/proxy.mjs
VENICE_WEB_DEBUG=1 node src/proxy.mjs   # writes debug.log with raw model replies
VENICE_WEB_DUMP=/tmp/req.json node src/proxy.mjs
```

## Invariants

1. **Zero runtime dependencies.** `node_modules` must stay empty; `package.json` has no `dependencies`. The system `curl` binary is the transport for the inference host; that is a system tool, not a package. No headless browser.
2. **Only two hosts** may be contacted: `clerk.venice.ai` and `outerface.venice.ai` (`assertDestination`).
3. **Only the `__client` cookie** is sent upstream, never `cf_clearance`.
4. **English** everywhere in code, logs, docs, commit messages.
5. **Node 22+**, ESM, no build step, no TypeScript.
6. Session file stays mode `600`; never commit it.
7. `src/lib/emulate.mjs` stays pure (no I/O) so it is unit-testable.
8. **No conversation text in the log by default.** Anything a person or a model wrote (answers, tool arguments, prompts, the judge's reason, file names) goes into a log line through `excerpt()` or behind `logContent`, never raw or through `preview()`. `VENICE_WEB_LOG_LEVEL=full` turns quotes on; `errors` and `off` silence `log()` (and `off` also `warn()`/`fail()`) in the proxy process only (`setLogLevel()` in proxy.mjs); the other commands keep printing.

## Gotchas that cost real debugging time

* The settings file (`<config dir>/env`) is loaded by `import './lib/load-env.mjs'` as the **first** import of each entry point (proxy, login, sync, doctor, preflight), so config.mjs sees it. Library modules never import it, and a test that spawns an entry point sets `VENICE_WEB_ENV_FILE=''`, or the developer's own settings (an API key, a port) leak into the test.
* `login.mjs --window` opens the user's **own** installed browser with a throwaway `--user-data-dir`, **without** remote debugging: Google refuses "Sign in with Google" in a browser started with `--remote-debugging-port` ("This browser or app may not be secure", seen on Windows 2026-11-29). Once the user closes it (`profileInUse()`: Windows `lockfile` held open, `SingletonLock` elsewhere), the same profile is opened headless with `--remote-debugging-port=0` (port from `DevToolsActivePort`, Node's global `WebSocket`) and the browser decrypts its own cookies; `HeadlessChrome/` becomes `Chrome/` in the user agent. Cookies must be persistent to survive the close; Clerk's `__client`/`__client_uat` are. Clerk sets `__client` before sign-in too: only a `__session*` cookie or a `__client_uat*` other than `0` means signed in (`signedInClient()`). The profile holds the login, so it is always deleted (`finally`, with retries for Windows file locks). This is the user's browsing, not the proxy contacting a new host; the proxy itself still only talks to the two hosts.
* `doctor` checks the login through the running proxy (`/health?check=venice`), not by calling Clerk itself: Clerk rotates `__client` on use, and a second process rotating it would leave the proxy holding a stale cookie. It calls Clerk directly only when no proxy answers.
* `install.sh` is POSIX sh (test with `dash`) and is also run from a pipe (`curl | sh`): questions read `/dev/tty`, never stdin, and the cookie goes to `login.mjs --cookie -` on stdin, never on a command line. It copies itself into the install dir; run from there, "update" clones instead of copying the install dir onto itself.
* `install.ps1` must run on Windows PowerShell 5.1 and through `irm | iex`: ASCII only (5.1 reads a BOM-less file as ANSI), no `exit` (it would close the user's window under `iex`; errors are thrown and caught once in the script's last lines), no `??`/ternary/`&&`, no `"$name:"` in a string (a parse error: write `${name}:`), and native commands go through `Invoke-Node`, which pipes their output to `Out-Host` so a function returns only the exit code. The proxy runs from `start-proxy.ps1` (a restart loop, hidden window, `VENICE_WEB_LOG_FILE` for the log) started by a Startup-folder shortcut, not a scheduled task. README stays short and for non-technical users; details go to docs/.
* OpenCode v2 plugins must `export default { id, setup|effect }` - the v1 "function returning hooks" shape (as used by `magpie-venice-web`) is **not** loaded. Hence this is a proxy, not a plugin.
* The web endpoint ignores OpenAI `tools`; `clientTools` exists (`{name, description, inputSchema}`) but the model prefers Venice's own server tools. Tool calling is therefore emulated through a JSON envelope. Details and measured trade-offs: `docs/PROTOCOL.md` §4.
* OpenCode's Code Mode system prompt says "the tools listed below cannot be called directly" - models read this as "tools are broken" and stop calling them. The proxy therefore filters `execute`/`search` out of the advertised tools and states plainly that the tools *are* called directly.
* Models imitate their own history: if an assistant turn is plain text, the next turn is plain text too. Assistant history is re-serialised into envelope form for that reason.
* Models emit **several** envelopes per message, or prose plus an envelope. `JSON.parse` of the whole text loses the calls - `extractEnvelopes()` exists for this.
* The format reminder appended as the *last user message* is the single biggest reliability lever (`1/4 → 4/4` in testing). A system reminder in the same place is much weaker.
* `response.output_text.delta` carries reasoning too; distinguish via `item.type` of the `output_index`.
* The model also emits *invalid* JSON: raw file content after `"arguments":` with literal line breaks, trailing commas, arguments as a bare string. `parseLoose()` / `repairArguments()` / `salvageCalls()` handle it; keep the repair ladder when touching `extractEnvelopes()`, and keep `test/emulate.test.mjs`'s real capture fixture passing.
* The model also *stops mid-task*: it writes what it is about to do with `tool_calls:[]` after a tool result and the session looks finished. **Never detect this by matching words** (an earlier Turkish/English word list caught 0 of 13 real stops and cannot work in other languages). The envelope's `status` (`continue`/`done`/`ask`) and the judge (`buildJudgeRequest()` / `parseJudgeVerdict()` in emulate.mjs, `askJudge()` in server.mjs) decide; reminders still go as a **user** message (system prompt reminders are ~4x weaker). Re-serialised history must keep its `status`, or the model stops writing it. The judge also catches finished work reported without its result (`missing_result`); that retry is allowed to replace the first answer (`replaceAnswer`), every other retry is not. Measurements: `docs/PROTOCOL.md` §4.7.
* Broken envelopes are repaired by structure (`readLenient()`), never by guessing at the text; calls are checked against the tool's JSON schema (`inspectCalls()`) and sent back to the model when they cannot run. Add every new broken shape to `test/fixtures/real-replies.mjs`.
* The model sometimes answers `{"content":"","tool_calls":[]}`. That becomes an assistant turn with **no parts**, `finish: stop`, no error: the client shows nothing and the session looks frozen. `isEmptyAnswer()` / `shouldRetry()` / `preferAnswer()` / `applyFallback()` in `src/lib/emulate.mjs` exist for exactly this; never forward empty content.
* NUL bytes in the payload make Venice answer `400 String must not contain null bytes` (only when they land in `systemPrompt`, but that is enough to kill a session). `src/lib/sanitize.mjs` scrubs them; do not remove that step, and keep the body-repair before `JSON.parse` (JSON forbids raw control characters in strings).
* Never estimate tokens from `JSON.stringify(messages)`: attachments are base64. `promptTokens()` (emulate.mjs) counts text, images by pixel size (`imageTokens()`), documents by their text, older attachments as placeholders; it feeds `usage.prompt_tokens` and the window check.
* Clerk rotates `__client` on use - always read `set-cookie` and persist.
* `VENICE_WEB_API_KEY` / `VENICE_WEB_API_KEY_FILE` (config.mjs `apiKey`) gate every endpoint in `createServer()` (`keyMatches()`, constant time); a bare `/health` answers without the account. Anything that talks to the proxy (doctor, smoke test, stress runner, sync's `apiKey`) must send the key when it is set.
* `/agents/ad-hoc` runs **Venice's own agent loop** inside one response. Stop every emulated attempt, including the last, at the first native step. `nativeCallReminder()` names the matching client tool. Turn reasoning off after the first loop by default (`VENICE_WEB_LOOP_REASONING=keep` keeps it after one and disables it after two); in emulated mode reasoning is buffered and sent once for the accepted attempt. DeepSeek 1214 Unrestricted looped natively on 5/5 high-effort first attempts with tools vs 0/5 at low (2026-12-27), so its first loop retries without reasoning. Report exhausted loops and failed recovery as errors when no usable answer remains. `docs/PROTOCOL.md` §4.7.
* Images travel as **bytes in the request**, multipart (`request` + `media.<id>`), with an `input_image` part naming the id; nothing is uploaded and no id has to exist upstream. The image parts must sit in the **last** user message (`withImagesLast()`): earlier, the model calls Venice's `view_media` into the envelope and never sees the picture (0/5 vs 5/5). Only the request's images (newest user message that is not a tool output) and those of the tool outputs after it are sent (`attachmentIndexes()`); a user message with an image right after a tool result is tool output (`isToolOutputMessage()`, Codex's `view_image`), written as a `tool_result`, and does not make the turn a user turn. Several tool images are numbered (`planImages()`: `as image #N of M` in each tool result, `imageOrderNote()` on the last message), and past `MAX_IMAGES` the newest tool images are kept, never the oldest. Before, images inside a `role: "tool"` message became `[image]` text and the model described pictures it never saw. `docs/PROTOCOL.md` §2b. When Venice fails the stream with `Upstream error (422)` (or `(400)` for a broken picture) right after a new picture, it refuses that picture on every resend (`isImageRefusal()`: 400/413/415/422, never 5xx); `collectWithoutRefusedImages()` sends the request again without the newest image (`REFUSED_IMAGE_NOTE` in its place, at most two per turn, only before any answer went out). Never alter the picture to get it through.
* Documents travel like images: an OpenAI `file` part becomes `{type:"input_file", media_id, filename}` plus the bytes as `media.<id>`, in the last user message. Venice names the document after the **multipart file name**, so keep sending each file under its own name. Unsupported attachments are an `AttachmentError` (400), never silently dropped. `docs/PROTOCOL.md` §2c.
* Image generation goes through the Studio route (`POST /api/inference/image`, JSON in, bytes out) by default; `src/lib/studio.mjs` builds the body and the per-model limits live in `IMAGE_MODELS`. A new option or limit goes into `image-catalog.mjs` too (`/v1/images/models`); its test checks every listed limit against the validation. The agent route below stays as `VENICE_WEB_IMAGE_ROUTE=agent` and for edits. `docs/PROTOCOL.md` §5c.
* On the agent route, image generation goes through Venice's own agent (`/agents/venice?paidImagesMode=block`), which rewrites prompts and picks models unless told exactly what to call (`generationInstruction()`). Several requests in one tool call come back identical, so `n` is `n` parallel calls. The agent only runs `z-image-turbo`, `chroma` and `wai-illu` of the free image models; it swaps the others silently, so only `IMAGE_MODELS` entries with `agent: true` (checked by a run showing `requests[].model_id` matching) are accepted there. `docs/PROTOCOL.md` §5b.
* Cloudflare blocks Node's own HTTP client on `outerface.venice.ai/api/inference/*` (403 "Attention Required!" HTML). The system curl gets through, but only over HTTP/1.1, with the user agent passed via `-A` (header order matters) and **without** `accept: text/event-stream`. `src/lib/curl.mjs` encodes all three; read `docs/PROTOCOL.md` §1 before changing any of them.
* On Linux the same rule also rejects the stock **OpenSSL** ClientHello (Ubuntu curl: 0/5), while `--tlsv1.3` passed (10/10) until 2026-11-29, when the rule moved and only `--tlsv1.3 --curves X25519:P-256:P-384` passed (Debian curl 7.88.1, 5/5), until 2026-12-02, when only `--tlsv1.3 --curves X25519` passed with a Chrome user agent (`scripts/cf-probe.sh` tries the usual sets); macOS curl passes as is and rejects `--tlsv1.3`. `tlsArgsFor()` picks the flags from `curl --version`. Headers go through a `0600` temp file (`writeHeaderFile()`), never `/dev/fd/3`: Node's extra stdio pipes are sockets and Linux cannot reopen them by path (curl exit 26). `test/curl.test.mjs` runs real curl against a local HTTPS server to keep this covered on CI's Ubuntu.

* **The agent route serves the models marked for it.** `/agents/ad-hoc` answers any `modelId`, but for all but `deepseek-v4-1-flash-uncensored`, `deepseek-v4-1-flash-1214`, `z-ai-glm-5-3-flash` and the credit-billed `deepseek-v4-1-flash-1214-unrestricted` (in the agent model options, answering as itself, checked 2026-12-26) it runs DeepSeek V4.1 Flash Uncensored; only the finished message item's `model_id` tells. Other models use the classic route (`/api/inference/chat`, `src/lib/classic.mjs`), chosen per model by `route` / `routeFor()`. The request is still built agent-shaped and converted at send time (`toClassicRequest()`), so retries and tool emulation stay in one place. Never judge a model by an agent-route run without checking `model_id` / `servingModelId`. `docs/PROTOCOL.md` §2d.
* The agent route **compacts** instead of truncating: once Venice's estimate (characters / 3.2) passes ~77% of the model's context, a `veniceai:compaction` item comes first and, a little further, the model sees only its ~5k-character summary (`context_metadata.total_tokens` drops to ~4.3k). No error, no 413, even past the catalogue context. `window` on the agent models stops OpenCode before that; `collectStream()` sets `state.compacted` and the proxy warns. `classicWindow` is the same model's classic-route limit. `docs/PROTOCOL.md` §2d.
* On 2026-12-20 the classic route **refused** DeepSeek 1017 prompts past ~40k tokens (HTTP 413 `userPromptTooLong`) instead of truncating; `promptTooLongError()` turns it into 400 `context_length_exceeded` so clients compact (the TEE models and, once, Qwen 3.8 27B answer the same way). Its successor 1214 reads 640k there. Re-measure with `scripts/measure-context.mjs` before raising a window.
* The agent route can know a model under **another id** than the catalogue: DeepSeek 1214 runs there as `deepseek-v4-1-flash` (`agentUpstream`, the web app's `/api/inference/workflow/chat/model_options`); asked for as `deepseek-v4-1-flash-1214` it answered with Uncensored. `upstreamId(id, route)` picks the id per route.
* The classic route keeps only the **last** of several user messages in a row; `mergeRuns()` joins them (the request + format reminder would otherwise be just the reminder). It reads ~40k tokens on most models and silently drops the start of longer prompts; `window` in models.mjs is what OpenCode gets as the context limit. It answers images for text-only models with Qwen 3.5 35B (`vision: false` there) and takes documents only as `isFile` text messages (PDFs are extracted through one agent-route call that is dropped once the `veniceai:document_parsing` items are done).

## Changing the model catalogue

`src/lib/models.mjs` is curated around web models included with the account. The `deepseek-v4-1-flash-1214-unrestricted` is a normal Pro-only model (the web catalogue flipped it from `usesCredits: true` on 2026-12-26 to `false` on 2026-12-27). It defaults to the agent route, which serves it as itself; the classic route reads only about 38k tokens of it (`classicWindow`), so a forced classic route advertises 38000. Route variants (`*-classic`) carry `upstream`, the id Venice gets (`upstreamId()`), and a fixed `route`. A new model needs a `route` (agent only if an agent-route run shows its own `model_id`), a measured `window` on the classic route, and `vision` only if `servingModelId` stays the same with an image attached. After editing, rerun `node src/sync.mjs` so OpenCode gets the new list. `configDrift()` and `staleConfigHint()` detect old configs.

## Version pins

`middlefaceVersion` and `clerkVersion` are pinned in `src/lib/config.mjs` to what the current web client sends, and are env-overridable. A sudden run of `400 Invalid request body` normally means Venice changed the schema: capture the real web-app traffic, update the pin, and update `docs/PROTOCOL.md`.

## Testing checklist before a release

1. `npm test`
2. `node src/login.mjs` then `node test/smoke.mjs`
3. `VENICE_WEB_PORT=3457 node src/proxy.mjs` and `node scripts/stress/run.mjs --base-url http://127.0.0.1:3457/v1` (runs real OpenCode sessions with auto-approved permissions in temp dirs)
4. One real OpenCode session: list a directory, read a file, edit it, run a command.
5. Re-run the failing-session scenario from `docs/PROTOCOL.md` §4 (prose-only model first turn) to confirm the retry still rescues it.
6. `./install.sh` on a clean `$HOME` (or `$VENICE_WEB_INSTALL_DIR`) to confirm install/uninstall.
