# Reference

How the proxy works, its commands and every setting. For installing and connecting apps, see the [README](../README.md).

## How it works

| Step | Endpoint | Notes |
| --- | --- | --- |
| Session cookie | `venice.ai` cookie jar | long-lived Clerk `__client`, read straight out of the browser |
| Session JWT | `POST clerk.venice.ai/v1/client/sessions/<id>/tokens` | ~60 s lifetime, refreshed by the proxy, single-flight |
| Client attestation | `POST outerface.venice.ai/api/app/user/client_attestation/mint` | short-lived token, cached 5 minutes |
| Inference | `POST outerface.venice.ai/api/inference/chat/agents/ad-hoc` (agent route) or `/api/inference/chat` (classic route) | per model, see [Models](MODELS.md) |
| Tool calls | emulated | the web endpoint does not accept OpenAI `tools` |

The proxy exposes:

| Route | Purpose |
| --- | --- |
| `GET /health` | liveness + signed-in account (without the API key: only whether it is up); `?check=venice` also asks Venice whether the login works and reads the account's plan (`venice.plan`) |
| `GET /v1/models` | the web models enabled on this proxy. Entries add `context_length`, `max_output_tokens`, `capabilities`, `architecture.input_modalities`, `pro_only` and `supported_parameters` to OpenAI's fields. A Free plan omits Pro-only models and requests for them return `403 pro_only_model`. An unreadable plan leaves the catalogue available (Venice has the last word) |
| `POST /v1/chat/completions` | streaming and non-streaming chat, with tool emulation |
| `POST /v1/images/generations`, `/v1/images/edits`, `GET /v1/images/models` | [image generation and editing](IMAGES.md) |
| `GET /v1/usage` | pictures this proxy made today, plus `account` (Venice plan: `plan`, `pro`, `subscription` with `expires_at` and `payment_failed`) and `venice_limits` (what Venice says is left on the account: `chat`, `conversation`, `image`, `inpaint`, `scrape`, each `remaining` and `resets_at`), re-read at the paid period's end, or every five minutes while free, in grace or unknown |
| `POST /reload` | drop cached token/attestation (after re-login) |

Full details, including the exact request/response shapes and the tool-emulation protocol, are in [docs/PROTOCOL.md](PROTOCOL.md).

## Commands

| Command | What it does |
| --- | --- |
| `./install.sh` | macOS/Linux: install, or the menu when it is installed (`--help` for the options) |
| `venice-web-proxy` | macOS/Linux: the menu of an installed copy (the installer adds this command) |
| `install.ps1` | Windows: install, or the menu when it is installed (Start menu: Venice Web Proxy) |
| `./install.sh --connect URL` / `install.ps1 -ConnectTo URL` | OpenCode on this computer, proxy on another: writes the OpenCode provider and the image tools for that proxy (asks for its API key, checks that it answers) and keeps a copy of the image tools in `venice-web-proxy-images` |
| `node src/proxy.mjs` | run the proxy in the foreground |
| `node src/preflight.mjs` | does Cloudflare let this machine reach Venice? (exit 0 ok, 1 blocked, 2 unknown) |
| `node src/login.mjs` | (re)read the browser cookie and store the session (macOS, Linux) |
| `node src/login.mjs --browser brave` | pick a browser explicitly |
| `node src/login.mjs --cookie - --ua "Mozilla/5.0 …"` | sign in with a cookie copied from another browser, pasted on stdin (also `--cookie "__client=…"`) |
| `node src/login.mjs --window [edge\|chrome\|brave\|chromium]` | open a separate browser window with a temporary profile, sign in there; cookie and user agent are taken from it (any OS with a desktop; `VENICE_WEB_BROWSER` names another Chromium browser) |
| `node src/login.mjs --list-browsers` | the browsers `--window` can use, as JSON |
| `node src/log-settings.mjs` | the *Logs* menu: view the end of the log, change the log level, delete the log files (asks; or `--status`, `--level <standard, full, errors or off>`, `--clear`); writes `VENICE_WEB_LOG_LEVEL`. *Delete log files* empties `proxy.log` and deletes `debug.log`, `issue-report.md` and the `VENICE_WEB_DUMP` file. Restart the proxy after a change (the installer menus do) |
| `node src/set-system-prompt.mjs` | the system prompt for apps that send none (asks; or `--all "text"`, `--model ID "text"`, `--model ID --remove`, `--list`); writes `VENICE_WEB_SYSTEM_PROMPT` / `VENICE_WEB_SYSTEM_PROMPT_<MODEL>`. Restart the proxy afterwards (the installer menus do) |
| `node src/choose-models.mjs` | choose which models the apps see (asks; or `--text all\|long\|none\|ids`, `--images all\|none\|ids`, `--list`); writes `VENICE_WEB_MODELS` / `VENICE_WEB_IMAGE_MODELS` into the settings file. Restart the proxy and sync afterwards (the installer menus do) |
| `node src/sync.mjs` | add/update the OpenCode provider from the running proxy's `/v1/models`, whether local or remote. When the proxy is unavailable, use the local model selection until the next sync |
| `node src/sync.mjs --default` | also set `model` and `small_model` |
| `node src/sync.mjs --remove` | remove the provider (and the image tools) again |
| `node src/sync.mjs --no-images` | leave out the image tools (MCP server `venice-images`), which every sync adds otherwise |
| `node src/mcp-images.mjs` | the image tools as an MCP server on stdin/stdout (the apps start it); `--codex-config` prints the Codex `config.toml` section |
| `node src/sync.mjs --base-url <url>` | point OpenCode at a proxy on another machine (kept by later syncs) |
| `node src/sync.mjs --api-key <key>` | the proxy's API key for OpenCode (kept by later syncs) |
| `node src/doctor.mjs` | diagnose node/session/proxy/config |
| `node src/doctor.mjs --report` / `--report-only` | also (or only) print a report for a GitHub issue, private data replaced (`src/lib/report.mjs`); saved as `issue-report.md` in the settings folder |
| `node scripts/check-system-prompt.mjs` | which models follow a custom system prompt, through a running proxy (`--only id,id`, `--runs N`) |
| `npm test` | unit tests (no network) |
| `node test/smoke.mjs` | end-to-end smoke test against a running proxy |

