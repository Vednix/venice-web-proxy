# Changelog

## Unreleased

## 0.2.6 - 2026-12-26

- **Stop the native-tool loop from restarting tool turns.** DeepSeek 1214
  Unrestricted with tools and reasoning on looped natively on every
  scripted first attempt at high effort (5/5, against 0/5 at low), and each
  retry replayed its reasoning to the client, so turns looked like they
  kept reconnecting during thinking and exhausted into `502
  venice_tool_loop`. Its tool turns now run without reasoning, the first
  native loop already turns reasoning off for the other agent models
  (`VENICE_WEB_LOOP_REASONING` now defaults to `off`), emulated reasoning
  is buffered and sent once for the accepted attempt, and the anti-native
  wording after a tool result applies on the agent route for every model.

## 0.2.5 - 2026-12-26

- **Long-context text models are the default selection.** With
  `VENICE_WEB_MODELS` unset, `/v1/models` and the sync now list only the
  eight models that read 100k+ tokens on their route (DeepSeek 1214
  Unrestricted included, at its 580k agent window), and the choose-models
  menu marks that option as the default. Set `VENICE_WEB_MODELS=all` (in
  the settings file, or Menu → Choose models → All) to list every text
  model again. Hidden models still answer when asked for by name, and
  image model selection is unchanged.

## 0.2.4 - 2026-12-26

- **DeepSeek 1214 Unrestricted is free on the web catalogue again.** Venice
  flagged it `usesCredits: true` on 2026-12-26 and `false` on 2026-12-27
  (all three web catalogue endpoints; the `pricing` block is the API price).
  The credit opt-in from 0.2.2 is gone: it is a normal Pro-only model,
  listed by default for Pro accounts after the update and a sync, with no
  setting to change. The agent route and the 580000/38000 windows from
  0.2.3 are unchanged.

## 0.2.3 - 2026-12-26

- **DeepSeek 1214 Unrestricted route correction.** The 0.2.2 release put this
  credit-billed model on the classic route with a 38000-token window. Venice's
  agent route also serves this exact ID (it is in the agent model options):
  both synthetic markers survived at 640054 estimated tokens there, against
  38054 on the classic route, where the opening marker was already gone at
  40054. The default route is now agent with a conservative 580000-token
  window (the DeepSeek 1214 value); the classic route keeps its measured
  38000-token `classicWindow`. IDs, aliases, credit opt-in and the Pro gate
  are unchanged, and a forced classic route now advertises 38000.

## 0.2.2 - 2026-12-26

- **DeepSeek V4.1 Flash 1214 Unrestricted.** Add the distinct credit-billed
  model on the classic route. Enable it with
  `VENICE_WEB_ENABLE_1214_UNRESTRICTED=1` on a confirmed Pro account. Existing
  DeepSeek IDs, aliases and defaults are unchanged.
  The configured window is 38000 tokens, based on a 38054-token marker test;
  vision, reasoning and an emulated tool call were verified on the same ID.

## 0.2.1 - 2026-12-25

- **Pro account validation.** Document live checks through the proxy, including
  the model ID reported by Venice and differences observed against Free. Keep
  measured samples separate from published ceilings and historical tests.
- **Venice Role Play vision.** Advertise image input after the classic route
  identified both shapes and colours without switching models.
- **Clearer inference diagnostics.** Label the Cloudflare connectivity check
  as an unauthenticated probe. A block on that probe can coexist with working
  authenticated chat; the account login check is separate.

## 0.2.0 - 2026-12-25

- **Unrestricted display names.** The renamed text and image edit models
  retain their existing API IDs, upstream IDs and aliases. The separately
  billed DeepSeek 1214 Unrestricted variant is not added to the proxy.

- **The model lists follow the account plan.** The proxy re-reads the Venice
  plan at the paid period's end (one read per period), or every five minutes
  while the account is free, in its payment-failure grace period or unknown,
  in the background and on demand. On a free account `/v1/models` and
  `/v1/images/models` hide the Pro-only models, and chat and picture requests
  for one answer `403 pro_only_model` before upstream. OpenCode sync uses the
  running proxy's model list, and the doctor checks the local config against
  the account plan. Paying for Pro or letting it lapse flips the lists at the
  next check. An unreadable plan hides and refuses nothing.

- **Catalogue checked again 2026-12-25.** Nemotron 3 Ultra is gone from
  Venice's catalogue (the old id now answers with Nemotron 3.5 Lightning via
  alias), and `krea-2-turbo` now costs credits, so it leaves the free image
  models. `e2ee-qwen3-8-27b` is back in the catalogue but stays an alias to
  `qwen-3-8-27b` until it is retested.

- **Upstream 403 diagnostics.** Log explicit Cloudflare challenges separately
  from HTML refusals, with the stage, transport and Cloudflare Ray ID where
  available. The diagnostic does not log conversations or response bodies.

- **Context estimates for tool requests.** Include tool schemas, converted
  messages and reminders in `usage.prompt_tokens`. Flag agent compaction in
  `usage.venice_web.compaction_detected`, including on discarded attempts.

- **What a turn cost upstream, and a way to keep reasoning after a tool
  loop.** Every emulated-tools answer carries `usage.venice_web`
  (`attempts`, `tool_loops`, `first_attempt_loop`);
  `scripts/measure-tool-loops.mjs` measures how often Venice's own tool loop
  ("Tool not found") takes a turn per reasoning effort and number of tools.
  `VENICE_WEB_LOOP_REASONING=keep` (default) keeps reasoning on the first
  retry and disables it after a second loop. `off` disables it immediately.
- **Tool recovery.** Guard the last retry too. Report exhausted loops and
  failed requests as errors instead of returning a successful empty answer.
  Preserve structured text results and pair parallel results with tool names.

