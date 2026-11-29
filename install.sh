#!/bin/sh
# opencode-venice-web installer: run it again later for a menu.
# `./install.sh --help` lists the options.
set -eu

REPO_URL="${VENICE_WEB_REPO:-https://github.com/Vednix/venice-web-proxy.git}"
LABEL="ai.opencode.venice-web"

XDG_CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
INSTALL_DIR="${VENICE_WEB_INSTALL_DIR:-$HOME/.local/share/opencode-venice-web}"
CONFIG_DIR="${VENICE_WEB_CONFIG_DIR:-$XDG_CONFIG/opencode/venice-web}"
CONFIG_FILE="${OPENCODE_CONFIG:-$XDG_CONFIG/opencode/opencode.json}"
PLUGIN_DIR="$XDG_CONFIG/opencode/plugins"
ENV_FILE="$CONFIG_DIR/env"
SESSION_FILE="${VENICE_WEB_SESSION:-$CONFIG_DIR/session.json}"
LOG_FILE="$CONFIG_DIR/proxy.log"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UNIT="$XDG_CONFIG/systemd/user/$LABEL.service"

usage() {
  cat <<EOF
opencode-venice-web installer

  ./install.sh                   install (asks a few questions on a terminal);
                                 run again for a menu: update, sign in again,
                                 change address/port/key, status, logs, uninstall

Who can reach the proxy
  --host ADDR        listen address: 127.0.0.1 (default, this computer only)
                     or 0.0.0.0 (every network interface)
  --public           same as --host 0.0.0.0 (an API key is created)
  --port N           port (default 3456)
  --api-key auto     create a key, or keep the current one (default when the
                     address is not 127.0.0.1)
  --api-key none     no key (anyone who reaches the port uses your account)
  --api-key KEY      use this key (shows up in your shell history)

Sign in to venice.ai
  --login            sign in again, even when a session exists
  --cookie VALUE     the venice.ai cookie (__client=...) copied from a browser
                     on another computer; on a terminal the installer asks
                     for it instead, without echoing it
  --cookie-file F    read the cookie from the first line of F
  --ua "UA"          that browser's User-Agent (recommended with --cookie)

OpenCode here, proxy on another computer (installs nothing else)
  --connect URL      write OpenCode's venice-web provider for the proxy at URL
                     (http://SERVER:3456/v1); asks for its API key, or --api-key

Other
  --skip-check       install even if Cloudflare blocks this machine
  --sync / --no-sync write (or not) the provider into opencode.json
                     (default: only when OpenCode is installed here)
  --default          also make the web model OpenCode's default
  --no-service       no launchd/systemd background service
  --linger           Linux: keep the service running while you are logged
                     out (needed on a server; asked on a terminal)
  --no-linger        do not ask about it
  --with-nul-plugin  also install the OpenCode NUL byte plugin (only for
                     OTHER providers; the proxy scrubs NUL bytes itself)
  -y, --yes          no questions; use the flags and the defaults
  --status           show the connection details and run the checks
  --logs             show the end of the proxy log
  --uninstall        remove code, service and the provider entry
  --uninstall --purge   ... and the session, the settings and the log

  curl -fsSL https://raw.githubusercontent.com/Vednix/venice-web-proxy/main/install.sh | sh

Environment: VENICE_WEB_INSTALL_DIR (code, default $HOME/.local/share/opencode-venice-web),
VENICE_WEB_CONFIG_DIR (session, settings, log), OPENCODE_CONFIG, VENICE_WEB_REPO.
EOF
}

# ------------------------------------------------------------------- options

ACTION=install
SERVICE=1
SYNC=auto
NUL_PLUGIN=0
FORCE_LOGIN=0
DEFAULT=0
PURGE=0
YES=0
LINGER=ask
SKIP_CHECK=0
OPT_HOST=""
OPT_PORT=""
OPT_KEY=""
OPT_COOKIE=""
OPT_UA=""
OPT_CONNECT=""
ARGC=$#

say() { printf '%s\n' "$@"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --*=*) name=${1%%=*}; value=${1#*=}; shift; set -- "$name" "$value" "$@"; continue ;;
  esac
  case "$1" in
    --host|--port|--api-key|--cookie|--cookie-file|--ua|--connect)
      [ $# -ge 2 ] || die "$1 needs a value"
      case "$1" in
        --host) OPT_HOST=$2 ;;
        --port) OPT_PORT=$2 ;;
        --api-key) OPT_KEY=$2 ;;
        --cookie) OPT_COOKIE=$2 ;;
        --cookie-file) [ -r "$2" ] || die "cannot read $2"; OPT_COOKIE=$(sed -n 1p "$2") ;;
        --ua) OPT_UA=$2 ;;
        --connect) ACTION=connect; OPT_CONNECT=$2 ;;
      esac
      shift ;;
    --public) OPT_HOST=0.0.0.0 ;;
    --login) FORCE_LOGIN=1 ;;
    --skip-check) SKIP_CHECK=1 ;;
    --sync) SYNC=1 ;;
    --no-sync) SYNC=0 ;;
    --default) DEFAULT=1 ;;
    --no-service) SERVICE=0 ;;
    --linger) LINGER=1 ;;
    --no-linger) LINGER=0 ;;
    --with-nul-plugin) NUL_PLUGIN=1 ;;
    -y|--yes) YES=1 ;;
    --status) ACTION=status ;;
    --logs) ACTION=logs ;;
    --uninstall) ACTION=uninstall ;;
    --purge) PURGE=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
  shift
