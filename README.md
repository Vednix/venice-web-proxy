# venice-web-proxy

**Use the AI models of your venice.ai subscription in your favourite apps (Open WebUI, Jan, OpenCode, Codex and anything that talks to the OpenAI API), with the unlimited web chat instead of paid API credits.**

Venice's API is billed separately: a Pro account includes only $1 a month of API use. Chat on the venice.ai **website** is unlimited on Pro. This proxy runs on your computer (or a server), signs in to the website with your own login, and offers its models to your apps as if it were the OpenAI API.

```
Open WebUI, Jan,  ───>  venice-web-proxy  ───>  venice.ai web chat
OpenCode, Codex         (your computer           (your account,
                         or your server)          unlimited models)
```

- 27 free text models (DeepSeek, GLM, Qwen, Gemma, NVIDIA Nemotron and more) and 7 free image models.
- Agents work: tool calls, images and documents (PDF, Word, Excel, text) go through.
- Your Venice password is never stored; the proxy keeps only your login cookie, on your machine.

> This is an unofficial project, not affiliated with Venice.ai. It uses the website's own endpoints, which Venice may change at any time. It continues [CanArslanDev/opencode-venice-web](https://github.com/CanArslanDev/opencode-venice-web) (MIT) as a separate project.

---

## Install