- **DeepSeek 1214 really runs on the agent route, and the limits are
  measured again.** Venice's agent runs 1214 under the old id
  `deepseek-v4-1-flash`; asked for as `deepseek-v4-1-flash-1214`, it answered
  every time with DeepSeek Uncensored. The proxy now sends the agent id
  there. Every model's context was measured again on 2026-12-20: on the
  classic route DeepSeek 1214 reads ~640k tokens and GLM 5.3 Flash ~680k (the
  ~40k refusal was 1017's), so the classic variants get 600k / 640k windows;
  GLM 5.2 gets a 600k window (it lost the start past 640k), Qwen 3.8 27B 140k,
  Aion 3.0 38k and Aion 3.0 Mini 32k. Run the OpenCode sync to pick them up.

- **The Venice plan is shown, and Pro-only models are marked.** The doctor
  prints the account's plan (and when a renewal payment failed), `GET
  /health?check=venice` and `GET /v1/usage` carry it, and `/v1/usage` adds
  what Venice says is left on the account (`venice_limits`). `/v1/models`
  and `/v1/images/models` mark the models that need Pro (`pro_only`); on a
  free account the doctor lists the ones still selected, and the proxy logs
  a line when one is asked for. Nothing private is read: only the plan
  fields of the account token.

- **Errors say what failed, and only a real sign-out is a `401`.** A
  Cloudflare challenge and a failing or busy Clerk used to come back as
  `401`, which OpenCodex, Codex and other apps show as "the provider
  rejected the configured credentials" although the API key was right. They
  now answer `503` (`cloudflare_challenge`, `clerk_unavailable`) or `429`
  (`clerk_rate_limited`), after one more try 1.5 s later; `401` is kept for
  a wrong API key (`invalid_api_key`) and a login Venice no longer accepts
  (`venice_signed_out`). Each failure writes one log line with the stage,
  status, code and cause (no conversation text).

- **Plain answers are no longer sent twice more.** An answer with
  `"status":"done"` to a new user message was retried twice ("envelope
  without tool calls") on every question that needs no tool, which made
  such answers two to three times slower and changed nothing. The judge
  (a short call without reasoning) now decides, as it does after tool
  results; an answer without a status is still retried.

- **Answers wrapped in a ```json block are unwrapped.** The model now and
  then puts a normal answer inside a `json` code block; apps showed it as
  code. A block around real JSON is kept.

- **Reasoning tokens in `usage`.** `completion_tokens_details.reasoning_tokens`
  carries the estimate, and the reasoning of a retry starts on a new
  paragraph instead of running on from the first attempt's.

- **Model catalogue, 2026-12-20.** Venice replaced DeepSeek V4.1 Flash 1017
  (`deepseek-v4-1-flash`, gone from its catalogue) with DeepSeek V4.1 Flash
  1214: the proxy now lists `deepseek-v4-1-flash-1214` and
  `deepseek-v4-1-flash-1214-classic` (1017's limits until measured). Nemotron
  3 Nano 30B and Gemma 4 Uncensored are gone; Nemotron 3.5 Lightning 30B
  (`nvidia-nemotron-3-5-lightning-30b-a3b`) is new. Old ids keep working
  through `MODEL_ALIASES` (also in `VENICE_WEB_MODELS`); rerun the OpenCode
  sync. A per-model system prompt set for the old DeepSeek id must be set
  again for the new one. Image models are unchanged.

- **Classic route: DeepSeek 1017 prompts past ~40k tokens are refused.** On
  2026-12-20 Venice answered `deepseek-v4-1-flash-classic` prompts past
  about 40k tokens with HTTP 413 `userPromptTooLong` (it read ~540k on
  2026-11-25). The window of `deepseek-v4-1-flash-classic` and
  `z-ai-glm-5-3-flash-classic`, and the classic-route window of the two
  agent models, is now 38000 (GLM not measured yet; rerun the OpenCode sync).
  The proxy answers that refusal as HTTP 400 `context_length_exceeded` with
  "maximum context length is N tokens", which OpenAI clients compact on,
  instead of passing the 413 on. `scripts/measure-context.mjs` bisects how
  much each model reads through a running proxy.

- **Linux: Cloudflare moved its rule again (2026-12-02).** An OpenSSL curl
  now sends `--tlsv1.3 --curves X25519` (one key exchange group); the
  three-group set from 2026-11-29 got the 403 page. Older installs can set
  `VENICE_WEB_CURL_TLS_ARGS=--tlsv1.3 --curves X25519` in the settings file
  and restart. `scripts/cf-probe.sh` tries the usual flag sets without a
  cookie and says which ones pass.

- **Daily image usage.** `GET /v1/usage` reports how many pictures this
  proxy generated and edited in the current usage day, the limits when
  `VENICE_WEB_IMAGE_DAILY_LIMIT` / `VENICE_WEB_EDIT_DAILY_LIMIT` are set,
  what is left and when it resets (`VENICE_WEB_USAGE_RESET`, `HH:MM` UTC,
  default midnight). A 429 from Venice marks that kind as used up until the
  reset; `x-ratelimit-*` headers from Venice are kept. The count is saved
  in `usage.json` and survives a restart. Image answers carry `x-usage-*`
  headers; agents read it through the new MCP tool `image_usage` or the
  Codex skill's `usage` command.

- **The log keeps no conversation text by default, and has a log level.**
  Request lines used to quote the start of each answer, tool arguments
  (file paths, code, commands), the judge's reason and image prompts. They
  now show only lengths (`<- tools: exec(52 characters)`, `text: [532
  characters]`). `VENICE_WEB_LOG_LEVEL` picks what is written: `standard`
  (the default), `full` (with the quotes, for troubleshooting), `errors`
  (problems and warnings only) or `off` (nothing). In both menus, option 9
  is now *Logs*, with *View the last 40 lines*, *Change the log level* and
  *Delete log files* (`src/log-settings.mjs`; the log, `debug.log`, the
  last diagnosis report and a request dump). Choosing *Off* offers to
  delete them all. It warns when older lines still hold message text. The proxy writes its level at
  start-up, and warns while `VENICE_WEB_DEBUG` writes full replies.

- **A picture Venice refuses no longer stops the session.** When Venice
  fails a request with `activity 'agent-node' failed: Upstream error (422)`
  right after a tool added a picture, it does so on every resend, and Codex
  stopped after five tries until `/compact` removed the picture. A broken
  picture does the same with `Upstream error (400)`. The proxy now sends
  the request again without the newest image (at most two per turn, only
  for 400/413/415/422), and the model reads a note that Venice could not
  read it. The picture is left out, never changed.

- **Docs brought up to date.** README: the `[!]` update sign, pictures in
  Open WebUI / OpenCode / Codex, the skill in the docs table. REFERENCE:
  `venice-web-proxy`, the check script, `VENICE_WEB_IMAGE_ROUTE`,
  `VENICE_WEB_PROVIDER_ID` and the installer variables (`VENICE_WEB_BRANCH`
  and co.). TROUBLESHOOTING: a flag test for a Linux-only Cloudflare block,
  `content_policy_violation`, sampling settings work on the classic route,
  bug reports through the diagnosis report. The doctor points to the
  `venice-web-proxy` command and the current menu wording.

- **A report to ask for help.** After *Diagnose a problem* the menus offer
  a report for a GitHub issue (`doctor --report` / `--report-only`):
  version and commit, system, curl and its flags, settings (private values
  only as "set"), every check and the last 40 log lines, with e-mail, IP
  addresses, keys, tokens, cookies, home folder and user name replaced
  (`src/lib/report.mjs`). Windows copies it to the clipboard and opens the
  new-issue page; an issue form asks for it.

- **A Codex skill for pictures (`skills/venice`).** Ask Codex to "use
  Venice": its Python script (standard library only) generates or edits
  through the proxy, saves every picture (`--n 1-4`) in
  `generated-images/` or `--output`, prints the paths, seeds and Markdown
  image lines, and the skill has Codex show them in the chat
  (`view_image`). A refusal comes back as a plain message; the skill never
  rewords a prompt to get past Venice's filter. `VENICE_PROXY_URL` skips
  the saved configuration. `test/skill-venice.test.mjs` runs the script
  against a fake proxy.

- **Pictures in OpenCode and Codex without a skill.** `src/mcp-images.mjs`
  is a dependency-free MCP server (stdio) with `generate_image`,
  `edit_image` and `list_image_models`; pictures are saved in the project
  (`generated-images/` or `output_dir`) and the agent gets the path, or the
  refusal as an error. Every OpenCode sync registers it as the local MCP
  server `venice-images` with the provider's base URL and key
  (`--no-images` / `VENICE_WEB_MCP=off` leave it out, `--remove` takes it
  out); `--codex-config` prints the Codex section.

- **A black picture is an error, not a result.** Venice answers a refused
  or failed generation with HTTP 200 and a black picture; an agent then
  spent a long time working out what happened. The proxy now leaves out
  pictures flagged `is_content_violation` or all black (`isBlankImage()`
  in `src/lib/blank-image.mjs` reads the PNG pixels), and answers HTTP 400
  `content_policy_violation` when none is left. Blurred pictures stay.
  `VENICE_WEB_IMAGE_KEEP_REFUSED=1` keeps the old behaviour.

- **Linux gets past Cloudflare again.** On 2026-11-29 Cloudflare started
  refusing the `--tlsv1.3` curl that passed before (403 "Attention
  Required!" on every chat from a Debian VM whose Windows neighbour still
  worked); `--tlsv1.3 --curves X25519:P-256:P-384` passes (5/5). An OpenSSL
  curl now gets both flags (`OPENSSL_TLS_ARGS` in `src/lib/curl.mjs`);
  `VENICE_WEB_CURL_TLS_ARGS` still replaces them. docs/PROTOCOL.md §1.
- **`e2ee-gpt-oss-120b-p` removed**: Venice answers `modelNotFound` for it
  (2026-11-29). 27 text models.
- **System prompt only where it works.** A model flagged `systemPrompt:
  false` gets no `VENICE_WEB_SYSTEM_PROMPT` and is not offered in *Set a
  system prompt*. None carries the flag: every model followed a custom
  system prompt in the 2026-11-29 check. `scripts/check-system-prompt.mjs`
  runs 3 times per model, shows the answer that ignored the prompt, counts
  failed requests apart and names candidates for the flag.
- **The update sign is `[!]`** (red `!`, yellow text) in the menu line and
  the Version row; a copy installed before versions were recorded says in
  yellow to update once.
- **Sign-in output looks like the rest**: `[ok]` / `[i]` / `[!]` / `[x]`
  lines without timestamps, and the paste instructions on Linux match the
  Windows ones (numbered steps, how many characters arrived).
- **A newer sign-in in the old folder is kept.** When both the old
  (`~/.config/opencode/venice-web`) and the new config folder exist, the
  installers copy the old `session.json` over when it is newer (an old copy
  of the program kept writing there).

- **Set a system prompt from the menu.** Both menus gain *Set a system
  prompt* (Settings, option 6): for every model or one model, or remove
  one; `src/set-system-prompt.mjs` (`venice-web-system-prompt`) does it
  and also takes `--all` / `--model` / `--remove` / `--list`. The options
  after it moved down by one (update is 10, uninstall 11).
- **README: macOS is supported but not tested yet.**

- **A system prompt set in the proxy.** `VENICE_WEB_SYSTEM_PROMPT` (every
  model) and `VENICE_WEB_SYSTEM_PROMPT_<MODEL>` (one model, wins) add a
  system prompt to chat requests that bring none; the app's own prompt
  always wins. `\n` stands for a line break, `@file` reads it from a file.
  `scripts/check-system-prompt.mjs` checks, through a running proxy, which
  models follow a custom system prompt.
- **The model chooser looks like the menus**: section headings, numbered
  options, dimmed hints, `> Choose` prompts and green `[x]` marks.

- **The end of an install stands out.** The last lines are framed like the
  banner, in green ("All done") or yellow (not signed in yet), and name
  where the menu is (Start menu entry, or the `venice-web-proxy` command).
  The Windows installer also colours the diagnosis of an older installed
  copy that still prints the old `ok` / `FAIL` format.

- **One look in every screen, a way back, and a diagnosis that streams.**
  Both installers share the same building blocks: section headings,
  label/value rows (status, connection details), option lines, prompts as
  `> Question [default]:` with yes in green and no in red. The connection
  details, the log, start/restart/stop, the sign-in step and the
  uninstall summary use them instead of their own boxes. Sign in again,
  who can use it, and the model chooser offer `0) Back` (the chooser exits
  with 3 and nothing is written). Doctor prints `[ok]` / `[x]` / `[i]` as
  each check finishes (Windows used to show everything at the end) and
  ends with `process.exitCode` instead of `process.exit()`, which on
  Windows could abort with a libuv assertion (`UV_HANDLE_CLOSING`).

- **Fix (Windows): installing right after an uninstall could lose the new
  install.** When the program folder was still in use, the uninstaller
  scheduled a delete 5 seconds later, which then removed the freshly
  installed folder (sign-in failed with "Cannot find module ...login.mjs").
  The delayed delete now runs only while the folder still carries the
  uninstaller's marker, and an install removes the marker first.

- **The menu says when an update is out, and is grouped.** The installers
  record the commit they installed (`.version` in the program folder; the
  Windows installer now downloads that exact commit), and the menu asks
  GitHub for the newest one when it opens: "[?] a new version is
  available" in yellow, on the status lines and next to *Update*. Options
  are grouped (Use it, Settings, Problems, Maintenance), and the autostart
  option says what it does: "Start it automatically at boot" (Windows:
  "when I sign in to Windows"). An install from a test branch
  (`VENICE_WEB_BRANCH`, now also on Windows) keeps following that branch,
  or main once the branch is gone.

- **The same menu on every system.** Windows and macOS/Linux now list the
  same ten options in the same order: connect your apps, sign in again,
  who can use it, models, *Start, restart or stop the proxy* (one option
  that offers what fits: start when it is stopped, restart or stop when it
  runs), start by itself on/off, update, log, diagnose, uninstall. Both show
  the account, address, whether it runs and whether it starts by itself.
  install.sh asks on a new install whether the proxy should start by itself
  (`--autostart` / `--no-autostart`); off means a systemd unit that is not
  enabled, or on macOS a plist kept outside LaunchAgents.

- **Renamed on disk to venice-web-proxy, with a `venice-web-proxy` command.**
  macOS/Linux: the code moves to `~/.local/share/venice-web-proxy`, the
  service is `venice-web-proxy` (was `ai.opencode.venice-web`), and the
  installer writes a `venice-web-proxy` command (`~/.local/bin`, or
  `/usr/local/bin` for root) that opens the menu. All systems: sign-in,
  settings and log move to `~/.config/venice-web-proxy` (was
  `~/.config/opencode/venice-web`). The next install or update moves an
  existing install, sign-in and settings included, and removes the old
  service; until then the proxy keeps reading the old settings folder.
  "Start or restart the proxy" now says what it did.

- **README: what gets installed and changed.** Every folder, service, setting
  and download the installers touch, per system, and what uninstalling
  removes.

- **install.sh looks like the Windows installer and checks the port.**
  Coloured steps `[1/6]`..`[6/6]`, a highlighted box with what to put into
  the app, a "NEXT STEP" prompt to sign in when that is still missing, and
  a menu that stays open until Quit and shows whether the proxy runs.
  Before the service starts, the installer makes sure nothing else holds
  the port: an older install (for example a system service with the same
  name) used to keep answering there while the new service restarted in a
  loop, and the install looked fine. It now says which program and which
  service hold the port and offers to stop and turn it off, to use another
  port, or to continue; after the start it checks that the answer comes
  from this service. `VENICE_WEB_BRANCH` downloads a branch, for testing
  one before it is merged.

- **Stopping the proxy never hangs.** It used to wait for every open
  connection on SIGTERM, so `systemctl stop` could sit for the full 90 s
  while a client held a stream or a keep-alive connection. It now cuts
  them after 3 s (or at a second signal), and the unit sets
  `TimeoutStopSec=10`. The installer stops an old copy with `--no-block`
  and kills it if it has not quit after 6 s.

- **`/v1/models` says what each model can do.** Besides OpenAI's fields:
  `context_length` is now what the model really reads (was the catalogue
  figure), plus `max_output_tokens`, `capabilities` (tools, reasoning,
  vision, documents), `architecture.input_modalities` and
  `supported_parameters`, in the shape other OpenAI-compatible servers use.

- **Choose which models your apps see.** `VENICE_WEB_MODELS` (text: `all`,
  `long`, `none` or ids) and `VENICE_WEB_IMAGE_MODELS` (`all`, `none` or
  ids) filter `/v1/models`, `/v1/images/models` and the OpenCode provider;
  everything stays listed by default, and a hidden model still answers when
  asked for by name. `src/choose-models.mjs` asks (all / only the models that
  read 100k+ tokens / one by one) and writes the settings file; both
  installer menus offer it and then restart the proxy and sync OpenCode.
  A sync against a proxy on another machine takes that proxy's own list, and
  a default model that was hidden moves to the first one still listed.

- **Stop the proxy from the menu.** Both installer menus gain "Stop the
  proxy" next to "Start or restart the proxy". On Windows it stops the
  launcher loop before node, so nothing restarts it; on Linux it is a plain
  `systemctl --user stop` (the service stays enabled), on macOS a launchd
  bootout (loaded again at the next login).

- **OpenCode on another computer in one line.** `install.sh --connect URL`
  and `install.ps1 -ConnectTo URL` ask for the proxy's API key, check that
  the proxy answers (and that the key is right), and write OpenCode's
  provider from a temporary download; nothing else is installed. The README
  no longer asks anyone to download the repository by hand, and the server
  steps name the right sign-in option.

- **Windows installer, third round.** The install ends with "All done" or a
  highlighted NEXT STEP (sign in now?) instead of just stopping; uninstall
  lists what it removed and ends with "Venice Web Proxy is uninstalled". A
  pasted cookie says how many characters arrived (hidden input shows only
  stars) and refuses a fragment; a cookie line from a venice.ai request
  (which has `__client_uat` but never `__client`) gets its own hint. The log
  is read as UTF-8. Uninstall lists what it removes and keeps and asks
  "Continue?" last; it leaves the install folder first (the Start menu
  shortcut starts in it, which kept the folder from being deleted) and
  deletes a still-busy folder a few seconds later; the window stays open
  afterwards.

- **Diagnose a problem.** `doctor` now asks Venice whether the login still
  works (through the running proxy, `GET /health?check=venice`, or directly
  when none runs), and ends with what to do for each failed check in plain
  words: sign in again, a blocked connection, restart the proxy, the API key.
  Both installer menus call it "Diagnose a problem"; install.sh gains
  "Restart the proxy". OpenCode not being set up is no longer a failure.

- **Windows menu stays open** until "Quit", an error inside it returns to the
  menu, and an install without its settings file (a purge, a half-finished
  uninstall) runs the full installer again. Uninstall retries while Windows
  still holds the files.

- **Sign in with a browser window.** `login.mjs --window [edge|chrome|brave|chromium]`
  opens a separate window of an installed Chromium browser with a temporary
  profile and no remote debugging (Google refuses its sign-in otherwise),
  waits until the user has signed in to venice.ai and closed the window,
  then opens that profile headless and takes the `__client` cookie and the
  real user agent over the DevTools protocol (Node's built-in WebSocket;
  the profile is deleted afterwards). This works
  on Windows, where Chrome's app-bound cookie encryption rules out reading
  the user's own profile, and gives the proxy a Venice session of its own.
  Both installers offer it first; `--list-browsers` prints what was found.

- **Windows installer, second round.** Numbered, coloured steps; the sign-in
  choice (browser window or pasted cookie, and which browser); a question
  whether to start with Windows, with a menu item to turn it on or off; the
  connection details show whether it does.

- **Linux user agent.** Reading the cookie from a browser on Linux now builds
  the user agent from that browser's real version (`--version`) instead of a
  fixed Chrome 131.

- **Windows installer.** `irm …/install.ps1 | iex` installs Node.js LTS with
  winget when it is missing (or older than 22), checks Cloudflare, asks the
  same questions as install.sh, takes the pasted cookie hidden, writes the
  settings file, starts the proxy hidden from a Startup-folder shortcut (a
  restart loop in `start-proxy.ps1`), offers a firewall rule when other
  devices will use it, and adds "Venice Web Proxy" to the Start menu for the
  menu: update, sign in again, settings, details and checks, log, restart,
  uninstall. No administrator rights except Windows' own prompts.
  `VENICE_WEB_LOG_FILE` makes the proxy append its log to a file, for
  launchers that cannot redirect output.

- **README for non-technical users.** Install per system, how to copy the
  login cookie, where to put the address and key in each app, which model to
  pick, updating, the Cloudflare check and short troubleshooting. The
  details moved to docs/MODELS.md, docs/IMAGES.md, docs/REFERENCE.md and
  docs/ORCHESTRATOR.md. test/installers.test.mjs checks both installers
  statically (sh syntax; PowerShell 5.1 rules for install.ps1).

- **Continued as `venice-web-proxy`.** The project moves to
  github.com/Vednix/venice-web-proxy, with no link to the original
  (CanArslanDev/opencode-venice-web). The installer clones
  from there; paths, the service label and the bin names stay the same, so an
  existing install updates in place.

- **Installer for servers.** `install.sh` checks Cloudflare first, asks who
  will use the proxy (this computer, or other computers with an API key),
  signs in from a local browser or from a cookie pasted from another
  computer (hidden input; `--cookie`, `--cookie-file`, `--ua`), offers
  `loginctl enable-linger`, writes `opencode.json` only where OpenCode is
  set up, and ends with the base URL, the key and the firewall note. Run
  again, it shows a menu: update, sign in again, change address/port/key,
  details and checks, log, uninstall (`--status`, `--logs`, `--yes` without
  questions). A failed sign-in no longer aborts the install.

- **Settings file.** `<config dir>/env` (mode 600) holds `VENICE_WEB_*`
  lines that every entry point loads before reading the environment; the
  installer keeps host, port and API key there instead of in the unit file.
  `VENICE_WEB_ENV_FILE` names another file (empty: none).

- **Cloudflare preflight.** `node src/preflight.mjs` (`venice-web-preflight`)
  sends one empty request the way the proxy does, without a cookie, and says
  whether this machine gets through (exit 0), is blocked (1) or could not
  tell (2). The doctor runs it too.

- **Sign-in by hand.** `login.mjs --cookie -` reads the cookie from stdin, and
  the bare cookie value is accepted as well as a Cookie header or a JSON
  export. The default user agent for such a session is a current Windows
  Chrome (`VENICE_WEB_USER_AGENT`).

- **README by setup**: one computer, a server for other computers, Windows,
  how to connect Open WebUI, Jan, OpenCode and Codex, and how to check
  whether a machine is blocked.

- **API key for a proxy other machines can reach.** `VENICE_WEB_API_KEY` (or
  `VENICE_WEB_API_KEY_FILE`, first line of a `600` file) makes every endpoint
  ask for `Authorization: Bearer <key>` or `x-api-key` (constant-time compare,
  401 `invalid_api_key` otherwise); a bare `/health` still answers but without
  the account email. Before, `VENICE_WEB_HOST=0.0.0.0` let anyone on the
  network use the Venice account and read its email. The proxy and the doctor
  warn when the host is not loopback and no key is set. `sync --api-key`
  writes the key into `opencode.json` and later syncs keep it; the smoke test
  and the stress runner send it when the variable is set. README: setting up
  a server without a browser.

- **A series of tool images is numbered, and the newest are kept.** In a
  Codex edit loop (generate vN, `view_image` it, repeat) every picture lands
  in the last user message, so the model saw five images with nothing saying
  which was which; with the Codex dump of a real loop (44 messages, 5 images,
  `deepseek-v4-1-flash-uncensored`) the tool results only said "1
  attachment(s) ... attached". Each tool result now says
  `[attached to the last user message as image #4 of 5]`, and with two or
  more images a note lists them in order: whose each is, the tool call it
  answers, the image file the call named, and which is the newest. Past
  `MAX_IMAGES` (10) the request's images and the **newest** tool images are
  sent and the oldest become `[image]`; before, the first ten were kept and
  every later result was dropped, so a long loop showed the model only old
  pictures. `promptTokens()` counts the same selection (`planImages()`).

- **`reasoning_effort: low` now turns reasoning off**, and
  `VENICE_WEB_REASONING=disabled|adaptive|enabled` forces one mode for every
  chat request. Clients without a `minimal` level (Codex desktop offers
  low / medium / high and up) had no way to turn reasoning off, and with
  reasoning on the agent-route models call tools natively in 11-27% of first
  attempts (1 step in 389 requests without). `medium` stays `adaptive`,
  `high` and every other value `enabled`; effort strings are read
  case-insensitively.

- **Images returned by a tool reach the model.** An image inside a
  `role: "tool"` message (`image_url` parts) used to become `[image]` text, and
  the model, asked for its colour, described a picture it had never seen (1 of
  15 right). It is now sent like the user's own images, on the last user
  message, with `TOOL_IMAGE_NOTE` saying it is the tool's output; the tool
  result says how many were attached. A user message holding an image right
  after a tool result (Codex's `view_image` on chat completions) counts as that
  tool's output: it is written as a `tool_result`, the after-tool reminder is
  used, a reply without a tool call goes to the judge instead of two
  "envelope without tool calls" retries (30 of 30 replies before), and the
  judge reads the real request. After: 45 of 45 colours right, no wasted
  retries, 59 of 60 `exec_command` calls where one was asked (the 60th timed
  out upstream). `IMAGE_NOTE` / `FILE_NOTE` no longer claim there is no tool
  for viewing images.
- **Venice tool loop: native calls come with reasoning.** With
  `reasoning_effort` set (Codex sends one), the model sometimes calls tools
  natively (`exec_command`, `functions.exec_command`, `exec`), Venice answers
  "Tool not found" and the model may end the turn with "my shell tool is
  unavailable"; without reasoning there was 1 native step in 389 requests, with it 11-27% of first attempts had one. The stream
  now stops at the first native step (was the fourth), the retry names the
  call and the client tool it meant (`functions.exec_command` / `exec` →
  `exec_command`, only when one tool fits), every later attempt of that turn
  goes without reasoning, and a judge retry cut off by a loop is retried for
  the loop instead of ending the turn.
  Measured on Codex-style requests (90 per arm, `high` and `medium`): 87 →
  89 expected calls, giving-up replies 1 → 0, a turn with native calls 11.6 s
  → 5.2 s on average. The `low` → `enabled` mapping of `reasoningMode()` is
  unchanged.

- **Token estimate no longer counts base64 as text.** `usage.prompt_tokens`
  and the context-window warning used `countTokens(JSON.stringify(messages))`,
  so one screenshot (a few MB of base64) counted as hundreds of thousands of
  tokens and set off the "prompt past the window" warning. `promptTokens()`
  now counts text and tool calls by their text, images of the latest user
  message by their pixel size (tile estimate, never their bytes), documents by
  their text (or the classic route's extracted text, or a share of a binary
  file's bytes), and older attachments by their `[image]` / `[file: …]`
  placeholder, which is what the proxy sends.

- **`GET /v1/images/models`.** Clients can discover the image models of the
  instance: generation and edit apart, each with id, name, `default`, `nsfw`
  and the controls it really takes on the active route (type, default, limits,
  options). Built from `IMAGE_MODELS` / `EDIT_MODELS` and the validation
  constants (`src/lib/image-catalog.mjs`); with `VENICE_WEB_IMAGE_ROUTE=agent`
  only the agent's models and controls. `/v1/models` is unchanged.
- **NSFW marked on the image models** (`nsfw` in models.mjs, from the
  catalogue's `apiUncensored` / `trainedOnAdultContent`): `chroma`,
  `wai-illu`, `krea-2-turbo`, `lustify-sdxl`, `lustify-v8` and
  `qwen-edit-uncensored`; not `z-image-turbo`, `stable-diffusion-3.5-rev2` or
  `firered-image-edit`. Studio pictures stay blurred unless `safe_mode: false`.
- The prompt limit is now checked on the agent route and on edits too (1500
  characters for both edit models, the catalogue's `promptCharacterLimit`).

- **Classic-route variants of DeepSeek 1017 and GLM 5.3 Flash.**
  `deepseek-v4-1-flash-classic` and `z-ai-glm-5-3-flash-classic` send the same
  model through the classic route (`upstream` in models.mjs; the override
  `VENICE_WEB_CHAT_ROUTE` does not move them): ~540k / ~570k tokens of context
  instead of ~580k / ~640k on the agent route, but `temperature`, `top_p` and
  `max_tokens` work, there is no hidden agent prompt and the first token comes
  sooner. The existing ids keep the agent route. No variant for DeepSeek
  Uncensored (~36k tokens on the classic route). Rerun the sync.

- **Upgrading: rerun the sync.** This version changes the model list, ids,
  context limits and input types that OpenCode reads from its own
  `opencode.json`. Run `./install.sh` again, or `venice-web-sync` (`node
  src/sync.mjs`) on the machine where OpenCode runs, then restart OpenCode.
  Until then OpenCode keeps the old list and lets prompts grow past what the
  models really read. The proxy now warns: at start-up when the local
  `opencode.json` differs from this version (`configDrift()`), and once per
  model on a request with an old id or a prompt past the model's window
  (`staleConfigHint()`), which also covers OpenCode on another machine; the
  doctor checks it too. The sync keeps a `baseURL` that points at another
  machine instead of resetting it to `127.0.0.1`, and takes `--base-url`.

- **Measured limits for the three agent-route models.** The agent route never
  truncates a long prompt and never answers 413: past about 77% of the
  catalogue context (by its own count, characters / 3.2) it first runs a
  `veniceai:compaction` step, and a little further the model sees only a
  ~5k-character summary of the prompt. Largest prompts read whole:
  `deepseek-v4-1-flash-uncensored` 1.24M characters (~300k tokens, catalogue
  524k), `deepseek-v4-1-flash` 2.36M (~550k, catalogue 1M),
  `z-ai-glm-5-3-flash` 2.57M (~600k, catalogue 1M). The sync now gives OpenCode
  those as the context limit (300k / 580k / 640k in the proxy's own token
  count) instead of the catalogue's, and the proxy warns when Venice compacts.
  On the classic route the same models keep the last ~36k / ~550k / ~580k
  tokens; that is `classicWindow`, used when `VENICE_WEB_CHAT_ROUTE=classic`.
  Output: 131072 tokens on both routes (classic: `maxResponseTokens`, honoured
  above it too; DeepSeek Uncensored wrote ~291k on the agent route). The
  classic route ends every stream after 900 seconds with
  `stream_over_activity_timeout`, which the proxy reports as an error.
  PROTOCOL §2d.

- **Every model now really is the model you picked.** The agent route the proxy
  used for all chat runs only `deepseek-v4-1-flash-uncensored`,
  `deepseek-v4-1-flash` and `z-ai-glm-5-3-flash`; for the other 24 models it
  answered with DeepSeek V4.1 Flash Uncensored and said so only in the stream's
  `model_id`. Those models now use the classic chat route
  (`/api/inference/chat`), which serves the model asked for. Tool emulation,
  images, documents, retries and the judge work the same on both. Each model
  has a `route` in `src/lib/models.mjs`; `VENICE_WEB_CHAT_ROUTE=agent|classic`
  forces one. The proxy warns when Venice answers with another model.
  PROTOCOL §2d.
- **Real limits per model.** The classic route reads about 40k tokens on most
  models (150k on `qwen-3-8-27b`, 20k/12k on three TEE models) and drops the
  start of longer prompts silently. The sync now gives OpenCode those limits
  (`window`), so it compacts in time. `temperature`, `top_p` and `max_tokens`
  are honoured on the classic route.
- **Image input only where the model reads it.** On the classic route Venice
  answers an image for a text-only model with Qwen 3.5 35B, so 14 models are
  now `vision: false` (the earlier "all 27 read images" result was DeepSeek on
  every row). PDFs and other documents still work on every model: on the
  classic route the proxy sends their text (extracted by Venice).
- **Judge model is now `deepseek-v4-1-flash-uncensored`**, the model the judge
  measurements really ran on (they asked for Qwen 3.5, which the agent route
  served as DeepSeek).
- **`e2ee-qwen3-8-27b` removed** (HTTP 500 on every classic request); the id
  is an alias of `qwen-3-8-27b`.

- **`deepseek-v4-1-flash-free` is now `deepseek-v4-1-flash-uncensored`**, the id
  Venice uses for it today ("free" was misleading: the model is the uncensored
  DeepSeek V4.1 Flash, not a free tier of `deepseek-v4-1-flash`). The old id is
  still accepted, and `venice-web-sync` moves `model` / `small_model` over to
  the new one. All other ids already match the web catalogue.

- **Document attachments.** OpenAI chat `file` parts (what OpenCode sends for an
  attached PDF) now reach Venice as `input_file` parts with their bytes, under
  their own file name, and Venice reads them server side. pdf, txt, md, csv,
  json, xml, rtf, office and OpenDocument formats and epub are accepted; other
  types, `file_id` references and URLs are a 400 with the reason instead of
  being dropped. Measured: a PDF on all 27 models, .txt/.md on three, and real
  `opencode run -f report.pdf`. The sync now advertises `pdf` input on every
  model; rerun `venice-web-sync`. PROTOCOL §2c.
- **Image input on the models added 2026-11-25**, measured with a test picture
  (all nine answered); they now carry `vision: true`.
- **Image settings.** `/v1/images/generations` now uses the web app's Studio
  route (`/api/inference/image`), which takes the model and its settings
  directly: `seed`, `negative_prompt`, `aspect_ratio`, `resolution`, `steps`,
  `cfg_scale`, `style_preset`, `hide_watermark` (on by default), `safe_mode`,
  `output_format`, `embed_exif`. Settings a model does not take are a 400. New
  free image models on this route: `krea-2-turbo`, `stable-diffusion-3.5-rev2`,
  `lustify-sdxl`, `lustify-v8`. `VENICE_WEB_IMAGE_ROUTE=agent` keeps the old
  agent route. PROTOCOL §5c.
- **Image settings measured per model (2026-11-25).** Seeds go up to
  999999999 (larger ones were refused, so random seeds failed about half the
  time). Sizes are scaled to Venice's limit of 1344 per side and 1.5 MP, which
  makes `krea-2-turbo` at `2K` and wide aspect ratios work. The reported size is
  read from the picture (`chroma` and `lustify-v8` return 1.5x). `steps` is
  refused on `z-image-turbo`, `chroma` and `krea-2-turbo`, which ignore it, and
  prompts longer than the model's limit (1500 to 7500 characters) are a 400.
  README has the per-model table.

- **Catalogue refreshed against the web catalogue (2026-11-25).** Added the free
  (`usesCredits: false`) models that were missing: `zai-org-glm-4.7-app`, `olafangensan-glm-4.7-flash-heretic`,
  `qwen3-coder-480b-a35b-instruct-turbo`, `qwen3-vl-235b-a22b`,
  `nvidia-nemotron-3-ultra-550b-a55b`, `nvidia-nemotron-3-nano-30b-a3b` and
  `venice-uncensored-role-play` (text only until measured with a picture).
  `zai-org-glm-4.6` is gone from the web catalogue and was removed. Output limits
  follow the catalogue (`deepseek-v4-1-flash-uncensored` 131072, Gemma 4 31B 16384).
  Also added `z-ai-glm-5-3-flash` (GLM 5.3 Flash) and `deepseek-v4-1-flash`
  (DeepSeek V4.1 Flash 1017): Pro-only, `usesCredits: false` in the live
  catalogue (re-read from a Pro session on 2026-11-25), and both answer on the
  web endpoint.
  GLM 5.3 (full) stays out, it is pay-per-use in the picker. GLM 5.1 and GLM 5
  are free but marked as being discontinued soon, so they were not added.
  Rerun `venice-web-sync`.

- **Image generation and editing**: `POST /v1/images/generations` and
  `POST /v1/images/edits` in OpenAI's shape, on the free web models
  (`z-image-turbo`, `chroma`, `wai-illu`; edits on `firered-image-edit`,
  `qwen-edit-uncensored`). The prompt is used verbatim, size and model are
  honoured, `n` runs in parallel, edits take multipart or JSON. Nothing is
  uploaded or stored. Verified on macOS and Linux. PROTOCOL §5b; the agent route
  and its events were first mapped by @crisazas in #4.

- **`kimi-k2-5` is gone from the catalogue.** The web catalogue bills it now
  (`usesCredits: true`), and this proxy only lists free models. Rerun
  `venice-web-sync` (or the installer); if OpenCode used it as the default model,
  pick another one.

- **Images.** Attach a screenshot in OpenCode and the model sees it, also on every
  tool step of the task it starts (an OpenCode run read `4719` off a test picture
  and wrote it to a file, on macOS and Linux). The bytes travel with the request
  as multipart; nothing is uploaded or stored. The image has to sit in the last
  user message or the model reaches for Venice's `view_media`, which the client
  cannot run (0/5 before, 5/5 after). The sync marks the 19 measured models with
  image input so OpenCode sends pictures to them. Protocol notes: PROTOCOL §2b;
  the multipart field names come from @crisazas's work in #4.

- **Linux works end to end.** Measured on Ubuntu 24.04 (Brave 157, curl 8.5.0 /
  OpenSSL 3.0.13) next to macOS, with the same account:
  - Sign-in read the cookie with the macOS key derivation (1003 PBKDF2 rounds;
    Chromium uses 1 on Linux) and, before that, died on a variable shadowing bug
    (`Cannot access 'profile' before initialization`). Both v10 (no keyring) and
    v11 (GNOME keyring) cookies now sign in. A cookie that is found but cannot be
    decrypted is reported as such instead of "no venice.ai cookie".
  - curl got its headers from `/dev/fd/3`, which Linux cannot open for Node's
    socket pipes (curl exit 26). They now go through a `0600` file that is
    removed as soon as curl has read it.
  - Cloudflare rejects the stock OpenSSL ClientHello (0/5); with `--tlsv1.3` the
    same request passes (10/10). OpenSSL builds of curl get that flag,
    `VENICE_WEB_CURL_TLS_ARGS` overrides it, and macOS is unchanged.
  - The systemd unit template now has the name `install.sh` looks for.
  Thanks to @crisazas for reporting and diagnosing these (#1, #2, #3).

- `skills/opencode-orchestrator/`: a Claude Code skill that lets Claude plan work,
  hand small tasks to `opencode run` workers and verify every result itself. The
  scripts close stdin (an open pipe made workers hang before the model was called),
  put a hard time limit on every run, check that the installed `opencode` accepts
  every flag used (an unknown flag exits 0 without running), and nudge the same
  session when a promised file did not change. See the README section.
- **Long tasks no longer give up on "Tool not found".** The web endpoint runs
  Venice's own agent loop inside one response: when the model called a tool with
  native function calling, Venice answered "Tool not found" and re-ran it, up to 10
  times, out of sight. The model then reported that its tools were broken and
  stopped without the result; asking again worked because the new turn started
  clean. The proxy now counts those internal steps, stops a response past 3 and
  retries with a reminder that the tools work and go in `tool_calls`. On the two
  tasks that triggered it, 4 of 20 runs ended that way before and 0 of 12 after.
  Format retries and judge checks have separate budgets now, so the last retry is
  always judged. `VENICE_WEB_DEBUG=1` logs every attempt with its step count.
- **A finished task now reports its result.** Long tasks could end with "done, the
  results are in report.md" or "all tests pass" without the numbers or answers the
  user asked for, and the user had to ask "sonucu söyle". The judge had no verdict for
  that and let 9 of 10 such replies through. It now has `missing_result`, which
  retries with a reminder to state the results, and that retry may replace the
  first answer. The tool prompt asks a `done` answer to carry the results. Probe:
  15/15 caught, 3/18 needless retries (all on "compute it into a file" requests).
- Inference requests go through the system `curl`. Cloudflare started blocking
  Node's own HTTP client on the inference route (403 "Attention Required!"), so
  every request failed with "refresh the cookies". curl over HTTP/1.1 with the
  user agent passed via `-A` gets through; `accept: text/event-stream` is no
  longer sent because it triggers the same block. One short-lived curl process
  per request, no browser, still no npm dependency. `VENICE_WEB_TRANSPORT`
  overrides the choice.
- Reasoning deltas now stream live instead of being buffered to the end of the
  reply, and an SSE keepalive comment goes out every 15 s. The client no longer
  sits through minutes of silence while a tool reply is parsed and retried.
- **No more word lists.** The plan detector (`looksLikePlan`) and the failure
  detector (`looksLikeFailure`) matched Turkish and English words; on 29 labelled
  turn endings from real sessions they caught 0 of 13 early stops and could never
  work in other languages. They are gone. Whether a turn may end is now decided by
  structure: the envelope has a required `status` (`continue`/`done`/`ask`), and
  `continue` without a tool call is retried. Every other answer after a tool
  result goes to a judge, a second model call (`qwen3-5-35b-a3b` by default) that
  reads the request, the last tool outputs and the reply. It caught ~87% of the
  real stops, also in German, Japanese and Spanish. Replaying the real stop points,
  the session went on at 18 of 18 (previous build: 15 of 18). Re-serialised
  history keeps its `status`, which took compliance from 8/15 to 15/15.
  `VENICE_WEB_JUDGE`, `VENICE_WEB_JUDGE_MODEL`, `VENICE_WEB_JUDGE_TIMEOUT`.
- **Structural JSON repair.** A new tolerant reader (`src/lib/lenient-json.mjs`)
  closes unclosed call objects, puts keys back into an `arguments` object that
  was closed too early, and tolerates unescaped quotes. All 8 broken shapes seen
  on 2026-11-04 (13 replies, 4 of them lost a tool call) now parse into complete
  calls; they are kept as fixtures in `test/fixtures/real-replies.mjs`. An
  envelope nested inside `content` is unwrapped. A reply that still cannot be
  read is retried instead of shown as raw JSON.
- **Calls are checked before they reach the agent.** Each call is validated
  against the tool's own JSON schema; an unknown tool (`view_media`) or a missing
  required argument (`edit` without `newString`) is sent back to the model with
  the exact problem and the list of available tools.
- DeepSeek's native `｜DSML｜` tool markup and invented `<tool_response>` blocks
  are stripped from answers; complete native `invoke` blocks become tool calls.
- The tool prompt asks for multi-line scripts to be written to a file first
  (OpenCode's shell scanner rejects multi-line quoted commands) and not to ask for
  permission the user already gave.
- `scripts/stress/`: eight self-verifying OpenCode tasks in five languages.
- Invented tool names (`bash`, `cat`, `ls`, ...) are mapped onto the available
  tools instead of failing as unknown.

## 0.1.4 - 2026-10-31

- Stop the session from pausing on a plan. Real session (a long
  multi-step task): after a tool result the model wrote "Şimdi ... arayacağım" with
  `tool_calls:[]` and the session went idle halfway through the task. The proxy now
  detects a reply that only announces the next step (`looksLikePlan`: closing
  sentences, a trailing colon, a numbered next-steps list) and retries it with an
  ACT NOW reminder.
- The retry reminder moved from the system prompt to a trailing **user** message,
  which the model obeys far more reliably (27 of 28 retries turned into tool calls
  in the real session, versus 1 of 5 before).
- New trigger: when the last tool output looks like a failure ("No such file",
  traceback, non-zero exit) and the model answers anyway, it is retried too. This
  came from a stress task where the model assumed a file existed and reported
  success without ever writing it.
- Tool prompt says not to end a turn with a plan.
- Stress suite result after these fixes: 16/16 verified tasks, twice in a row.

## 0.1.3 - 2026-10-31

- Survive the model's sloppy JSON. A real capture showed file content dumped
  straight after `"arguments":` with literal line breaks, which made
  `JSON.parse` fail: the tool calls were dropped and the envelope leaked into the
  visible answer. `extractEnvelopes()` now runs a repair ladder (control
  characters, trailing commas, raw argument blobs), a tolerant `salvageCalls()`
  fallback, and `cleanLeakedEnvelope()` so the leaked text becomes the answer.
  A tool call is no longer lost to invalid JSON.
- Raw argument blobs that are not JSON are wrapped as `{"content": ...}` instead
  of being passed through as an unparseable string.
- The tool prompt asks for escaped arguments (newlines as `\n`, quotes as `\"`).

## 0.1.2 - 2026-10-31

- Never forward a blank assistant turn. The model occasionally answers
  `{"content":"","tool_calls":[]}`; an empty reply is stored as an assistant
  message with no parts at all, so the turn shows nothing and the session looks
  frozen (`finish: stop`, no output, no error).
- An empty reply now triggers its own retry with a targeted reminder, a retry can
  no longer replace a real answer with a blank one (`preferAnswer`), and a last
  resort falls back to the raw text and then to an `(empty reply)` marker so the
  turn is always visible.
- The tool prompt states that `content` must not be empty unless a tool is called.

## 0.1.1 - 2026-10-31

- Scrub NUL bytes out of outgoing requests. The web endpoint answers
  `400 String must not contain null bytes` when one reaches `systemPrompt`, which
  breaks a session permanently; NUL bytes routinely arrive from `grep -a` /
  `cat` / `tail` over binary files. A raw control byte in a request body is now
  repaired before parsing too.
- Optional `--with-nul-plugin`: installs an OpenCode plugin that does the same
  for other providers (the official API has the same limit).

## 0.1.0 - 2026-10-31

Initial release.

- Local OpenAI-compatible proxy for the venice.ai web session (Clerk cookie auth, no password, no API key).
- 20 free web models, exposed as an OpenCode provider.
- Tool-call emulation with reliability safeguards: format reminder, single automatic retry, multi-envelope parsing, history normalisation, Code Mode wrapper filtering.
- `login`, `sync`, `doctor` CLIs, launchd/systemd install, unit + smoke tests.