done

# Questions go to the terminal even when the script itself comes from `curl | sh`.
TTY=0
if [ "$YES" = 0 ] && [ -t 1 ] && (: </dev/tty) 2>/dev/null; then TTY=1; fi

ask() { # ask "prompt" default -> REPLY
  printf '%s' "$1" >/dev/tty
  IFS= read -r REPLY </dev/tty || REPLY=""
  [ -n "$REPLY" ] || REPLY=${2-}
}
yesno() { # yesno "prompt" y|n
  ask "$1" "$2"
  case "$REPLY" in [Yy]*) return 0 ;; *) return 1 ;; esac
}
ask_secret() { # no echo while pasting
  printf '%s' "$1" >/dev/tty
  trap 'stty echo </dev/tty 2>/dev/null; exit 130' INT TERM
  stty -echo </dev/tty 2>/dev/null || true
  IFS= read -r REPLY </dev/tty || REPLY=""
  stty echo </dev/tty 2>/dev/null || true
  trap - INT TERM
  printf '\n' >/dev/tty
}

is_loopback() { case "$1" in 127.*|localhost|::1|'[::1]') return 0 ;; *) return 1 ;; esac; }
is_macos() { [ "$(uname -s)" = "Darwin" ] && have launchctl; }

# ------------------------------------------------------------------- settings file

env_get() { # the last value of a key in the settings file, quotes removed
  [ -f "$ENV_FILE" ] || return 0
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

ENV_HEADER1="# opencode-venice-web settings, read by the proxy at start-up."
ENV_HEADER2="# install.sh rewrites the HOST/PORT/API_KEY lines; other VENICE_WEB_* lines are kept."

write_settings() { # write_settings host port key
  mkdir -p "$CONFIG_DIR"
  tmp="$ENV_FILE.tmp.$$"
  (
    umask 077
    {
      say "$ENV_HEADER1" "$ENV_HEADER2"
      if [ -f "$ENV_FILE" ]; then
        grep -v -x -F -e "$ENV_HEADER1" -e "$ENV_HEADER2" "$ENV_FILE" | grep -v -E '^(VENICE_WEB_HOST|VENICE_WEB_PORT|VENICE_WEB_API_KEY)=' || true
      fi
      say "VENICE_WEB_HOST=$1" "VENICE_WEB_PORT=$2"
      if [ -n "$3" ]; then say "VENICE_WEB_API_KEY=$3"; fi
    } >"$tmp"
  )
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
}

new_key() { node -e 'process.stdout.write("vw-" + require("crypto").randomBytes(24).toString("base64url"))'; }

valid_port() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }

# Settles HOST, PORT and KEY from the flags, the settings file and (on a
# terminal, when $1 is "ask") the answers, and writes them.
settle_settings() {
  CUR_HOST=$(env_get VENICE_WEB_HOST)
  CUR_PORT=$(env_get VENICE_WEB_PORT)
  CUR_KEY=$(env_get VENICE_WEB_API_KEY)
  HOST=${OPT_HOST:-${CUR_HOST:-127.0.0.1}}
  PORT=${OPT_PORT:-${CUR_PORT:-${VENICE_WEB_PORT:-3456}}}

  if [ "$1" = ask ] && [ "$TTY" = 1 ] && [ -z "$OPT_HOST" ]; then
    default=1
    is_loopback "$HOST" || default=2
    say ""
    say "Who will use the proxy?"
    say "  1) only this computer (127.0.0.1)"
    say "  2) other computers too: a server for OpenCode, Codex, Open WebUI or Jan"
    say "     elsewhere (0.0.0.0, protected by an API key)"
    ask "Choose [$default]: " "$default"
    case "$REPLY" in
      2) is_loopback "$HOST" && HOST=0.0.0.0 ;;
      *) HOST=127.0.0.1 ;;
    esac
  fi
  if [ "$1" = ask ] && [ "$TTY" = 1 ] && [ -z "$OPT_PORT" ]; then
    ask "Port [$PORT]: " "$PORT"
    PORT=$REPLY
  fi
  valid_port "$PORT" || die "not a port: $PORT"

  case "$OPT_KEY" in
    none) KEY="" ;;
    auto) KEY=${CUR_KEY:-$(new_key)} ;;
    "")
      if is_loopback "$HOST"; then
        KEY=$CUR_KEY
      elif [ -n "$CUR_KEY" ] && [ "$1" = ask ] && [ "$TTY" = 1 ]; then
        if yesno "Keep the current API key? [Y/n] " y; then KEY=$CUR_KEY; else KEY=$(new_key); fi
      else
        KEY=${CUR_KEY:-$(new_key)}
      fi ;;
    *) KEY=$OPT_KEY ;;
  esac
  if [ -n "$KEY" ] && [ "${#KEY}" -lt 16 ]; then warn "the API key is short (${#KEY} characters); --api-key auto makes a strong one"; fi
  if ! is_loopback "$HOST" && [ -z "$KEY" ]; then warn "listening on $HOST without an API key: anyone who reaches port $PORT uses your Venice account"; fi

  write_settings "$HOST" "$PORT" "$KEY"
}

# ------------------------------------------------------------------- service

stop_service() {
  if is_macos; then
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    # launchd unloads asynchronously; bootstrapping too early fails with EIO.
    i=0
    while launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; do
      i=$((i + 1))
      [ "$i" -gt 20 ] && break
      sleep 0.25
    done
  elif have systemctl; then
    systemctl --user disable --now "$LABEL.service" 2>/dev/null || true
  fi
}

start_service() {
  if is_macos; then
    launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null && return 0
    sleep 1
    launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null && return 0
    launchctl load -w "$PLIST" 2>/dev/null && return 0
    return 1
  fi
  systemctl --user enable --now "$LABEL.service"
}

service_installed() { [ -f "$PLIST" ] || [ -f "$UNIT" ]; }

# Stops the proxy but keeps the service set up: it starts again from the menu
# or at the next login/boot (stop_service, for uninstalling, also disables it).
pause_service() {
  service_installed || { say "no background service installed"; return 0; }
  if is_macos; then
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  else
    systemctl --user stop "$LABEL.service" || warn "could not stop $LABEL"
  fi
  say "the proxy is stopped; \"Start or restart the proxy\" in this menu starts it again"
}