## Installing with an AI agent

The installers ask their questions on the terminal (`/dev/tty`) and the sign-in happens in a browser window, so an agent cannot drive `install.sh`/`install.ps1` unattended; a person answers the prompts and signs in. Everything after the files are in place can be scripted:

1. Put the proxy files where the service will run them (the installer's install dir, or a clone/copy of this repo), with Node 22+ and `curl` available.
2. In the settings file (below), set `VENICE_WEB_API_KEY` (generate one; never print it) and `VENICE_WEB_PORT` if not `3456`. Leave `VENICE_WEB_MODELS` unset for the long-context default, or set it explicitly (`all`, `long`, `none`, ids).
3. Sign in: `node src/login.mjs --window` and let the person sign in in the window that opens. Or, in the person's own terminal, `node src/login.mjs --cookie -` with the cookie pasted on stdin; never ask for a cookie or key in chat.
4. Start the proxy: the installer's service/startup entry, or `node src/proxy.mjs`.
5. `node src/doctor.mjs` until every check passes, then `node src/sync.mjs` on the machine where OpenCode runs (this writes the provider and registers the `venice-images` MCP server), and restart OpenCode.
6. Optional: copy `skills/venice` from this repo into the agent's skills directory (Codex/OpenCode) for the picture script; the MCP from step 5 already covers images inside OpenCode and Codex.

## Configuration

All settings are optional. They come from the environment or from the **settings file** `~/.config/venice-web-proxy/env` (mode `600`), plain `VENICE_WEB_…=value` lines that the proxy, login, sync, doctor and preflight read at start-up. The installer writes `VENICE_WEB_HOST`, `VENICE_WEB_PORT` and `VENICE_WEB_API_KEY` there and keeps any other line you add, for example `VENICE_WEB_REASONING=disabled`. A variable set in the environment wins over the file. Restart the proxy after editing it (menu → *Start, restart or stop the proxy*, or `systemctl --user restart venice-web-proxy`).

| Variable | Default | Purpose |
| --- | --- | --- |
| `VENICE_WEB_CONFIG_DIR` | `~/.config/venice-web-proxy` | session file, settings file and log |
| `VENICE_WEB_ENV_FILE` | `<config dir>/env` | the settings file; empty reads none |
| `VENICE_WEB_LOG_FILE` | none | also append every log line to this file (the Windows launcher sets it to `<config dir>/proxy.log`) |
| `VENICE_WEB_SESSION` | `<config dir>/session.json` | session file path |
| `VENICE_WEB_PORT` | `3456` | proxy port |
| `VENICE_WEB_HOST` | `127.0.0.1` | proxy bind address |
| `VENICE_WEB_API_KEY` | none | key every client must send (`Authorization: Bearer <key>` or `x-api-key`); set it whenever `VENICE_WEB_HOST` is not loopback |
| `VENICE_WEB_API_KEY_FILE` | none | file whose first line is the key (keep it mode `600`); used when `VENICE_WEB_API_KEY` is empty |
| `VENICE_WEB_USER_AGENT` | a current desktop Chrome | user agent for a cookie signed in without `--ua`, and for the preflight before signing in |
| `VENICE_WEB_LOG_LEVEL` | `standard` | what the proxy writes to its log: `standard` (every request as times, models, tool names and sizes, no message text), `full` (also the start of prompts, replies, tool arguments and image prompts, in plain text; for troubleshooting), `errors` (problems and warnings only), `off` (nothing, not even errors; only a crash before it starts can still reach the file). Menu: *Logs*. The first names `VENICE_WEB_LOG=off` and `VENICE_WEB_LOG_CONTENT=1` still work when it is not set |
| `VENICE_WEB_DEBUG` | off | write every raw model reply to `<config dir>/debug.log` (your conversations in full) |
| `VENICE_WEB_DUMP` | off | dump the last translated upstream request |
| `VENICE_WEB_TRANSPORT` | `auto` | client for the inference host: `auto` (curl when installed), `curl`, `fetch` |
| `VENICE_WEB_CURL` | `curl` | curl binary to use |
| `VENICE_WEB_CURL_TLS_ARGS` | auto | extra TLS flags for curl, space separated; auto is `--tlsv1.3 --curves X25519` for an OpenSSL build (Linux) and nothing otherwise, empty sends none |
| `VENICE_WEB_TIMEOUT` | `900000` | per-request upstream timeout (ms) |
| `VENICE_WEB_JUDGE` | on | `0` turns off the judge that checks whether a turn may end |
| `VENICE_WEB_JUDGE_MODEL` | `deepseek-v4-1-flash-uncensored` | model for the judge (empty: the request's own model) |
| `VENICE_WEB_MODELS` | `long` | text models listed in `/v1/models` and written by the sync: unset (the default) lists only the ones that read 100k+ tokens on their route; `all` lists every model, `none` lists none, or ids separated by commas (`long` may be one of them; writing `long` explicitly is the same as the default); hidden models still answer when asked for by name |
| `VENICE_WEB_IMAGE_MODELS` | `all` | image models (generation and editing) listed in `/v1/images/models`: `all`, `none`, or ids |
| `VENICE_WEB_CHAT_ROUTE` | `auto` | chat route: `auto` (each model's own), `classic`, `agent` |
| `VENICE_WEB_IMAGE_ROUTE` | `studio` | image generation route: `studio` (model settings, the default) or `agent` (Venice's agent; edits always use it) |
| `VENICE_WEB_IMAGE_DAILY_LIMIT` / `VENICE_WEB_EDIT_DAILY_LIMIT` | unknown | your plan's daily limits for generated and edited pictures; `GET /v1/usage` then shows what is left ([IMAGES.md](IMAGES.md)) |
| `VENICE_WEB_USAGE_RESET` | `00:00` | when the usage day starts, `HH:MM` UTC |
| `VENICE_WEB_USAGE_FILE` | `<settings folder>/usage.json` | where the daily picture count is kept |
| `VENICE_WEB_REASONING` | follow the request | force the reasoning switch of every chat request: `disabled`, `adaptive`, `enabled` |
| `VENICE_WEB_LOOP_REASONING` | `keep` | Keep the requested reasoning mode after one native tool loop. After a second loop, turn reasoning off for the remaining attempts of this request. Set `off` to turn it off after the first loop. |
| `VENICE_WEB_IMAGE_KEEP_REFUSED` | off | `1` returns black or content-violation pictures as Venice sent them, instead of leaving them out (and answering 400 `content_policy_violation` when none is left) |
| `VENICE_WEB_MCP` | on | `off` keeps the sync from adding the image tools to OpenCode |
| `VENICE_WEB_MCP_BASE_URL` / `VENICE_WEB_MCP_API_KEY` | this machine's proxy / `VENICE_WEB_API_KEY` | the proxy and key the image tools (`src/mcp-images.mjs`) use; the sync writes them into OpenCode's entry |
| `VENICE_WEB_SYSTEM_PROMPT` | none | a system prompt for chat requests that bring none of their own (the app's prompt always wins). `\n` in the value is a line break; `@/path/file.txt` reads the prompt from a file at each request |
| `VENICE_WEB_SYSTEM_PROMPT_<MODEL>` | none | the same for one model, winning over the general one; `<MODEL>` is the id in capitals with every other character as `_`, e.g. `VENICE_WEB_SYSTEM_PROMPT_QWEN3_6_27B` |
| `VENICE_WEB_JUDGE_TIMEOUT` | `45000` | judge timeout (ms); a late judge keeps the reply |
| `VENICE_WEB_MIDDLEFACE` | `0.1.1128` | `x-venice-middleface-version` header |
| `VENICE_WEB_CLERK_VERSION` | pinned | Clerk frontend API version query |
| `VENICE_WEB_PROVIDER_ID` | `venice-web` | the provider id the sync writes into OpenCode |
| `OPENCODE_CONFIG` | `~/.config/opencode/opencode.json` | config file `sync.mjs` patches |

The installers also read these, for testing or unusual setups:

| Variable | Default | Purpose |
| --- | --- | --- |
| `VENICE_WEB_BRANCH` | the branch the installed copy came from, else `main` | install or update from another branch (an install keeps following it until updated with `VENICE_WEB_BRANCH=main`) |
| `VENICE_WEB_REPO` / `VENICE_WEB_REPO_ZIP` | this repository | clone (macOS/Linux) or zip (Windows) to install from; the Windows installer warns while the zip variable is set |
| `VENICE_WEB_INSTALL_DIR` | `~/.local/share/venice-web-proxy` (Windows `%LOCALAPPDATA%\venice-web-proxy`) | where the program goes |
| `VENICE_WEB_TOOLS_DIR` | `~/.local/share/venice-web-proxy-images` (Windows `%LOCALAPPDATA%\venice-web-proxy-images`) | where `--connect` keeps the image tools |

## Security and privacy

- The session file (`~/.config/venice-web-proxy/session.json`, mode `600`) holds your Clerk cookie - treat it like a login token, keep it out of git.
- Only `clerk.venice.ai` and `outerface.venice.ai` are contacted (inference through the system `curl`; its headers go through a private `0600` file that is deleted as soon as curl has read it, so the token never appears in the process list). The Cloudflare preflight sends one empty request to `outerface.venice.ai`, with no cookie.
- The proxy listens on loopback by default. Anything that can reach it can use your Venice account: on another address, use an API key (the installer creates one; the proxy and the doctor warn without it) and open the port only to the computers that use it. Without the key `/health` only says whether the proxy is up, not which account it uses.
- Plain HTTP: on a network you do not trust, the key and the chats can be read on the way. Add HTTPS (a reverse proxy) or a VPN if that matters to you.
- The settings file holds the API key and is mode `600`, like the session file.
- The log (`proxy.log`) keeps times, models, tool names and sizes, not what you or the model wrote (log level *Standard*). Level *Full* (`VENICE_WEB_LOG_LEVEL=full`) adds the start of prompts, replies and tool arguments, and `VENICE_WEB_DEBUG=1` writes whole replies to `debug.log`; both are for troubleshooting only. *Errors only* and *Off* write less or nothing. Logs written by versions before this setting existed may still hold message text: the menu's *Logs* → *Delete log files* empties them.
- No password is stored (unlike password-based proxies). Logging out of venice.ai in the browser invalidates the cookie; `/out` from the browser plus a fresh login fixes it.
- Requests leave your machine exactly as the web app would send them: same user agent, same headers, no extra telemetry.

## Limitations

- **Not the official API.** The web endpoints are undocumented and may change. `middleface` version headers are pinned to what the current web client sends.
- **Reasoning and tool calls.** `reasoning_effort` maps onto Venice's switch: nothing, `none`, `minimal` and `low` turn reasoning off, `medium` is `adaptive`, `high` and anything above it is `enabled`; `VENICE_WEB_REASONING` overrides it for every request. With reasoning on, the agent-route models sometimes call a tool with their own native syntax instead of the JSON envelope; Venice answers that with "Tool not found" inside the response. Measured with Codex-style requests: 11-27% of first attempts with reasoning, 1 step in 389 requests without. The proxy stops such a response at the first native call and asks again without reasoning (89 of 90 expected tool calls came through), but each one costs a few seconds, so for tool-heavy work set the effort to `low` or `VENICE_WEB_REASONING=disabled`. Each answer's `usage.venice_web` says how many attempts the turn took (`attempts`), how many Venice's tool loop cut off (`tool_loops`) and whether the first one was (`first_attempt_loop`); `scripts/measure-tool-loops.mjs` measures the rate per effort and tool count. Details: [docs/PROTOCOL.md §4.7](PROTOCOL.md).
- **Tool calls are emulated.** The web endpoint ignores OpenAI `tools`, so the model answers with a JSON envelope that the proxy turns into `tool_calls`. This is reliable in practice (see [docs/PROTOCOL.md](PROTOCOL.md) for the measured technique) but it is a prompt contract, not a native feature: `tool_choice: required` is advisory, and with tools in the request the answer arrives buffered rather than token-by-token (reasoning still streams live).
- **Sampling controls only on the classic route.** `temperature`, `top_p` and `max_tokens` are applied for classic-route models and ignored on the agent route (`deepseek-v4-1-flash-uncensored`, `deepseek-v4-1-flash-1214`, `z-ai-glm-5-3-flash`).
- **Small context on most models.** The classic route reads about 40k tokens on most models and cuts longer prompts from the start silently; the agent route summarises prompts past ~300k (DeepSeek Uncensored) or ~600k tokens (the other two). See [Models](MODELS.md).
- **Unlimited, not infinite.** Venice's fair-use and Cloudflare bot checks apply. A Cloudflare challenge surfaces as HTTP 401 with a "refresh the cookies" message.
- **Images: what is sent.** The images of your latest message go to the model as images, on every step of the work they start. Images from earlier messages stay in the history as `[image]` and are not sent again. Only pictures inside the request (data URLs, which is what OpenCode sends) are used, up to 10 per message; the proxy never downloads an image from a URL.
- **Documents: what is sent.** OpenAI `file` parts (`{"type":"file","file":{"filename","file_data"}}`, what OpenCode sends for a PDF) of your latest message go to Venice with their bytes, up to 10 per message and 100 MB each, and Venice extracts the text. Accepted: pdf, txt, md, csv, json, xml, rtf, doc, docx, xls, xlsx, ppt, pptx, odt, ods, odp, epub and any `text/*`. Anything else (a zip, a `file_id` reference, a URL) is answered with a 400 that says why, instead of being dropped silently. Files from earlier messages stay in the history as `[file: name]`.
- **Web session, not API route.** Anything that needs the official API surface (embeddings, video, `/responses`) still has to use `api.venice.ai` with an API key. Both can coexist in OpenCode - the installer only *adds* a provider.

### NUL bytes and `400 Invalid request parameters`

Reading a binary file with `grep -a`, `cat` or `tail` puts NUL bytes into a tool result, from there into the stored conversation, and from there into every later request. The web inference endpoint tolerates NUL bytes in most places but rejects them inside `systemPrompt` with `String must not contain null bytes`, which breaks that session for good.

The proxy handles this on its own, so `venice-web` needs no plugin:

* a request body with a raw control byte is repaired before parsing,
* every string in the outgoing payload is scrubbed (NUL becomes a space) and logged.

Installing `--with-nul-plugin` adds a small OpenCode plugin (`packaging/opencode-nul-sanitizer.ts`, copied to `~/.config/opencode/plugins/`) that does the same for **every other provider** you use from OpenCode. It is redundant for `venice-web` but the official Venice API has the same limit, so it is worth having if you switch providers per session. Use `/fix-nuls` style history cleanups as usual.

## Related work

- [`despin/venice-ai-chat-proxy`](https://github.com/despin/venice-ai-chat-proxy) - password login, requires `wreq-js` for Chrome TLS fingerprints.
- [`weizsw/magpie-venice-web`](https://github.com/weizsw/magpie-venice-web) - the same idea as a Magpie plugin. Note that OpenCode v2 no longer loads the v1 plugin hook shape, so it does not drop into OpenCode unchanged.
- [`Parsa-Nasiri/venice-free-ai-chat`](https://github.com/Parsa-Nasiri/venice-free-ai-chat) - anonymous access with per-IP daily caps instead of an account session.
- [`CanArslanDev/opencode-venice-web`](https://github.com/CanArslanDev/opencode-venice-web) - the project this one started from.

This project differs by: no runtime dependencies, cookie-only auth, an explicit tool-emulation protocol with reliability safeguards, models routed and limited by measurement, and an installer for desktops and servers.