The installers put everything in your own user folders and tell you what they do at each step; [What gets installed and changed](#what-gets-installed-and-changed) lists every file and setting they touch.

### Windows 10 and 11

Open **PowerShell** (Start menu, type `powershell`), paste this line and press Enter:

```powershell
irm https://raw.githubusercontent.com/Vednix/venice-web-proxy/main/install.ps1 | iex
```

No administrator rights are needed (only Windows' own approval to install Node.js, or to open the firewall when other devices will use the proxy). The installer:

1. installs Node.js if it is missing (through `winget`; Windows may ask for approval);
2. checks that Venice can be reached from your internet connection;
3. asks whether only this computer will use the proxy, or other devices too;
4. signs you in to venice.ai, in a browser window that opens for it or with a pasted cookie (see [Signing in](#signing-in));
5. starts the proxy in the background, and asks whether it should start by itself every time you sign in to Windows (a shortcut in your Startup folder; you can turn it off later in the menu);
6. shows the address and key to put into your apps.

Later, open **Venice Web Proxy** from the Start menu to update, sign in again, change settings, choose models, set a system prompt, start or stop the proxy, turn starting with Windows on or off, see the log or uninstall.

### macOS and Linux

> **macOS has not been tested yet.** The installer supports it (launchd service, Keychain cookie reading, the same menu), and everything it does was tested on Windows 11 and Linux, but no one has run it on a Mac so far. If you try it, please [open an issue](https://github.com/Vednix/venice-web-proxy/issues) with how it went.

Open a terminal and run:

```sh
curl -fsSL https://raw.githubusercontent.com/Vednix/venice-web-proxy/main/install.sh | sh
```

You need **Node.js 22 or newer**, `curl` and `git` (macOS: `brew install node`; on Debian/Ubuntu the packaged Node is too old, use [NodeSource](https://github.com/nodesource/distributions)). It asks the same questions as on Windows, and signs you in with a browser window or reads the login from a browser on that computer where you are already signed in to venice.ai (Brave, Chrome, Edge, Chromium). It runs the proxy as a background service (launchd or systemd) and, when OpenCode is installed, adds the models to it. For the menu later (sign in again, models, update, uninstall), type `venice-web-proxy` in a terminal, or run the same install command again.

### A server for other devices (VPS, home server)

Install the proxy once on a server, use it from any computer or phone. The server needs no browser and no desktop.

1. Log in to the server over SSH as a **normal user** (not root), with Node.js 22+, `curl` and `git` installed.
2. Run the macOS/Linux command above and answer:
   - *Who will use the proxy?* **2, other computers too.** It listens on all network interfaces and gets a random API key.
   - *Sign in:* **3, paste the cookie**, the default on a server (see [Signing in](#signing-in)).
   - *Keep the proxy running after you log out?* **Yes.**
3. Open the port in the firewall, ideally only for the devices that use it: `sudo ufw allow from <your IP> to any port 3456 proto tcp`. On a cloud server, also in the provider's firewall.

Venice sits behind Cloudflare. The installer tests the connection without signing in before it changes anything. If it says **BLOCKED**, the probe was refused; on an existing installation, an authenticated chat request is a better check of whether the proxy can serve the account. See [Is my connection blocked?](#is-my-connection-blocked).

The connection between your apps and the server is plain HTTP, so on a network you do not trust, the key and the chats can be read on the way. Put an HTTPS reverse proxy or a VPN in front if that matters to you.

---

## Signing in

The installer asks how to sign in:

- **Sign in with a browser window** (recommended on a PC or Mac). It opens a separate window of Edge, Chrome, Brave or Chromium on venice.ai. Sign in there as usual (Google, e-mail, ...), then **close that window**: the proxy takes the login from it. The window uses a fresh, temporary profile that is deleted afterwards, so your everyday browser is not touched, and the proxy gets a login of its own.
- **Read it from a browser on this computer** (macOS and Linux). Takes the login of a browser where you are already signed in to venice.ai.
- **Paste the login cookie** (servers, or a browser on another computer). Copy it once:

1. On any computer, open **https://venice.ai** in Chrome or Edge and sign in.
2. Press **F12** to open the developer tools and pick the **Network** tab.
3. Press **F5** to reload the page, type `tokens` in the filter box and click the **POST** request to `clerk.venice.ai` named `tokens?…`. The page sends it again every minute or so; if the list stays empty, wait a moment. (Only requests to `clerk.venice.ai` carry the login: the cookie line of other requests has `__client_uat` but no `__client`.)
4. Under **Headers → Request Headers**, right-click the value of **cookie** and choose **Copy value**. It contains `__client=…`. The whole line, `__client=…` alone, or only the value after `=` all work.
5. Paste it into the installer when it asks (it stays hidden). Then copy the value of **user-agent** from the same list and paste that too.

Another place to find it: the **Application** tab → **Storage → Cookies** → `clerk.venice.ai` → the **Value** of `__client`.

The cookie is your login: paste it only into the installer and never share it. It lasts a long time; if you sign out of venice.ai in that browser, it stops working and you sign in again from the menu. Do not copy the proxy's session file between computers: Venice renews the cookie as it is used, and two proxies sharing one sign each other out.

---

## Connect your apps

Every app needs two values, which the installer shows at the end (and the menu shows again):

- **Base URL:** `http://127.0.0.1:3456/v1` on the same computer, or `http://<the proxy computer's IP>:3456/v1` from another device;
- **API key:** the key the installer made, or any text when the proxy is for this computer only.

| App | Where |
| --- | --- |
| **Open WebUI** | Admin Panel → Settings → Connections → OpenAI API → add a connection with the base URL and the key. The models show up in the model picker. |
| **Jan** | Settings → model providers → add an OpenAI-compatible provider with the base URL and the key, then add the models you want, for example `deepseek-v4-1-flash-uncensored`. |
| **OpenCode** (same computer) | The installer adds the `venice-web` provider; restart OpenCode and pick `venice-web/deepseek-v4-1-flash-uncensored`. |
| **OpenCode** (another computer) | Run the command for that computer from [OpenCode on another computer](#opencode-on-another-computer). |
| **Codex** | See [Codex](#codex) below. |
| **Pictures in OpenCode / Codex** | OpenCode gets the image tools (`generate_image`, `edit_image`) with the provider. For Codex, copy the [`skills/venice`](skills/venice) skill into `~/.codex/skills` and ask it to "use Venice" for a picture (or use the image tools, see [docs/IMAGES.md](docs/IMAGES.md#image-generation-and-editing)). |
| **Anything else** | Any OpenAI client or library: `base_url` = the base URL, `api_key` = the key. |

### OpenCode on another computer

When the proxy runs on one computer and OpenCode on another, run this on the OpenCode computer. It installs nothing but OpenCode's settings (every model with its real limits), asks for the proxy's API key and checks that the proxy answers:

- **Windows** (PowerShell):
  ```powershell
  & ([scriptblock]::Create((irm https://raw.githubusercontent.com/Vednix/venice-web-proxy/main/install.ps1))) -ConnectTo http://<proxy computer>:3456/v1
  ```
- **macOS / Linux:**
  ```sh
  curl -fsSL https://raw.githubusercontent.com/Vednix/venice-web-proxy/main/install.sh | sh -s -- --connect http://<proxy computer>:3456/v1
  ```

Run it again after the proxy is updated, so OpenCode learns about new models and limits.

### Codex

In `~/.codex/config.toml`:

```toml
model = "deepseek-v4-1-flash-uncensored"
model_provider = "venice-web"
model_reasoning_effort = "low"   # fewer tool-call hiccups, see docs/REFERENCE.md

[model_providers.venice-web]
name = "Venice web"
base_url = "http://<server>:3456/v1"
env_key = "VENICE_WEB_API_KEY"   # then: set or export VENICE_WEB_API_KEY=<key>
wire_api = "chat"
```

---

## Which model to pick

| For | Model | Reads up to |
| --- | --- | --- |
| Long coding sessions, best overall | `deepseek-v4-1-flash-1214` | ~580k tokens |
| The largest context | `z-ai-glm-5-3-flash` | ~640k tokens |
| Everyday use, fewest refusals (default) | `deepseek-v4-1-flash-uncensored` | ~300k tokens |
| Pictures and screenshots | `qwen3-vl-235b-a22b` | ~40k tokens |
| Quick short tasks | `qwen3-coder-480b-a35b-instruct-turbo` | ~40k tokens |

Most other models read only about 40k tokens (a long conversation gets cut from the start), so for long work stay with the first three. Every model, the measured limits and what "route" means: [docs/MODELS.md](docs/MODELS.md). `deepseek-v4-1-flash-1214` and `z-ai-glm-5-3-flash` are free on Pro in the website's model picker even though Venice's catalogue marks them as billed: watch your credit balance the first time.

Too many models in your app's list? Menu → *Choose which models your apps see*: all of them (the default), only the ones that read long prompts, or a few you pick, for text and image models separately.

Pictures can be generated and edited too: through the OpenAI image routes (Open WebUI: Admin Panel → Settings → Images, engine OpenAI, the same base URL and key), with the image tools OpenCode gets, or with the Codex skill in [`skills/venice`](skills/venice). Models and settings: [docs/IMAGES.md](docs/IMAGES.md).

---

## Updating and uninstalling

- **Windows:** Start menu → **Venice Web Proxy** → *Update* or *Uninstall*.
- **macOS / Linux:** type `venice-web-proxy` (or run the install command again) and pick *Update* or *Uninstall*. Without questions: `--yes`, `--uninstall`, `--status`, `--logs`; `--help` lists everything.

When a new version is out, the menu says so with a `[!]` next to *Update*. Updating keeps your sign-in and settings. If OpenCode runs on another computer, run [its command](#opencode-on-another-computer) there again after an update so it learns about new models and limits.

## What gets installed and changed

Everything goes into your own user folders: no administrator rights are needed (except where noted), nothing is installed system-wide, and uninstalling removes it all.

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| The program | `%LOCALAPPDATA%\venice-web-proxy` | `~/.local/share/venice-web-proxy` | `~/.local/share/venice-web-proxy` |
| Sign-in, settings, log | `%USERPROFILE%\.config\venice-web-proxy` | `~/.config/venice-web-proxy` | `~/.config/venice-web-proxy` |
| Runs in the background through | a shortcut in your Startup folder, only if you said yes | `~/Library/LaunchAgents/venice-web-proxy.plist` | `~/.config/systemd/user/venice-web-proxy.service` |
| Menu | Start menu entry "Venice Web Proxy" | the command `venice-web-proxy` (`~/.local/bin`) | the command `venice-web-proxy` (`~/.local/bin`, or `/usr/local/bin` for root) |

The sign-in folder holds `session.json` (your venice.ai login; on macOS and Linux only your user can read it), `env` (address, port, API key, model choices) and `proxy.log`. By default the log keeps no message text; the menu's *Logs* sets the log level (Standard, Full, Errors only, Off) and deletes the log files.

**What it changes elsewhere**

- **OpenCode**, only if it is installed: in `~/.config/opencode/opencode.json` it adds or updates the `venice-web` provider and the `venice-images` MCP server (the image tools, which run this program's `src/mcp-images.mjs`), and nothing else, except setting OpenCode's default model when you agree to it. Uninstalling takes those entries out again.
- **OpenCode on another computer** (`--connect` / `-ConnectTo`): besides the two OpenCode entries, a copy of the image tools in `~/.local/share/venice-web-proxy-images` (Windows: `%LOCALAPPDATA%\venice-web-proxy-images`), which OpenCode starts when it needs a picture. Remove it by hand together with the two entries if you stop using the proxy.
- **Node.js**, only if it is missing or too old: Windows installs Node.js LTS with `winget` (Windows may ask for approval). On macOS and Linux the installer stops and tells you how to get it. Uninstalling leaves Node.js in place, since other programs may use it.
- **Windows firewall**, only if other devices should reach the proxy: a rule named "Venice Web Proxy (TCP *port*)" (Windows asks for administrator approval). Uninstalling removes it.
- **Linux, on a server:** if you agree, `loginctl enable-linger` keeps your user's services running after you log out.
- **Installs from before the rename** (`opencode-venice-web` folders, service `ai.opencode.venice-web`) are moved to the new names on the next install or update, sign-in and settings included.
- **An older copy on the same port** is stopped and turned off only after you say so; the installer shows which program and which service it is first.

**What it downloads and contacts**

- The installer downloads this repository from GitHub (Windows: the zip; macOS/Linux: `git clone`), and Node.js through `winget` when needed. Nothing else is downloaded, and there are no other dependencies.
- When the menu opens, it asks GitHub (`api.github.com`) for the newest version, to tell you when an update is out; nothing is downloaded until you pick *Update*.
- The proxy itself talks only to `clerk.venice.ai` (login) and `outerface.venice.ai` (models). The image tools and the Codex skill talk only to your proxy.
- Signing in reads only the venice.ai cookie: from a browser window the installer opens with a temporary profile (deleted afterwards), from your browser's cookie store on macOS/Linux (the browser's key is asked from the system keychain), or from what you paste.

## Is my connection blocked?

Venice is behind Cloudflare, which refuses some internet addresses (datacenters and VPNs more often than home connections). The installer checks this first, and *Diagnose a problem* in the menu checks it again. To check a computer without installing anything, on macOS/Linux:

```sh
curl -sS --http1.1 $(curl --version | head -1 | grep -q OpenSSL && echo --tlsv1.3 --curves X25519) \
  -A 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36' \
  -o /dev/null -D - -X POST -H 'content-type: application/json' --data '{}' \
  https://outerface.venice.ai/api/inference/chat | grep -iE '^HTTP/|^cf-mitigated|^content-type'
```

`content-type: application/json` (with HTTP 400, 401 or 403) means the probe reached Venice. HTTP 403 with `text/html`, or a `cf-mitigated` line, means the unauthenticated probe was blocked. If the proxy is already signed in, check whether an actual request also fails before treating the connection as blocked.

## Good to know

- **Unofficial.** The website's endpoints are undocumented; when Venice changes them, the proxy needs an update.
- **Context.** Most models read far less than Venice's catalogue says (see [Which model to pick](#which-model-to-pick)).
- **Tool calls are emulated** through a text format the model is asked to follow. It works well in practice, and the proxy repairs or retries the rare broken answer. With reasoning set to high, the three DeepSeek/GLM Flash models sometimes stumble on tools; `low` avoids it.
- **Fair use.** "Unlimited" is the website's fair use, and Cloudflare's bot checks apply.
- **Not covered:** embeddings, audio, video and the `/responses` API need Venice's official API.
- **Privacy.** The proxy talks only to `clerk.venice.ai` (login) and `outerface.venice.ai` (models), sends what the website would send, and stores nothing but your login and settings (see [What gets installed and changed](#what-gets-installed-and-changed)).

The details: [docs/REFERENCE.md](docs/REFERENCE.md).

## Troubleshooting

- **Something stopped working:** open the menu (Windows: **Venice Web Proxy** in the Start menu; macOS and Linux: `venice-web-proxy`) and pick *Diagnose a problem*. It checks the connection to Venice (a blocked IP), whether the venice.ai login still works (signed out), whether the proxy is running and the API key, and says what to do for each problem it finds. Without the menu: `node ~/.local/share/venice-web-proxy/src/doctor.mjs` (Windows: `node $env:LOCALAPPDATA\venice-web-proxy\src\doctor.mjs`).
- **"refresh the cookies" / HTTP 401:** your login expired; menu → *Sign in again*.
- **"Attention Required!" / HTTP 403:** check whether the refusal came from the menu's unauthenticated probe or from a real request; see [Is my connection blocked?](#is-my-connection-blocked).
- **An app shows old models or limits:** update, then (OpenCode on another computer) run [its command](#opencode-on-another-computer) there again.
- **None of this helps:** after *Diagnose a problem*, answer **y** to "Make a report" and paste it into a [new issue](https://github.com/Vednix/venice-web-proxy/issues/new/choose). The report leaves out your e-mail, IP addresses, keys, cookies, home folder and user name; on Windows it is copied for you.

More: [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

## Documentation

| | |
| --- | --- |
| [docs/MODELS.md](docs/MODELS.md) | every model, measured context and output limits, the two Venice chat routes |
| [docs/IMAGES.md](docs/IMAGES.md) | image generation and editing, per-model options, the OpenCode image tools and the Codex skill |
| [skills/venice](skills/venice) | a Codex skill: "use Venice" for pictures through the proxy |
| [docs/REFERENCE.md](docs/REFERENCE.md) | how it works, commands, all settings, security, limitations |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | problems and fixes |
| [docs/PROTOCOL.md](docs/PROTOCOL.md) | the website's protocol and every measurement behind the choices here |
| [docs/ORCHESTRATOR.md](docs/ORCHESTRATOR.md) | a Claude Code skill that runs OpenCode workers on these models |

## License

[MIT](LICENSE), as the project it continues. Not affiliated with Venice.ai.