restart_service() {
  service_installed || { say "no background service installed; restart the proxy yourself"; return 0; }
  if is_macos; then
    stop_service
    start_service || warn "could not restart $LABEL"
  else
    systemctl --user restart "$LABEL.service" || warn "could not restart $LABEL"
  fi
}

install_service() {
  if is_macos; then
    mkdir -p "$HOME/Library/LaunchAgents"
    sed -e "s|__NODE__|$NODE_BIN|g" -e "s|__PROXY__|$INSTALL_DIR/src/proxy.mjs|g" -e "s|__LOG__|$LOG_FILE|g" \
      "$INSTALL_DIR/packaging/$LABEL.plist" >"$PLIST"
    stop_service
    start_service || die "could not start the launchd service ($LABEL); start it manually: launchctl load -w $PLIST"
    say "background service running ($LABEL)"
  elif have systemctl; then
    if ! systemctl --user show-environment >/dev/null 2>&1; then
      warn "no systemd user session here (log in as this user over SSH or on the console, not with su/sudo)"
      say "run the proxy by hand meanwhile: node $INSTALL_DIR/src/proxy.mjs"
      return 0
    fi
    mkdir -p "$(dirname "$UNIT")"
    sed -e "s|__NODE__|$NODE_BIN|g" -e "s|__PROXY__|$INSTALL_DIR/src/proxy.mjs|g" -e "s|__LOG__|$LOG_FILE|g" \
      "$INSTALL_DIR/packaging/$LABEL.service" >"$UNIT"
    systemctl --user daemon-reload
    if systemctl --user is-active --quiet "$LABEL.service"; then
      systemctl --user restart "$LABEL.service" || warn "could not restart $LABEL"
    else
      start_service || warn "could not start it: systemctl --user start $LABEL"
    fi
    say "background service running ($LABEL)"
    ensure_linger
  else
    say "no launchd/systemd found; run it yourself: node $INSTALL_DIR/src/proxy.mjs"
  fi
}

# A systemd user service stops when its user logs out, unless lingering is on.
ensure_linger() {
  have loginctl || return 0
  user=$(id -un)
  [ "$(loginctl show-user "$user" -p Linger --value 2>/dev/null || true)" = "yes" ] && return 0
  want=$LINGER
  if [ "$want" = ask ]; then
    want=0
    if [ "$TTY" = 1 ] && yesno "Keep the proxy running after you log out (needed on a server)? [Y/n] " y; then want=1; fi
  fi
  if [ "$want" = 1 ]; then
    if loginctl enable-linger "$user" 2>/dev/null || { have sudo && sudo loginctl enable-linger "$user"; }; then
      say "the service keeps running after logout (loginctl enable-linger)"
    else
      warn "could not enable it; run: sudo loginctl enable-linger $user"
    fi
  else
    say "note: the service stops when you log out; on a server run: sudo loginctl enable-linger $user"
  fi
}

wait_for_proxy() { # the proxy answers /health within ~10 s
  case "$HOST" in 0.0.0.0|::|'[::]') probe=127.0.0.1 ;; *:*) probe="[$HOST]" ;; *) probe=$HOST ;; esac
  i=0
  while [ "$i" -lt 10 ]; do
    node -e "fetch('http://$probe:$PORT/health',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null && return 0
    i=$((i + 1))
    sleep 1
  done
  return 1
}

# ------------------------------------------------------------------- sign in

signed_in_as() {
  [ -f "$SESSION_FILE" ] || return 1
  node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(!s.client) process.exit(1); process.stdout.write(s.email||"unknown")' "$SESSION_FILE" 2>/dev/null
}

login_with_cookie() { # login_with_cookie cookie user-agent
  if [ -n "$2" ]; then
    printf '%s\n' "$1" | node "$INSTALL_DIR/src/login.mjs" --cookie - --ua "$2"
  else
    printf '%s\n' "$1" | node "$INSTALL_DIR/src/login.mjs" --cookie -
  fi
}

