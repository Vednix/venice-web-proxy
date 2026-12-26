# Troubleshooting

Work through the list in order; most problems are auth or OpenCode config, not the protocol.

**First step, always:**

```sh
node src/doctor.mjs
tail -40 ~/.config/venice-web-proxy/proxy.log
```

`doctor` checks node, the session file, the running proxy and the OpenCode provider. The log line for every request looks like this - if you see `->` but no `<-`, the upstream call is failing:

```
2026-01-01T00:00:00.000Z -> deepseek-v4-1-flash-uncensored • 4 msgs • 11 tools [edit,glob,…] • stream=true
2026-01-01T00:00:02.000Z   <- tools: read(18 characters)
```

The log keeps no message text at the default log level (*Standard*): tool arguments, answers and image prompts show only their length. To see what the model actually wrote while you look into a problem, pick *Logs* in the menu, then *Change the log level* → *Full* (or add `VENICE_WEB_LOG_LEVEL=full` to the settings file and restart). Lines then read `<- tools: read({"path":"a.txt"})`. Set it back to *Standard* afterwards; the same menu deletes the log files. At *Errors only* or *Off* there is little or nothing to look at when something goes wrong: set *Standard* again before you look into a problem.

**Still stuck?** Open an [issue](https://github.com/Vednix/venice-web-proxy/issues/new/choose) with the diagnosis report: in the menu, *Diagnose a problem*, then answer **y** to "Make a report" (or `node src/doctor.mjs --report-only`). It lists the versions, system, curl, settings (private values only as "set"), every check and the last 40 log lines, with e-mail, IP addresses, keys, cookies, home folder and user name replaced, and is saved as `issue-report.md` in the settings folder. Conversation text in log lines (tool arguments, answers, prompts) is replaced too, but read it before posting.

---

## The model answers but never calls tools

Symptom: the model says things like *"the tools are not available / Tool not found"* although OpenCode listed them.

1. Look at the log: `<- no tools • text: …` means the model ignored the envelope (at log level *Full* the line shows the start of that text).
2. `VENICE_WEB_DEBUG=1` + restart, then read `~/.config/venice-web-proxy/debug.log` - it contains every raw model reply and whether it parsed. It is your conversation in full: remove the setting and delete the file (menu: *Logs* → *Delete log files*) when you are done.
3. If the raw text *is* an envelope and still does not parse, you found a parser bug: the envelope scanner lives in `src/lib/emulate.mjs` (`extractEnvelopes`), with tests in `test/emulate.test.mjs`.
4. If the raw text is prose, the model is not following the contract: switch models (`venice-web/qwen-3-8-27b` and `venice-web/zai-org-glm-5.2` are the most obedient in testing) or tighten `TOOL_PROMPT`.

## `401` / "refresh the cookies" / Cloudflare challenge

The proxy answers each kind of failure with its own status, and writes the cause to its log (`x chat request failed: <status> <code>: ...`):

| status | `error.code` | what happened | what to do |
| --- | --- | --- | --- |
| `401` | `invalid_api_key` | the app sent no API key or the wrong one | copy `VENICE_WEB_API_KEY` into the app again |
| `401` | `venice_signed_out` | Venice or Clerk no longer accept the stored login | sign in again (below) |
| `403` | `credit_model_disabled` / `pro_plan_unconfirmed` | DeepSeek 1214 Unrestricted requires explicit credit opt-in and a confirmed Pro plan | check `VENICE_WEB_ENABLE_1214_UNRESTRICTED` and `/health?check=venice` |
| `503` | `cloudflare_challenge` | An explicit Cloudflare challenge or an HTML 403 from upstream; see the log to distinguish them | if it keeps happening, save the timestamps and Ray IDs for Venice support |

Each matching 403 records one `upstream_block` line with a UTC timestamp, the request stage, transport and `evidence=cf_mitigated_challenge` (explicit header) or `evidence=html_403` (HTML without that header; not proof of a challenge). `cf_ray` holds a validated Cloudflare Ray ID, or `-` when absent or invalid. The line is available in *Standard*, *Errors only* and *Full*. It never includes message text, the response body, URLs, cookies, or request headers.
| `503` / `429` | `clerk_unavailable` / `clerk_rate_limited` | Clerk (Venice's sign-in service) failed or was busy | nothing; try again |

Apps that put their own text on errors (OpenCodex: "The provider rejected the configured credentials" for any `401`) only show the first two as a credentials problem; before 2026-12-20 the proxy answered all four with `401`.

The session cookie is stale, was rotated by a fresh browser login, or Cloudflare decided to challenge your IP.

```sh
node src/login.mjs           # re-read the cookie from the browser
node src/login.mjs --window    # or: sign in again in a separate browser window
launchctl kickstart -k gui/$(id -u)/venice-web-proxy   # macOS: restart the service
systemctl --user restart venice-web-proxy               # Linux
```

If the message says `(fetch)`, the request went through Node's own HTTP client, which Cloudflare blocks on the inference route. Install `curl` (or point `VENICE_WEB_CURL` at one) and leave `VENICE_WEB_TRANSPORT` unset. If it says `(curl)` and fresh cookies do not help, read `docs/PROTOCOL.md` §1: Venice may have changed what its Cloudflare rule looks at. On Linux the proxy already asks an OpenSSL curl for TLS 1.3 with three key-exchange groups (`--tlsv1.3 --curves X25519:P-256:P-384`), which is what gets it past the rule today (TLS 1.3 alone stopped passing on 2026-11-29); if that stops working, find flags that pass with the test under [403 "Attention Required!"](#403-attention-required--the-installer-says-blocked), put them in `VENICE_WEB_CURL_TLS_ARGS="..."` and restart the proxy.

`curl exited with code 26` ("error encountered when reading a file") on Linux means an old copy of the proxy that passed headers over `/dev/fd/3`; update it.

Logging out of venice.ai in the browser invalidates `__client` - sign in again, then rerun the login command.

## Windows: the proxy does not answer

Open **Venice Web Proxy** in the Start menu and pick *Logs*, or read `%USERPROFILE%\.config\venice-web-proxy\proxy.log`. *Start, restart or stop the proxy* in the same menu starts it again or stops it. The proxy starts at sign-in from a shortcut in the Startup folder (Task Manager > Startup apps lists it as `Venice Web Proxy`); if it was disabled there or turned off in the menu (*Stop starting it when I sign in to Windows*), it does not start with Windows. If another device cannot connect, check that Windows Defender Firewall has a `Venice Web Proxy (TCP 3456)` rule (the installer offers to add one).

## `403` "Attention Required!" / the installer says BLOCKED

The installer and the doctor send an inference probe without the Venice login. Cloudflare can refuse that probe, particularly on datacenter or VPN connections. Check it without signing in:

```sh
node src/preflight.mjs       # ok / BLOCKED / unknown; the doctor runs the same check
```

`BLOCKED` means that probe received a block response. On an already signed-in proxy, verify an actual chat request before concluding that inference is blocked: authenticated chat can succeed while the unauthenticated probe returns an HTML 403. The sign-in check is independent of both. `unknown` with a curl error points to a transport or DNS problem. The README's "Is my connection blocked?" has the same check as a plain curl command.

**Blocked on Linux, but Windows or macOS on the same connection works?** Then Cloudflare rejects the Linux curl's TLS handshake, not the IP (it happened on 2026-11-29, when `--tlsv1.3` alone stopped passing, and on 2026-12-02, when only `--curves X25519` kept passing). Until an update, `VENICE_WEB_CURL_TLS_ARGS=--tlsv1.3 --curves X25519` in the settings file and a restart fix it; `scripts/cf-probe.sh` tries the usual flag sets at once. Try flag sets without signing in; `400`/`401`/`403` with `application/json` passes, `403 text/html` is blocked:

```sh
t() { printf '%-48s ' "$*"; curl -sS --http1.1 --max-time 20 -o /dev/null -w '%{http_code} %{content_type}\n' -X POST -H 'content-type: application/json' -H 'Expect:' -A 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36' "$@" --data '{}' https://outerface.venice.ai/api/inference/chat 2>&1; }
t --tlsv1.3 --curves X25519                # the default today (2026-12-02)
t --tlsv1.3 --curves X25519:P-256:P-384    # the default from 2026-11-29 to 2026-12-02
t --tlsv1.3
t
t --tls-max 1.2
t --tlsv1.3 --curves X25519:P-256
```

Put the flags that pass into `VENICE_WEB_CURL_TLS_ARGS` in the settings file, restart the proxy, and open an issue so the default can change.

## `no usable session yet` right after install

On a server, or with a browser the login cannot read (Windows, Firefox, Safari), run the installer again and pick "Sign in again", then "paste the cookie". It explains where to copy it from. By hand:

```sh
node src/login.mjs --cookie - --ua "Mozilla/5.0 (…) Chrome/… Safari/537.36"   # paste, Enter, Ctrl-D (Windows: Ctrl+Z, Enter)
```

On a desktop, sign in at venice.ai in a supported browser first, then:

```sh
node src/login.mjs --browser brave
# or, when your browser is not supported:
# copy the `__client` value (or the whole Cookie header) from a clerk.venice.ai request
node src/login.mjs --cookie "__client=…" --ua "Mozilla/5.0 (…) Chrome/… Safari/537.36"
```

The `--ua` must look like the browser that owns the cookie; generic user agents can trigger Cloudflare.

## After an update: old models, old limits, "out of date" warning

OpenCode keeps the model list and limits that the last sync wrote into its `opencode.json`. The proxy logs `OpenCode config … is out of date` at start-up, or `OpenCode asked for the old id …` / `a ~N-token prompt for …, which reads about …` on a request, when that config is from an older version. Run the sync where OpenCode runs and restart OpenCode:

```sh
node src/sync.mjs            # or venice-web-sync; ./install.sh does it too
node src/doctor.mjs          # "opencode provider matches this version"
```

A base URL pointing at another machine is kept; `--base-url <url>` sets it.

## Model missing from `/models` in OpenCode

```sh
node src/sync.mjs            # rewrite the provider entry
```

Then check `~/.config/opencode/opencode.json` contains `provider.venice-web` with `options.baseURL` pointing at your port. If you run OpenCode with a project-level `opencode.json`, run `sync --config ./opencode.json` too.

## A model stopped answering after Venice Pro ended

About two thirds of the models here are Pro-only on Venice. The proxy follows the account plan on its own: it re-reads the plan at the paid period's end (or every five minutes while the account is free, in its payment-failure grace period, or unreadable), hides the Pro-only models from `/v1/models` and `/v1/images/models` on a free account, and refuses a chat or picture request for one with `403` code `pro_only_model`. Paying for Pro, or letting it lapse, flips the lists at the next check — no restart and no menu choices needed. A free account keeps `deepseek-v4-1-flash-uncensored` on the agent route, `olafangensan-glm-4.7-flash-heretic`, `qwen3-coder-480b-a35b-instruct-turbo`, `venice-uncensored-1-2` and `nvidia-nemotron-3-5-lightning-30b-a3b` on the classic route, `z-image-turbo` for pictures and both edit models (see the per-model table in [MODELS.md](MODELS.md)). The doctor shows the plan (`Venice plan: …`) and, on a free account, which of the locally listed models need Pro. After a failed renewal Venice keeps Pro for a grace period: the doctor says so, and the proxy logs a line when the plan changes.

## Port already in use

The installer checks the port before it starts the service, and on Linux
says which program holds it and which service started it (a system service,
another user's service, or a plain process). It offers to stop and turn off
that service, to pick another port, or to continue. The usual cause is an
older install, for example one set up as a **system** service
(`/etc/systemd/system/...`): it keeps answering on the port while the new
user service restarts in a loop.

By hand:

```sh
ss -ltnp | grep :3456                       # or: lsof -nP -iTCP:3456 -sTCP:LISTEN
systemctl list-units --all | grep -i venice          # system services
systemctl --user list-units --all | grep -i venice   # this user's services
sudo systemctl disable --now <unit>.service          # turn an old system service off
VENICE_WEB_PORT=4000 node src/proxy.mjs              # or use another port
```

Remember to rerun `sync` after changing the port, or set `VENICE_WEB_PORT` for both the service and `sync`.

## Streaming feels "chunky"

Expected: with tool emulation the whole message is buffered, parsed, and then replayed. Non-tool requests could stream live - a small change in `openaiChunks` - but then a half-written envelope would flash in the UI first.

## Service problems

macOS:

```sh
launchctl list | grep venice-web
launchctl kickstart -k gui/$(id -u)/venice-web-proxy
tail -f ~/.config/venice-web-proxy/proxy.log
launchctl bootout gui/$(id -u)/venice-web-proxy     # stop
```

Linux:

```sh
systemctl --user status venice-web-proxy
systemctl --user restart venice-web-proxy
journalctl --user -u venice-web-proxy -f
```

## A turn produces no output and the session looks frozen

Symptom: the assistant message ends with nothing in it (`content: []`, `finish: stop`,
no error), so the client shows no answer and the session appears to stop. Asking
`cevap?` may produce another blank turn.

Cause: the model sometimes replies with an empty envelope,
`{"content":"","tool_calls":[]}`. Forwarded as-is, that is an assistant turn with
no parts at all.

The proxy handles it (0 blank turns over a 24-turn reproduction):

* an empty reply is detected and retried with a reminder that says the content was
  empty (`empty reply, retrying...` in the log),
* a retry may only replace the first answer when it is actually better
  (`preferAnswer`), so a blank retry cannot overwrite a good reply,
* if everything is blank, the raw text is used and then an `(empty reply)` marker,
  so the turn is never invisible.

If you still see it, check the log for the reason and open an issue with the raw
reply (`VENICE_WEB_DEBUG=1`, then `debug.log`).

## The session stops mid-task

Symptom: the assistant says what it is about to do (in any language) or lists the
remaining steps, and the turn ends with `tool_calls: []`, so the session looks
finished while half the work is open.

The proxy decides this without reading the words. The envelope carries a `status`;
`continue` without a tool call is retried at once. Any other answer that follows a
tool result is checked by the judge, a second model call that reads the request,
the last tool outputs and the reply. If it says the turn stopped early or skipped a
failed tool output, the reply is retried with a reminder sent as a *user* message.
Watch it in the log:

```
  ~ judge: stopped_early (promises to run the tests but calls no tool)
  ~ judge: stopped early, retrying...
  ~ retry improved the reply
  <- tools: shell(...)
```

A long task that ends with "the tools are not responding / Tool not found" while the
earlier tool calls clearly worked is Venice's own agent loop: the model called a tool
with native function calling, Venice could not run it and fed back "Tool not found".
The proxy stops such a response after 3 internal steps and asks again:

```
  ~ venice tool loop stopped after 4 steps (native calls: bash, read)
  ~ venice tool loop, retrying...
```

`VENICE_WEB_DEBUG=1` writes every attempt, its step count and the native call names
to `debug.log`.

The same judge catches the opposite slip: the work is done but the answer only says
so ("tamamlandı", "results are in report.md") without the values you asked for. That
is `missing_result`, retried with a reminder to state the results:

```
  ~ judge: missing_result (says the report was written but never states the top region)
  ~ judge: result missing, retrying...
  ~ retry improved the reply
```

`VENICE_WEB_JUDGE_MODEL` picks the judge model (default `qwen3-5-35b-a3b`),
`VENICE_WEB_JUDGE=0` turns it off. A judge that fails or times out never blocks a
reply. If the session still stops, ask for the next step explicitly and open an
issue with the raw reply (`VENICE_WEB_DEBUG=1`, then `debug.log`).

## Raw JSON or `｜DSML｜` tags in an answer, or `Invalid arguments for tool`

The model's envelope was malformed: an unclosed object, an `arguments` object closed
too early, or DeepSeek's native tool markup. The proxy repairs these by structure
(see docs/PROTOCOL.md §4.6), checks every call against the tool's schema, and
retries when a call names an unknown tool or misses a required argument
(`invalid tool call (...)` / `unreadable envelope` in the log). If a new shape
slips through, capture it with `VENICE_WEB_DEBUG=1` and add it to
`test/fixtures/real-replies.mjs`.

## `400 String must not contain null bytes`

A NUL byte (`\x00`) reached the request. It usually comes from reading a binary file: `grep -a`, `cat` or `tail` on a `.db`, `.pyc`, binary or app bundle puts NUL bytes into a tool result, they land in the stored session, and every later request of that session carries them.

The web endpoint tolerates NUL bytes in messages and tool results but rejects them in the system prompt, where the message is:

```
String must not contain null bytes   (path: ["systemPrompt","instructions"])
```

The proxy already fixes this for you:

* it repairs a request body that contains a raw control byte before parsing it, and
* it replaces NUL bytes in the outgoing payload, logging `scrubbed N NUL byte(s)`.

So a NUL byte in the session is harmless for `venice-web`. For **other** providers, install the plugin once:

```sh
./install.sh --with-nul-plugin
# or: cp packaging/opencode-nul-sanitizer.ts ~/.config/opencode/plugins/
```

To keep the tool output clean in the first place:

```sh
grep -a "pattern" file | tr -d '\000'
strings -a file | grep "pattern"
tail -5 file | tr -d '\000'
```

## `400 Invalid request body` from Venice

The web client shipped a new schema. Try:

```sh
VENICE_WEB_MIDDLEFACE=0.1.9999 node src/proxy.mjs      # bump the version header
VENICE_WEB_CLERK_VERSION='?__clerk_api_version=2026-01-01&_clerk_js_version=7.0.0' node src/proxy.mjs
```

The error body names the offending field/path; compare it with `docs/PROTOCOL.md` §2.

## `temperature`/`top_p`/`max_tokens` are ignored

Only on the agent route (`deepseek-v4-1-flash-uncensored`, `deepseek-v4-1-flash-1214`, `z-ai-glm-5-3-flash`): Venice's agent ignores them. The classic-route models honour them, including `deepseek-v4-1-flash-1214-classic` and `z-ai-glm-5-3-flash-classic`, the same models on the classic route ([MODELS.md](MODELS.md)).

## `Upstream error (422)` or `(400)` after the app opened a picture

`activity 'agent-node' failed: Upstream error (422)` (no reason given) or `Upstream error (400): An image or video URL did not return that kind of media.` comes from Venice: it will not or cannot read a picture in the request (a refused picture, or a broken file), and it fails again every time the same request comes. The proxy now sends the request once more without the newest picture and tells the model that Venice refused it, so the session goes on. The log shows `Venice refused the request ... without the newest image`. If it still stops, the picture is still in the conversation: run `/compact` in Codex (or start a new chat) so it is no longer sent.

## A picture comes back as `400 content_policy_violation`

Venice did not draw it: its filter refused the prompt, or the generation failed. Venice answers both with HTTP 200 and a black picture; the proxy turns that into this error so apps and agents see it at once ([IMAGES.md](IMAGES.md)). Try again once (a passing failure), or change the prompt. `VENICE_WEB_IMAGE_KEEP_REFUSED=1` returns the black picture instead.

## Uninstall

Menu → *Uninstall* (Windows: Start menu → Venice Web Proxy; macOS/Linux: `venice-web-proxy`), or:

```sh
./install.sh --uninstall          # keeps your session file
./install.sh --uninstall --purge   # removes the session too
```

## Reporting a bug

Open an [issue](https://github.com/Vednix/venice-web-proxy/issues/new/choose) with the diagnosis report (menu → *Diagnose a problem* → "Make a report", or `node src/doctor.mjs --report-only`): it holds the platform, versions, settings, checks and the end of the log with private data replaced. For a request that fails, a `VENICE_WEB_DUMP=/tmp/req.json` dump helps too, after you remove anything private from it. Never paste `session.json` or your cookie: they are your login.