paste_cookie() {
  say ""
  say "On a computer where you are signed in to venice.ai:"
  say "  1. open https://venice.ai, press F12, pick the Network tab and reload the page"
  say "  2. type tokens in the filter box and click the POST request to clerk.venice.ai"
  say "     named tokens?... (it repeats every minute or so: wait for it if needed)"
  say "  3. under Request Headers, copy the whole value of \"cookie\" (it holds __client=...)"
  say "     and the value of \"user-agent\""
  say "  (or: Application tab > Storage > Cookies > clerk.venice.ai > the Value of __client)"
  say "The cookie is your venice.ai login: paste it only here and never share it."
  say ""
  attempt=0
  while [ "$attempt" -lt 3 ]; do
    attempt=$((attempt + 1))
    ask_secret "Cookie (hidden while you paste): "
    cookie=$REPLY
    [ -n "$cookie" ] || { say "nothing pasted"; continue; }
    ask "User-Agent (Enter for a recent Chrome on Windows): " ""
    ua=$REPLY
    if login_with_cookie "$cookie" "$ua"; then return 0; fi
    say "that did not work; try again (copy the cookie from a fresh request)"
  done
  return 1
}

# sign_in force|missing: signs in when forced or when there is no session yet.
sign_in() {
  if [ -n "$OPT_COOKIE" ]; then
    login_with_cookie "$OPT_COOKIE" "$OPT_UA" && return 0
    warn "sign-in with the given cookie failed"
    return 1
  fi
  if [ "$1" = missing ] && signed_in_as >/dev/null; then return 0; fi

  if [ "$TTY" = 1 ]; then
    desktop=1
    if [ "$(uname -s)" = "Linux" ] && [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then desktop=0; fi
    window=0
    if [ "$desktop" = 1 ] && [ "$(node "$INSTALL_DIR/src/login.mjs" --list-browsers 2>/dev/null || echo '[]')" != "[]" ]; then window=1; fi
    if [ "$window" = 1 ]; then default=1; elif [ "$desktop" = 1 ]; then default=2; else default=3; fi
    say ""
    say "Sign in to venice.ai:"
    [ "$window" = 1 ] && say "  1) sign in with a browser window (recommended: sign in there, then close the window)"
    say "  2) read the cookie from a browser on this computer (Brave, Chrome, Edge, Chromium)"
    say "  3) paste the cookie from a browser on another computer (servers)"
    ask "Choose [$default]: " "$default"
    case "$REPLY" in
      1)
        if [ "$window" = 1 ]; then
          node "$INSTALL_DIR/src/login.mjs" --window && return 0
          say "the browser window sign-in did not finish"
          yesno "Paste the cookie instead? [Y/n] " y || return 1
        fi
        ;;
      2)
        node "$INSTALL_DIR/src/login.mjs" && return 0
        say "could not read it from a browser here"
        yesno "Paste the cookie instead? [Y/n] " y || return 1
        ;;
    esac
    paste_cookie
    return
  fi
  say "signing in: reads the venice.ai cookie out of a browser on this computer"
  node "$INSTALL_DIR/src/login.mjs"
}

# ------------------------------------------------------------------- report

local_addresses() {
  if have hostname && hostname -I >/dev/null 2>&1; then
    hostname -I | tr ' ' '\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' || true
  elif have ipconfig; then
    for interface in en0 en1; do ipconfig getifaddr "$interface" 2>/dev/null || true; done
  fi
}

show_details() {
  HOST=$(env_get VENICE_WEB_HOST); HOST=${HOST:-127.0.0.1}
  PORT=$(env_get VENICE_WEB_PORT); PORT=${PORT:-3456}
  KEY=$(env_get VENICE_WEB_API_KEY)
  say ""
  say "Connection"
  if is_loopback "$HOST"; then
    say "  base URL   http://127.0.0.1:$PORT/v1   (this computer only)"
  else
    say "  base URL   http://<this machine's IP>:$PORT/v1   (listening on $HOST)"
    for address in $(local_addresses); do say "             http://$address:$PORT/v1"; done
    say "             on a VPS use its public IP; behind a router, forward the port"
  fi
  if [ -n "$KEY" ]; then
    say "  API key    $KEY"
    say "             clients send it as the API key (Authorization: Bearer ...)"
  else
    say "  API key    none"
  fi
  say "  models     GET /v1/models, for example deepseek-v4-1-flash-uncensored"
  if account=$(signed_in_as); then say "  account    $account"; else say "  account    NOT signed in yet: run this installer again and pick \"Sign in again\""; fi
  if ! is_loopback "$HOST"; then
    say ""
    say "Open TCP port $PORT in the firewall, ideally only for the computers that use it:"
    say "  sudo ufw allow from <client IP> to any port $PORT proto tcp"
    say "Plain HTTP: the key and the chats cross the network unencrypted."
  fi
  say ""
  say "Settings  $ENV_FILE"
  say "Manage    sh $INSTALL_DIR/install.sh"
}

# ------------------------------------------------------------------- uninstall / logs / status

uninstall() {
  stop_service
  rm -f "$PLIST" "$UNIT"
  rm -f "$PLUGIN_DIR/venice-web-nul-sanitizer.ts"
  if [ "$SYNC" != 0 ] && [ -f "$INSTALL_DIR/src/sync.mjs" ] && [ -f "$CONFIG_FILE" ]; then
    node "$INSTALL_DIR/src/sync.mjs" --remove --config "$CONFIG_FILE" || true
  fi
  rm -rf "$INSTALL_DIR"
  if [ "$PURGE" = 1 ]; then
    rm -rf "$CONFIG_DIR"
    say "removed $INSTALL_DIR and $CONFIG_DIR (session, settings, log)"
  else
    say "removed $INSTALL_DIR (session and settings kept in $CONFIG_DIR; --purge deletes them)"
  fi
}

show_logs() {
  if [ -f "$LOG_FILE" ]; then tail -n 40 "$LOG_FILE"; else say "no log yet ($LOG_FILE)"; fi
}

run_doctor() {
  if [ -f "$INSTALL_DIR/src/doctor.mjs" ]; then node "$INSTALL_DIR/src/doctor.mjs" || true; fi
}

case "$ACTION" in
  uninstall) uninstall; exit 0 ;;
  logs) show_logs; exit 0 ;;
  status) show_details; say ""; run_doctor; exit 0 ;;
esac

# ------------------------------------------------------------------- checks

have node || die "node 22+ is required (https://nodejs.org; on Debian/Ubuntu use NodeSource, the distribution's node is too old)"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 22 ] || die "node 22+ is required (found $(node -v)); on Debian/Ubuntu use NodeSource"
NODE_BIN=$(command -v node)
have curl || die "curl is required: the proxy reaches Venice through it (apt install curl)"

# ------------------------------------------------------------------- connect

# OpenCode here, the proxy on another computer: only opencode.json changes,
# from a temporary download. Run it again after the proxy is updated.
connect_opencode() {
  base=${OPT_CONNECT%/}
  case "$base" in http://*|https://*) ;; *) base="http://$base" ;; esac
  case "$base" in */v1) ;; *) base="$base/v1" ;; esac
  say "Connecting OpenCode on this computer to the proxy at $base"
  key=$OPT_KEY
  if [ -z "$key" ] && [ "$TTY" = 1 ]; then ask "API key of that proxy (Enter if it has none): " ""; key=$REPLY; fi
  if ! answer=$(VW_URL="$base/models" VW_KEY="$key" node -e '
    const headers = process.env.VW_KEY ? { authorization: `Bearer ${process.env.VW_KEY}` } : {}
    fetch(process.env.VW_URL, { headers, signal: AbortSignal.timeout(10000) })
      .then(async (r) => { if (r.status === 401) { console.log("the proxy refused the API key"); process.exit(1) }
        const body = await r.json(); console.log(`the proxy answers: ${body.data?.length ?? 0} models`) })
      .catch((e) => { console.log(`no answer (${e.cause?.code || e.cause?.errors?.[0]?.code || e.message}): check the address, that the proxy runs, and the firewall there`); process.exit(1) })'); then
    die "$answer"
  fi
  say "$answer"
  have git || die "git is required to download the code (apt install git)"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  git clone --depth 1 "$REPO_URL" "$tmp" >/dev/null 2>&1 || die "could not clone $REPO_URL"
  set -- "$tmp/src/sync.mjs" --base-url "$base" --config "$CONFIG_FILE"
  [ -n "$key" ] && set -- "$@" --api-key "$key"
  if [ "$DEFAULT" = 1 ] || { [ "$TTY" = 1 ] && yesno "Make a Venice model the OpenCode default? [Y/n] " y; }; then set -- "$@" --default; fi
  node "$@"
  say "" "Done. Restart OpenCode and pick a venice-web model." "After the proxy is updated, run this command again so OpenCode learns new models and limits."
}

if [ "$ACTION" = connect ]; then connect_opencode; exit 0; fi

# ------------------------------------------------------------------- menu

INSTALLED=0
[ -f "$INSTALL_DIR/src/proxy.mjs" ] && INSTALLED=1
MODE=install
if [ "$INSTALLED" = 1 ] && [ "$ARGC" = 0 ] && [ "$TTY" = 1 ]; then
  say "opencode-venice-web is installed in $INSTALL_DIR"
  account=$(signed_in_as || true)
  say "  account: ${account:-not signed in}   address: $(env_get VENICE_WEB_HOST || true):$(env_get VENICE_WEB_PORT || true)"
  say ""
  say "  1) Update the code and restart (keeps the sign-in and the settings)"
  say "  2) Sign in again"
  say "  3) Change who can reach it (address, port, API key)"
  say "  4) Choose which models your apps see (all, long-context only, or one by one)"
  say "  5) Diagnose a problem (signed out, blocked connection, not running...)"
  say "  6) Start or restart the proxy"
  say "  7) Stop the proxy (until you start it again, or the computer restarts)"
  say "  8) Show the end of the log"
  say "  9) Uninstall"
  say "  0) Quit"
  ask "Choose [1]: " 1
  case "$REPLY" in
    1) MODE=update ;;
    2) sign_in force || die "not signed in"; restart_service; say "signed in as $(signed_in_as)"; exit 0 ;;
    3) settle_settings ask; restart_service
       if [ -f "$CONFIG_FILE" ]; then node "$INSTALL_DIR/src/sync.mjs" --config "$CONFIG_FILE" >/dev/null || true; fi
       show_details; exit 0 ;;
    4) node "$INSTALL_DIR/src/choose-models.mjs" </dev/tty || exit 1
       restart_service
       if [ -f "$CONFIG_FILE" ]; then node "$INSTALL_DIR/src/sync.mjs" --config "$CONFIG_FILE" || true; fi
       exit 0 ;;
    5) run_doctor; say ""; show_details; exit 0 ;;
    6) restart_service; exit 0 ;;
    7) pause_service; exit 0 ;;
    8) show_logs; exit 0 ;;
    9) if yesno "Remove the proxy? [y/N] " n; then
         if yesno "Also delete the session, settings and log? [y/N] " n; then PURGE=1; fi
         uninstall
       fi
       exit 0 ;;
    *) exit 0 ;;
  esac
fi

# ------------------------------------------------------------------- source

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
INSTALL_REAL=$(CDPATH= cd -- "$INSTALL_DIR" 2>/dev/null && pwd -P || printf '%s' "$INSTALL_DIR")
if [ -f "$SCRIPT_DIR/src/proxy.mjs" ] && [ "$SCRIPT_DIR" != "$INSTALL_REAL" ]; then
  SOURCE_DIR=$SCRIPT_DIR
else
  have git || die "git is required to download the code (apt install git)"
  CLONE_DIR=$(mktemp -d)
  trap 'rm -rf "$CLONE_DIR"' EXIT
  say "downloading $REPO_URL"
  git clone --depth 1 "$REPO_URL" "$CLONE_DIR" >/dev/null 2>&1 || die "could not clone $REPO_URL"
  SOURCE_DIR=$CLONE_DIR
fi

# ------------------------------------------------------------------- cloudflare

if [ "$SKIP_CHECK" = 0 ] && [ "$MODE" = install ]; then
  say "checking whether Cloudflare lets this machine reach Venice..."
  set +e
  node "$SOURCE_DIR/src/preflight.mjs"
  code=$?
  set -e
  case "$code" in
    0) ;;
    1)
      if [ "$TTY" = 1 ]; then
        yesno "Install anyway? [y/N] " n || die "nothing was installed"
      else
        die "nothing was installed (--skip-check installs anyway)"
      fi ;;
    *) say "the check was inconclusive; continuing (node $INSTALL_DIR/src/preflight.mjs repeats it)" ;;
  esac
fi

# ------------------------------------------------------------------- code

mkdir -p "$INSTALL_DIR" "$CONFIG_DIR"
chmod 700 "$CONFIG_DIR" 2>/dev/null || true
for item in src packaging docs package.json README.md CLAUDE.md LICENSE install.sh; do
  [ -e "$SOURCE_DIR/$item" ] || continue
  rm -rf "${INSTALL_DIR:?}/$item"
  cp -R "$SOURCE_DIR/$item" "$INSTALL_DIR/$item"
done
say "installed the code in $INSTALL_DIR"

# ------------------------------------------------------------------- settings

if [ "$MODE" = update ]; then settle_settings keep; else settle_settings ask; fi

# ------------------------------------------------------------------- sign in

LOGIN_OK=1
if [ "$FORCE_LOGIN" = 1 ]; then sign_in force || LOGIN_OK=0; else sign_in missing || LOGIN_OK=0; fi

# ------------------------------------------------------------------- opencode

if [ "$SYNC" = auto ]; then
  SYNC=0
  if have opencode || [ -f "$CONFIG_FILE" ]; then SYNC=1; fi
fi
if [ "$SYNC" = 1 ]; then
  if [ "$DEFAULT" = 1 ]; then
    node "$INSTALL_DIR/src/sync.mjs" --config "$CONFIG_FILE" --default
  else
    node "$INSTALL_DIR/src/sync.mjs" --config "$CONFIG_FILE"
  fi
else
  say "OpenCode is not set up here: skipped opencode.json (--sync writes it anyway)"
fi

if [ "$NUL_PLUGIN" = 1 ]; then
  mkdir -p "$PLUGIN_DIR"
  cp "$INSTALL_DIR/packaging/opencode-nul-sanitizer.ts" "$PLUGIN_DIR/venice-web-nul-sanitizer.ts"
  say "installed $PLUGIN_DIR/venice-web-nul-sanitizer.ts"
fi

# ------------------------------------------------------------------- service

if [ "$SERVICE" = 1 ]; then
  install_service
  if service_installed && ! wait_for_proxy; then warn "the proxy does not answer yet; see: sh $INSTALL_DIR/install.sh --logs"; fi
else
  say "no background service (--no-service); start it with: node $INSTALL_DIR/src/proxy.mjs"
fi

# ------------------------------------------------------------------- done

show_details
say ""
if [ "$LOGIN_OK" = 0 ]; then
  say "Not signed in yet. Run: sh $INSTALL_DIR/install.sh  and pick \"Sign in again\","
  say "or: node $INSTALL_DIR/src/login.mjs --cookie - --ua \"<user agent>\"  (paste the cookie, then Ctrl-D)"
fi
say "Checks: node $INSTALL_DIR/src/doctor.mjs"
if [ "$SYNC" = 1 ]; then say "Restart OpenCode and pick a model such as venice-web/deepseek-v4-1-flash-uncensored."; fi
