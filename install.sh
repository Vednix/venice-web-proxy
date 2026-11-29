#!/bin/sh
# Venice Web Proxy installer: run it again later (or `venice-web-proxy`) for a menu.
# `./install.sh --help` lists the options.
set -eu

REPO_URL="${VENICE_WEB_REPO:-https://github.com/Vednix/venice-web-proxy.git}"
REPO_BRANCH="${VENICE_WEB_BRANCH:-}" # a branch to test before it is merged
LABEL="venice-web-proxy"
COMMAND_NAME="venice-web-proxy" # a command that opens this menu

XDG_CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
INSTALL_DIR="${VENICE_WEB_INSTALL_DIR:-$HOME/.local/share/venice-web-proxy}"
CONFIG_DIR="${VENICE_WEB_CONFIG_DIR:-$XDG_CONFIG/venice-web-proxy}"
CONFIG_FILE="${OPENCODE_CONFIG:-$XDG_CONFIG/opencode/opencode.json}"
PLUGIN_DIR="$XDG_CONFIG/opencode/plugins"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
PLIST_OFF="$INSTALL_DIR/$LABEL.plist" # outside LaunchAgents: not started at login
UNIT="$XDG_CONFIG/systemd/user/$LABEL.service"

# The names from before the rename (the project started as opencode-venice-web);
# migrate_old_names moves an install that still uses them.
OLD_LABEL="ai.opencode.venice-web"
OLD_INSTALL_DIR="$HOME/.local/share/opencode-venice-web"
OLD_CONFIG_DIR="$XDG_CONFIG/opencode/venice-web"
OLD_PLIST="$HOME/Library/LaunchAgents/$OLD_LABEL.plist"
OLD_UNIT="$XDG_CONFIG/systemd/user/$OLD_LABEL.service"
OLD_SERVICE=0
# until the move, the proxy itself keeps using the old settings folder (src/lib/env.mjs)
if [ -z "${VENICE_WEB_CONFIG_DIR:-}" ] && [ ! -e "$CONFIG_DIR" ] && [ -d "$OLD_CONFIG_DIR" ]; then CONFIG_DIR=$OLD_CONFIG_DIR; fi

set_config_paths() {
  ENV_FILE="$CONFIG_DIR/env"
  SESSION_FILE="${VENICE_WEB_SESSION:-$CONFIG_DIR/session.json}"
  LOG_FILE="$CONFIG_DIR/proxy.log"
}
set_config_paths

usage() {
  cat <<EOF
Venice Web Proxy installer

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
  --no-autostart     do not start the proxy by itself at boot/login (start it
                     from the menu); --autostart does (asked on a terminal)
  --with-nul-plugin  also install the OpenCode NUL byte plugin (only for
                     OTHER providers; the proxy scrubs NUL bytes itself)
  -y, --yes          no questions; use the flags and the defaults
  --status           show the connection details and run the checks
  --logs             show the end of the proxy log
  --uninstall        remove code, service and the provider entry
  --uninstall --purge   ... and the session, the settings and the log

  curl -fsSL https://raw.githubusercontent.com/Vednix/venice-web-proxy/main/install.sh | sh

Environment: VENICE_WEB_INSTALL_DIR (code, default $HOME/.local/share/venice-web-proxy),
VENICE_WEB_CONFIG_DIR (session, settings, log), OPENCODE_CONFIG, VENICE_WEB_REPO,
VENICE_WEB_BRANCH (download that branch instead of the default one).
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
AUTOSTART=ask
SKIP_CHECK=0
OPT_HOST=""
OPT_PORT=""
OPT_KEY=""
OPT_COOKIE=""
OPT_UA=""
OPT_CONNECT=""
ARGC=$#

have() { command -v "$1" >/dev/null 2>&1; }

# Colours only on a terminal (and never with NO_COLOR set).
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != dumb ]; then
  E=$(printf '\033')
  C_OFF="$E[0m"; C_BOLD="$E[1m"; C_DIM="$E[2m"; C_RED="$E[31m"; C_GREEN="$E[32m"; C_YELLOW="$E[33m"; C_CYAN="$E[36m"
else
  C_OFF=""; C_BOLD=""; C_DIM=""; C_RED=""; C_GREEN=""; C_YELLOW=""; C_CYAN=""
fi

say() { printf '%s\n' "$@"; }
ok() { printf '  %s[ok]%s %s\n' "$C_GREEN" "$C_OFF" "$*"; }
note() { printf '  %s%s%s\n' "$C_DIM" "$*" "$C_OFF"; }
# One look everywhere: banner, step, section headings, row label/value lines,
# option lines, and ok / warn / note messages.
section() { printf '\n   %s%s%s\n' "${2:-$C_CYAN}" "$1" "$C_OFF"; } # section "Title" [colour]
row() { # row Label Value [note]
  printf '   %s%-12s%s%s%s%s\n' "$C_DIM" "$1" "$C_OFF" "$2" "${3:+   $C_DIM}" "${3:+$3$C_OFF}"
}
warn() { printf '  %s[!]  %s%s\n' "$C_YELLOW" "$*" "$C_OFF" >&2; }
die() { printf '\n  %serror: %s%s\n' "$C_RED" "$*" "$C_OFF" >&2; exit 1; }
step() { printf '\n  %s[%s]%s %s%s%s\n' "$C_CYAN" "$1" "$C_OFF" "$C_BOLD" "$2" "$C_OFF"; }
banner() {
  printf '\n  %s==================================================================%s\n' "$C_CYAN" "$C_OFF"
  printf '     %sVenice Web Proxy%s\n' "$C_BOLD" "$C_OFF"
  printf '     %syour venice.ai models in Open WebUI, Jan, OpenCode, Codex%s\n' "$C_DIM" "$C_OFF"
  printf '  %s==================================================================%s\n' "$C_CYAN" "$C_OFF"
}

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
    --autostart) AUTOSTART=1 ;;
    --no-autostart) AUTOSTART=0 ;;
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
CAN_GO_BACK=0 # the menu sets it: the questions then offer "0) Back"
WENT_BACK=0
TTY=0
if [ "$YES" = 0 ] && [ -t 1 ] && (: </dev/tty) 2>/dev/null; then TTY=1; fi

# Prompts look the same everywhere: "  > Question [default]: ", the default
# dimmed; for yes/no the yes in green and the no in red.
prompt_line() { # prompt_line "Question [hint]: " [coloured hint]
  text=$(printf '%s' "$1" | sed 's/^ *//')
  body=$(printf '%s' "$text" | sed -e 's/ *\[[^]]*\][: ]*$//' -e 's/[: ]*$//')
  hint=${2:-$(printf '%s' "$text" | sed -n 's/.*\[\([^]]*\)\][: ]*$/\1/p')}
  if [ -n "$hint" ]; then
    printf '  %s> %s%s %s[%s%s%s]%s: ' "$C_BOLD" "$body" "$C_OFF" "$C_DIM" "$C_OFF" "$hint" "$C_DIM" "$C_OFF" >/dev/tty
  else
    case "$text" in
      *:|*': ') printf '  %s> %s%s: ' "$C_BOLD" "$body" "$C_OFF" >/dev/tty ;;
      *) printf '  %s> %s%s ' "$C_BOLD" "$body" "$C_OFF" >/dev/tty ;;
    esac
  fi
}
ask() { # ask "prompt" default -> REPLY
  prompt_line "$1"
  IFS= read -r REPLY </dev/tty || REPLY=""
  [ -n "$REPLY" ] || REPLY=${2-}
}
yesno() { # yesno "prompt" y|n
  if [ "$2" = y ]; then hint="${C_GREEN}Y${C_DIM}/${C_RED}n${C_OFF}"; else hint="${C_GREEN}y${C_DIM}/${C_RED}N${C_OFF}"; fi
  prompt_line "$1" "$hint"
  IFS= read -r REPLY </dev/tty || REPLY=""
  [ -n "$REPLY" ] || REPLY=$2
  case "$REPLY" in [Yy]*) return 0 ;; *) return 1 ;; esac
}
ask_secret() { # no echo while pasting
  prompt_line "$1"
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

ENV_HEADER1="# Venice Web Proxy settings, read by the proxy at start-up."
OLD_ENV_HEADER1="# opencode-venice-web settings, read by the proxy at start-up."
ENV_HEADER2="# install.sh rewrites the HOST/PORT/API_KEY lines; other VENICE_WEB_* lines are kept."

write_settings() { # write_settings host port key
  mkdir -p "$CONFIG_DIR"
  tmp="$ENV_FILE.tmp.$$"
  (
    umask 077
    {
      say "$ENV_HEADER1" "$ENV_HEADER2"
      if [ -f "$ENV_FILE" ]; then
        grep -v -x -F -e "$ENV_HEADER1" -e "$OLD_ENV_HEADER1" -e "$ENV_HEADER2" "$ENV_FILE" | grep -v -E '^(VENICE_WEB_HOST|VENICE_WEB_PORT|VENICE_WEB_API_KEY)=' || true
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
    say "    1) Only this computer ${C_DIM}(simplest)${C_OFF}"
    say "    2) Other devices too ${C_DIM}(another PC, a phone, a server running Open WebUI; protected by an API key)${C_OFF}"
    if [ "$CAN_GO_BACK" = 1 ]; then say "    0) Back ${C_DIM}(change nothing)${C_OFF}"; fi
    ask "Choose [$default]: " "$default"
    if [ "$CAN_GO_BACK" = 1 ] && [ "$REPLY" = 0 ]; then WENT_BACK=1; return 0; fi
    case "$REPLY" in
      2) is_loopback "$HOST" && HOST=0.0.0.0 ;;
      *) HOST=127.0.0.1 ;;
    esac
  fi
  if [ "$1" = ask ] && [ "$TTY" = 1 ] && [ -z "$OPT_PORT" ]; then
    ask "Port (Enter keeps it) [$PORT]: " "$PORT"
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

active_plist() { if [ -f "$PLIST" ]; then echo "$PLIST"; else echo "$PLIST_OFF"; fi; }

start_service() {
  if is_macos; then
    plist=$(active_plist)
    launchctl bootstrap "gui/$(id -u)" "$plist" 2>/dev/null && return 0
    sleep 1
    launchctl bootstrap "gui/$(id -u)" "$plist" 2>/dev/null && return 0
    launchctl load "$plist" 2>/dev/null && return 0
    return 1
  fi
  if [ "$AUTOSTART" = 0 ]; then systemctl --user start "$LABEL.service"; else systemctl --user enable --now "$LABEL.service"; fi
}

service_installed() { [ -f "$PLIST" ] || [ -f "$PLIST_OFF" ] || [ -f "$UNIT" ]; }

# Whether the proxy starts by itself (at login, or at boot with lingering).
autostart_on() {
  if is_macos; then [ -f "$PLIST" ]; else systemctl --user is-enabled --quiet "$LABEL.service" 2>/dev/null; fi
}

set_autostart() { # set_autostart 1|0; the running proxy is left as it is
  if is_macos; then
    if [ "$1" = 1 ] && [ -f "$PLIST_OFF" ]; then mkdir -p "$(dirname "$PLIST")"; mv "$PLIST_OFF" "$PLIST"
    elif [ "$1" = 0 ] && [ -f "$PLIST" ]; then mv "$PLIST" "$PLIST_OFF"; fi
  elif [ "$1" = 1 ]; then
    systemctl --user enable "$LABEL.service" >/dev/null 2>&1 || { warn "could not turn it on: systemctl --user enable $LABEL"; return 1; }
    ensure_linger
  else
    systemctl --user disable "$LABEL.service" >/dev/null 2>&1 || true
  fi
}

# On a new install, asks whether the proxy should start by itself; an
# existing install keeps what it had.
settle_autostart() {
  case "$AUTOSTART" in 0|1) return 0 ;; esac
  if service_installed; then
    if autostart_on; then AUTOSTART=1; else AUTOSTART=0; fi
    return 0
  fi
  AUTOSTART=1
  if [ "$TTY" = 1 ]; then
    say ""
    say "  The proxy can start automatically, in the background, every time this computer"
    say "  boots (on a desktop: when you log in). You can change it later in the menu."
    yesno "  Start it automatically at boot? [Y/n] " y || AUTOSTART=0
  fi
}
service_running() { # this service, not just something on the port
  if is_macos; then launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | grep -q 'state = running'
  else systemctl --user is-active --quiet "$LABEL.service" 2>/dev/null; fi
}

# Stops the proxy but keeps the service set up: it starts again from the menu
# or at the next login/boot (stop_service, for uninstalling, also disables it).
pause_service() {
  service_installed || { say "no background service installed"; return 0; }
  if is_macos; then
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  else
    systemctl --user stop "$LABEL.service" || warn "could not stop $LABEL"
  fi
  ok "the proxy is stopped; your apps get no answer until you start it again (menu: \"Start, restart or stop the proxy\")"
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

template() { # template plist|service: the unit file template in the installed code
  if [ -f "$INSTALL_DIR/packaging/$LABEL.$1" ]; then echo "$INSTALL_DIR/packaging/$LABEL.$1"; else echo "$INSTALL_DIR/packaging/$OLD_LABEL.$1"; fi
}

install_service() {
  if is_macos; then
    mkdir -p "$HOME/Library/LaunchAgents"
    sed -e "s|__NODE__|$NODE_BIN|g" -e "s|__PROXY__|$INSTALL_DIR/src/proxy.mjs|g" -e "s|__LOG__|$LOG_FILE|g" \
      -e "s|<string>$OLD_LABEL</string>|<string>$LABEL</string>|" "$(template plist)" >"$PLIST.tmp.$$"
    if [ "$AUTOSTART" = 0 ]; then rm -f "$PLIST"; mv "$PLIST.tmp.$$" "$PLIST_OFF"; else rm -f "$PLIST_OFF"; mv "$PLIST.tmp.$$" "$PLIST"; fi
    stop_service
    free_port
    start_service || die "could not start the launchd service ($LABEL); start it manually: launchctl load $(active_plist)"
  elif have systemctl; then
    if ! systemctl --user show-environment >/dev/null 2>&1; then
      warn "no systemd user session here (log in as this user over SSH or on the console, not with su/sudo)"
      note "run the proxy by hand meanwhile: node $INSTALL_DIR/src/proxy.mjs"
      if port_busy "$PORT"; then warn "port $PORT is already in use by another program (an older install?): ss -ltnp | grep :$PORT"; fi
      return 0
    fi
    mkdir -p "$(dirname "$UNIT")"
    sed -e "s|__NODE__|$NODE_BIN|g" -e "s|__PROXY__|$INSTALL_DIR/src/proxy.mjs|g" -e "s|__LOG__|$LOG_FILE|g" \
      "$(template service)" >"$UNIT"
    systemctl --user daemon-reload
    # the port must be free first: another copy (an older install, a system
    # service, another user's) would answer in its place
    systemctl --user stop "$LABEL.service" 2>/dev/null || true
    free_port
    if [ "$AUTOSTART" = 0 ]; then systemctl --user disable "$LABEL.service" >/dev/null 2>&1 || true; fi
    start_service || warn "could not start it: systemctl --user start $LABEL"
    ensure_linger
  else
    note "no launchd/systemd found; run it yourself: node $INSTALL_DIR/src/proxy.mjs"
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
      note "the service keeps running after logout (loginctl enable-linger)"
    else
      warn "could not enable it; run: sudo loginctl enable-linger $user"
    fi
  else
    note "the service stops when you log out; on a server run: sudo loginctl enable-linger $user"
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

# ------------------------------------------------------------------- busy port

# Whether something already listens on TCP port $1 (for $HOST): a bind that
# fails, or a connection to 127.0.0.1 that succeeds.
port_busy() {
  node -e '
    const net = require("net"); const port = +process.argv[1]; const host = process.argv[2]
    const s = net.createServer()
    s.once("error", () => process.exit(0))
    s.listen(port, host, () => s.close(() => {
      const c = net.connect(port, "127.0.0.1")
      c.setTimeout(500, () => { c.destroy(); process.exit(1) })
      c.once("connect", () => { c.destroy(); process.exit(0) })
      c.once("error", () => process.exit(1))
    }))' "$1" "$(bind_host)" 2>/dev/null
}
bind_host() { case "$HOST" in '[::1]') echo ::1 ;; '[::]') echo :: ;; *) echo "$HOST" ;; esac; }

# The pids listening on TCP port $1 (empty when unknown: another user's
# process without root, or neither ss nor lsof installed).
port_pids() {
  if have ss; then
    ss -ltnpH "sport = :$1" 2>/dev/null | sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' | sort -u
  elif have lsof; then
    lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | sort -u
  fi
}

# The systemd unit a pid runs in: "system NAME", "user UID NAME" or nothing.
pid_unit() {
  [ -r "/proc/$1/cgroup" ] || return 0
  cg=$(sed -n 's/^0:://p' "/proc/$1/cgroup" | head -n 1)
  unit=$(printf '%s\n' "$cg" | sed -n 's#.*/\([^/]*\.service\)$#\1#p')
  [ -n "$unit" ] || return 0
  case "$cg" in
    */user@*.service/*) printf 'user %s %s\n' "$(printf '%s\n' "$cg" | sed -n 's#.*/user@\([0-9][0-9]*\)\.service/.*#\1#p')" "$unit" ;;
    /system.slice/*) printf 'system %s\n' "$unit" ;;
  esac
}

as_root() { # runs a command as root: directly, or through sudo
  if [ "$(id -u)" = 0 ]; then "$@"; elif have sudo; then sudo "$@"; else return 1; fi
}

# Stops (and turns off, so it does not come back at boot) whatever holds the
# port. The stop is queued (--no-block) and, if the program does not quit
# within a few seconds, killed: an older proxy waits for its open connections
# and systemd would wait 90 s for it.
stop_port_owner() { # stop_port_owner pid
  set -- "$1" $(pid_unit "$1") "" "" ""
  case "$2" in
    system)
      note "stopping the system service $3 (sudo may ask for your password)"
      as_root systemctl disable "$3" >/dev/null 2>&1 || true
      as_root systemctl stop --no-block "$3" || return 1
      wait_port_free 6 || as_root systemctl kill -s KILL "$3" ;;
    user)
      if [ "$3" = "$(id -u)" ]; then
        systemctl --user disable "$4" >/dev/null 2>&1 || true
        systemctl --user stop --no-block "$4" || return 1
        wait_port_free 6 || systemctl --user kill -s KILL "$4"
      else
        who=$(id -nu "$3" 2>/dev/null || echo "$3")
        note "stopping $4 of user $who (sudo may ask for your password)"
        as_root systemctl --user -M "$who@" disable "$4" >/dev/null 2>&1 || true
        as_root systemctl --user -M "$who@" stop --no-block "$4" || return 1
        wait_port_free 6 || as_root systemctl --user -M "$who@" kill -s KILL "$4"
      fi ;;
    *)
      kill "$1" 2>/dev/null || as_root kill "$1" || return 1
      wait_port_free 6 || kill -9 "$1" 2>/dev/null || as_root kill -9 "$1" ;;
  esac
}

wait_port_free() { # wait_port_free [seconds], 5 by default
  i=0
  while port_busy "$PORT"; do
    i=$((i + 1))
    [ "$i" -gt "$((${1:-5} * 2))" ] && return 1
    sleep 0.5
  done
}

# Before the service starts: another proxy (an older install, another user, a
# system service) or another program on the port would answer in its place,
# and the install would look fine while apps reach the other one.
free_port() {
  while port_busy "$PORT"; do
    pids=$(port_pids "$PORT" | tr '\n' ' ')
    say ""
    warn "port $PORT is already in use"
    proxy_like=0
    for pid in $pids; do
      what=$(ps -o user=,args= -p "$pid" 2>/dev/null | cut -c1-150)
      where=$(pid_unit "$pid")
      say "    pid $pid: ${what:-unknown}"
      [ -z "$where" ] || say "    started by the $(printf '%s' "$where" | sed -e 's/^system /system service /' -e 's/^user \([0-9]*\) /user service (uid \1) /')"
      case "$what" in *proxy.mjs*|*venice*) proxy_like=1 ;; esac
    done
    if [ "$proxy_like" = 1 ]; then
      say "  It looks like an older copy of this proxy (another install, or another"
      say "  user's). Your apps would keep talking to it instead of the new one."
    elif [ -z "$pids" ]; then
      say "  Could not tell which program it is (run as root to see it: ss -ltnp | grep :$PORT)."
    fi
    if [ "$TTY" = 0 ]; then
      if [ "$proxy_like" = 1 ]; then
        for pid in $pids; do stop_port_owner "$pid" || true; done
        wait_port_free && { ok "stopped it; port $PORT is free"; return 0; }
      fi
      die "port $PORT is busy; stop that program or pick another port with --port"
    fi
    say ""
    n=0
    if [ -n "$pids" ]; then n=1; say "  1) stop it and turn it off, so it does not start again (recommended)"; fi
    say "  2) use another port for this proxy"
    say "  3) leave it and continue (the new proxy will not start)"
    if [ "$n" = 1 ]; then ask "Choose [1]: " 1; else ask "Choose [2]: " 2; fi
    case "$REPLY" in
      1)
        [ -n "$pids" ] || continue
        for pid in $pids; do stop_port_owner "$pid" || warn "could not stop pid $pid"; done
        if wait_port_free; then ok "stopped it; port $PORT is free"; return 0; fi
        warn "port $PORT is still in use (it may restart by itself)" ;;
      2)
        ask "New port [$((PORT + 1))]: " "$((PORT + 1))"
        if valid_port "$REPLY"; then PORT=$REPLY; write_settings "$HOST" "$PORT" "$KEY"; else warn "not a port: $REPLY"; fi ;;
      3) warn "continuing; port $PORT stays with the other program"; return 0 ;;
    esac
  done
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
  section "Copy the login cookie from a browser signed in to venice.ai"
  say "    ${C_CYAN}1)${C_OFF} open https://venice.ai, press F12, pick the Network tab and reload the page"
  say "    ${C_CYAN}2)${C_OFF} type tokens in the filter box and click the POST request to clerk.venice.ai"
  say "       named tokens?... ${C_DIM}(it repeats every minute or so: wait for it if needed)${C_OFF}"
  say "    ${C_CYAN}3)${C_OFF} under Request Headers, copy the whole value of \"cookie\" (it holds __client=...)"
  say "    ${C_CYAN}4)${C_OFF} copy the value of \"user-agent\" from the same list too"
  say "  ${C_DIM}Or: Application tab > Storage > Cookies > clerk.venice.ai > the Value of __client.${C_OFF}"
  say "  ${C_DIM}The whole cookie line, or only the __client value, both work.${C_OFF}"
  warn "The cookie is your login: paste it only here and never share it."
  say ""
  attempt=0
  while [ "$attempt" -lt 3 ]; do
    attempt=$((attempt + 1))
    ask_secret "Cookie (hidden while you paste): "
    cookie=$REPLY
    [ -n "$cookie" ] || { note "nothing pasted"; continue; }
    # hidden input shows nothing: say how much arrived, a cookie is long
    if [ "${#cookie}" -lt 40 ]; then
      warn "only ${#cookie} characters arrived; a login cookie is much longer. Paste it again."
      continue
    fi
    note "received ${#cookie} characters"
    ask "User-Agent (Enter for a recent Chrome on Windows): " ""
    ua=$REPLY
    if login_with_cookie "$cookie" "$ua"; then return 0; fi
    warn "That did not work. Copy the cookie again from a fresh request and retry."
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
    [ "$window" = 1 ] && say "    1) Sign in with a browser window ${C_DIM}(recommended: sign in there, then close the window)${C_OFF}"
    say "    2) Read the cookie from a browser on this computer ${C_DIM}(Brave, Chrome, Edge, Chromium)${C_OFF}"
    say "    3) Paste the cookie from a browser on another computer ${C_DIM}(servers)${C_OFF}"
    if [ "$CAN_GO_BACK" = 1 ]; then say "    0) Back ${C_DIM}(keep the current sign-in)${C_OFF}"; fi
    ask "Choose [$default]: " "$default"
    if [ "$CAN_GO_BACK" = 1 ] && [ "$REPLY" = 0 ]; then WENT_BACK=1; return 1; fi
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
  section "Put these into your app (Open WebUI, Jan, OpenCode, ...)" "$C_GREEN"
  if is_loopback "$HOST"; then
    row "Base URL" "http://127.0.0.1:$PORT/v1" "(this computer only)"
  else
    row "Base URL" "http://127.0.0.1:$PORT/v1" "(on this machine)"
    for address in $(local_addresses); do row "" "http://$address:$PORT/v1" "(other devices)"; done
    row "" "http://<public IP>:$PORT/v1" "(on a VPS; behind a router, forward the port)"
  fi
  if [ -n "$KEY" ]; then row "API key" "$KEY"; else row "API key" "none needed" "(type anything if the app insists)"; fi
  row "Models" "pick any in your app" "(a good start: deepseek-v4-1-flash-uncensored)"
  if account=$(signed_in_as); then row "Account" "$account"; else row "Account" "${C_YELLOW}not signed in yet${C_OFF}"; fi
  say ""
  if ! is_loopback "$HOST"; then
    note "Open TCP port $PORT in the firewall, ideally only for the devices that use it:"
    note "  sudo ufw allow from <client IP> to any port $PORT proto tcp"
    note "Plain HTTP: on a network you do not trust, the key and the chats can be read on the way."
  fi
  note "Settings: $ENV_FILE"
  note "Manage it (sign in, models, update, diagnose, uninstall): $(menu_command)"
}

# ------------------------------------------------------------------- updates

VERSION_FILE="$INSTALL_DIR/.version" # "<commit> <branch>" of the installed code

repo_slug() { printf '%s\n' "$REPO_URL" | sed -n 's#^https://github\.com/\([^/]*/[^/]*\)$#\1#p' | sed 's/\.git$//'; }

installed_commit() { [ -f "$VERSION_FILE" ] && sed -n '1s/^\([0-9a-f]\{40\}\).*/\1/p' "$VERSION_FILE"; }
installed_branch() { [ -f "$VERSION_FILE" ] && sed -n '1s/^[0-9a-f]\{40\} \([^ ]*\).*/\1/p' "$VERSION_FILE"; }

# The newest commit of the branch on GitHub (empty when unknown: offline, rate
# limited, not a GitHub URL). A test branch that is gone falls back to main.
latest_commit() {
  slug=$(repo_slug)
  [ -n "$slug" ] || return 0
  body=$(mktemp)
  for branch in "${REPO_BRANCH:-main}" main; do
    code=$(curl -sS --max-time 4 -A venice-web-proxy-installer -o "$body" -w '%{http_code}' "https://api.github.com/repos/$slug/branches/$branch" 2>/dev/null || true)
    if [ "$code" = 200 ]; then
      sha=$(grep -o '"sha": *"[0-9a-f]\{40\}"' "$body" | head -n 1 | grep -o '[0-9a-f]\{40\}' || true)
      [ -z "$sha" ] || { REPO_BRANCH=$branch; echo "$sha"; }
      break
    fi
    [ "$code" = 404 ] || break
  done
  rm -f "$body"
}

# the update sign: [!] with the ! in red, the brackets in yellow
update_mark() { printf '%s[%s!%s]%s' "$C_YELLOW" "$C_RED$C_BOLD" "$C_OFF$C_YELLOW" "$C_OFF"; }

# available | current | norecord (installed before versions were recorded) | unknown
update_state() {
  installed=$(installed_commit || true)
  [ -n "$installed" ] || { echo norecord; return 0; }
  latest=$(latest_commit)
  if [ -z "$latest" ]; then echo unknown
  elif [ "$latest" = "$installed" ]; then echo current
  else echo available; fi
}

write_version() { # after the code is copied: the commit it came from, when known
  if [ -n "${CLONE_DIR:-}" ] && [ "$SOURCE_DIR" = "$CLONE_DIR" ] && sha=$(git -C "$CLONE_DIR" rev-parse HEAD 2>/dev/null); then
    printf '%s %s\n' "$sha" "$(git -C "$CLONE_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)" >"$VERSION_FILE"
  else
    rm -f "$VERSION_FILE"
  fi
}

# ------------------------------------------------------------------- menu command

COMMAND_MARK="# opens the Venice Web Proxy menu (written by install.sh)"

command_dir() { # a folder on PATH: ~/.local/bin when it is there, /usr/local/bin for root
  case ":$PATH:" in *":$HOME/.local/bin:"*) echo "$HOME/.local/bin"; return 0 ;; esac
  if [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; then echo /usr/local/bin; return 0; fi
  echo "$HOME/.local/bin"
}

command_file() { # the command, when it is ours
  for dir in "$HOME/.local/bin" /usr/local/bin; do
    if [ -f "$dir/$COMMAND_NAME" ] && grep -qF "$COMMAND_MARK" "$dir/$COMMAND_NAME" 2>/dev/null; then echo "$dir/$COMMAND_NAME"; return 0; fi
  done
  return 1
}

# `venice-web-proxy` opens the menu (any option is passed on to install.sh).
install_command() {
  dir=$(command_dir)
  file="$dir/$COMMAND_NAME"
  if [ -e "$file" ] && ! grep -qF "$COMMAND_MARK" "$file" 2>/dev/null; then
    note "$file already exists and is not from this installer; left it alone"
    return 0
  fi
  mkdir -p "$dir" && printf '#!/bin/sh\n%s\nexec sh "%s/install.sh" "$@"\n' "$COMMAND_MARK" "$INSTALL_DIR" >"$file" && chmod 755 "$file" || {
    note "could not write $file; the menu is: sh $INSTALL_DIR/install.sh"
    return 0
  }
  case ":$PATH:" in
    *":$dir:"*) ok "the menu opens with the command: $COMMAND_NAME" ;;
    *) ok "the menu opens with: $file"
       note "(after your next login, or once $dir is on your PATH, just: $COMMAND_NAME)" ;;
  esac
}

remove_command() {
  while file=$(command_file); do rm -f "$file"; done
}

# How to open the menu, for the messages.
menu_command() {
  if file=$(command_file); then
    case ":$PATH:" in *":$(dirname "$file"):"*) echo "$COMMAND_NAME"; return 0 ;; esac
    echo "$file"
  else
    echo "sh $INSTALL_DIR/install.sh"
  fi
}

# ------------------------------------------------------------------- old names

# The project started as opencode-venice-web: the code was in
# ~/.local/share/opencode-venice-web, the settings in ~/.config/opencode/venice-web
# and the service was ai.opencode.venice-web. Moves such an install to the
# new names once (settings and sign-in included); a new install has nothing to move.
migrate_old_names() {
  OLD_SERVICE=0
  if [ -f "$OLD_UNIT" ] || [ -f "$OLD_PLIST" ]; then OLD_SERVICE=1; fi
  move_config=0
  if [ -z "${VENICE_WEB_CONFIG_DIR:-}" ] && [ "$CONFIG_DIR" = "$OLD_CONFIG_DIR" ]; then move_config=1; fi
  move_code=0
  if [ -z "${VENICE_WEB_INSTALL_DIR:-}" ] && [ -f "$OLD_INSTALL_DIR/src/proxy.mjs" ] && [ ! -e "$INSTALL_DIR" ]; then move_code=1; fi
  # both folders exist: an old program may have written a newer sign-in into the old one
  if [ -z "${VENICE_WEB_CONFIG_DIR:-}" ] && [ "$CONFIG_DIR" != "$OLD_CONFIG_DIR" ] && [ -f "$OLD_CONFIG_DIR/session.json" ] \
    && { [ ! -f "$CONFIG_DIR/session.json" ] || [ "$OLD_CONFIG_DIR/session.json" -nt "$CONFIG_DIR/session.json" ]; }; then
    if cp -p "$OLD_CONFIG_DIR/session.json" "$CONFIG_DIR/session.json" 2>/dev/null; then
      chmod 600 "$CONFIG_DIR/session.json"
      ok "took the newer sign-in from $OLD_CONFIG_DIR"
    fi
  fi
  [ "$OLD_SERVICE$move_config$move_code" != 000 ] || return 0

  say ""
  note "moving the install from its old name (opencode-venice-web) to venice-web-proxy"
  if [ "$OLD_SERVICE" = 1 ]; then
    if is_macos; then
      launchctl bootout "gui/$(id -u)/$OLD_LABEL" 2>/dev/null || true
    elif have systemctl; then
      systemctl --user disable "$OLD_LABEL.service" >/dev/null 2>&1 || true
      systemctl --user stop --no-block "$OLD_LABEL.service" 2>/dev/null || true
      # an old proxy waits for its open connections; do not wait 90 s for it
      i=0
      while systemctl --user is-active --quiet "$OLD_LABEL.service" 2>/dev/null; do
        i=$((i + 1))
        if [ "$i" -gt 12 ]; then systemctl --user kill -s KILL "$OLD_LABEL.service" 2>/dev/null || true; break; fi
        sleep 0.5
      done
    fi
    rm -f "$OLD_UNIT" "$OLD_PLIST"
    [ "$AUTOSTART" != ask ] || AUTOSTART=1 # it started by itself before the move
    if ! is_macos && have systemctl; then systemctl --user daemon-reload 2>/dev/null || true; fi
    ok "removed the old service $OLD_LABEL"
  fi
  if [ "$move_config" = 1 ]; then
    if [ -e "$XDG_CONFIG/venice-web-proxy" ]; then
      note "both $OLD_CONFIG_DIR and $XDG_CONFIG/venice-web-proxy exist; kept the old one in use"
    else
      mkdir -p "$XDG_CONFIG"
      mv "$OLD_CONFIG_DIR" "$XDG_CONFIG/venice-web-proxy"
      CONFIG_DIR="$XDG_CONFIG/venice-web-proxy"
      set_config_paths
      ok "moved the sign-in and settings to $CONFIG_DIR"
    fi
  fi
  if [ "$move_code" = 1 ]; then
    mkdir -p "$(dirname "$INSTALL_DIR")"
    mv "$OLD_INSTALL_DIR" "$INSTALL_DIR"
    ok "moved the program to $INSTALL_DIR"
  fi
  if [ -f "$OLD_INSTALL_DIR/install.sh" ]; then
    note "$OLD_INSTALL_DIR is no longer used; delete it when you like"
  fi
}

# ------------------------------------------------------------------- uninstall / logs / status

uninstall() {
  stop_service
  rm -f "$PLIST" "$PLIST_OFF" "$UNIT"
  rm -f "$PLUGIN_DIR/venice-web-nul-sanitizer.ts"
  if [ "$SYNC" != 0 ] && [ -f "$INSTALL_DIR/src/sync.mjs" ] && [ -f "$CONFIG_FILE" ]; then
    node "$INSTALL_DIR/src/sync.mjs" --remove --config "$CONFIG_FILE" || true
  fi
  remove_command
  rm -rf "$INSTALL_DIR"
  if [ "$PURGE" = 1 ]; then
    rm -rf "$CONFIG_DIR"
    ok "removed $INSTALL_DIR and $CONFIG_DIR (session, settings, log)"
  else
    ok "removed $INSTALL_DIR (session and settings kept in $CONFIG_DIR; --purge deletes them)"
  fi
}

show_logs() {
  section "Proxy log (last 40 lines)"
  note "$LOG_FILE"
  level=$(env_get VENICE_WEB_LOG_LEVEL)
  [ -n "$level" ] || case "$(env_get VENICE_WEB_LOG)" in 0|off|OFF|Off|false|no) level=off ;; esac
  case "$level" in off|OFF|Off) note "log level Off: the proxy writes nothing" ;; errors|ERRORS|Errors) note "log level Errors only: the proxy writes problems and warnings only" ;; esac
  say ""
  if [ -s "$LOG_FILE" ]; then
    # the time dimmed (date dropped), problems in colour
    tail -n 40 "$LOG_FILE" | sed -E \
      -e "/[Ee]rror|[Ff]ailed|refused|blocked/s/^([0-9TZ:.-]+Z )?(.*)\$/\1$C_RED\2$C_OFF/" \
      -e "s/^[0-9-]+T([0-9:]{8})[0-9.]*Z /$C_DIM\1$C_OFF /" -e 's/^/   /'
  else note "no log yet"; fi
}

run_doctor() {
  [ -f "$INSTALL_DIR/src/doctor.mjs" ] || return 0
  node "$INSTALL_DIR/src/doctor.mjs" || true
  # a report to ask for help, with the private data taken out
  if [ "$TTY" = 1 ] && [ -f "$INSTALL_DIR/src/lib/report.mjs" ] && yesno "Make a report to ask for help in a GitHub issue? [y/N] " n; then
    node "$INSTALL_DIR/src/doctor.mjs" --report-only || true
  fi
}

[ "$ACTION" = connect ] || migrate_old_names
# an install keeps following the branch it came from (a test branch, say)
if [ -z "$REPO_BRANCH" ] && [ "$ACTION" != connect ]; then REPO_BRANCH=$(installed_branch || true); [ "$REPO_BRANCH" != main ] || REPO_BRANCH=""; fi

case "$ACTION" in
  uninstall) uninstall; exit 0 ;;
  logs) show_logs; exit 0 ;;
  status) show_details; say ""; run_doctor; exit 0 ;;
esac

# ------------------------------------------------------------------- checks

# the steps are shown for an install; the menu (an installed copy, no flags,
# a terminal) shows its own header first
QUIET_CHECKS=0
if [ "$ACTION" = connect ]; then QUIET_CHECKS=1
elif [ -f "$INSTALL_DIR/src/proxy.mjs" ] && [ "$ARGC" = 0 ] && [ "$TTY" = 1 ]; then QUIET_CHECKS=1; fi
[ "$QUIET_CHECKS" = 1 ] || { banner; step 1/6 "Node.js and curl"; }
have node || die "node 22+ is required (https://nodejs.org; on Debian/Ubuntu use NodeSource, the distribution's node is too old)"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 22 ] || die "node 22+ is required (found $(node -v)); on Debian/Ubuntu use NodeSource"
NODE_BIN=$(command -v node)
have curl || die "curl is required: the proxy reaches Venice through it (apt install curl)"
[ "$QUIET_CHECKS" = 1 ] || ok "Node.js $NODE_MAJOR, curl"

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
  git clone --depth 1 ${REPO_BRANCH:+-b "$REPO_BRANCH"} "$REPO_URL" "$tmp" >/dev/null 2>&1 || die "could not clone $REPO_URL"
  # the image tools (MCP server) run on this computer: keep a copy that outlives the download
  tools="${VENICE_WEB_TOOLS_DIR:-$HOME/.local/share/venice-web-proxy-images}"
  rm -rf "$tools" && mkdir -p "$tools" && cp -R "$tmp/src" "$tmp/package.json" "$tools/" || die "could not copy the image tools to $tools"
  set -- "$tmp/src/sync.mjs" --base-url "$base" --config "$CONFIG_FILE" --mcp-script "$tools/src/mcp-images.mjs"
  [ -n "$key" ] && set -- "$@" --api-key "$key"
  if [ "$DEFAULT" = 1 ] || { [ "$TTY" = 1 ] && yesno "Make a Venice model the OpenCode default? [Y/n] " y; }; then set -- "$@" --default; fi
  node "$@"
  note "image tools (generate_image, edit_image) in $tools"
  say "" "Done. Restart OpenCode and pick a venice-web model." "After the proxy is updated, run this command again so OpenCode learns new models and limits."
}

if [ "$ACTION" = connect ]; then connect_opencode; exit 0; fi

# ------------------------------------------------------------------- menu

INSTALLED=0
[ -f "$INSTALL_DIR/src/proxy.mjs" ] && INSTALLED=1
MODE=install

# Restarts the service after making sure nothing else holds its port.
restart_checked() {
  service_installed || { restart_service; return 0; }
  HOST=$(env_get VENICE_WEB_HOST); HOST=${HOST:-127.0.0.1}
  PORT=$(env_get VENICE_WEB_PORT); PORT=${PORT:-3456}
  KEY=$(env_get VENICE_WEB_API_KEY)
  if service_running; then note "stopping the proxy..."; was=restarted; else was=started; fi
  pause_service >/dev/null 2>&1 || true
  free_port
  note "starting it..."
  restart_service
  if wait_for_proxy && service_running; then ok "$was: the proxy is running on port $PORT (with the current settings and sign-in)"; else warn "the proxy does not answer yet; pick \"Logs\" in the menu"; fi
}

back_to_menu() {
  say ""
  ask "  Press Enter to go back to the menu " ""
}

menu_status() {
  account=$(signed_in_as || true)
  port=$(env_get VENICE_WEB_PORT); port=${port:-3456}
  address=$(env_get VENICE_WEB_HOST); address=${address:-127.0.0.1}
  row Account "${account:-${C_YELLOW}not signed in${C_OFF}}"
  row Address "$address:$port"
  if HOST=$address wait_once "$port"; then row Running "${C_GREEN}yes${C_OFF}"; else row Running "${C_YELLOW}no${C_OFF}"; fi
  if autostart_on; then row "At boot" "${C_GREEN}starts automatically${C_OFF}"; else row "At boot" "${C_YELLOW}does not start${C_OFF}"; fi
  case "$UPDATE_STATE" in
    current) row Version "${C_GREEN}up to date${C_OFF}" ;;
    available) row Version "$(update_mark) ${C_YELLOW}a new version is available: pick 10 to update${C_OFF}" ;;
    norecord) row Version "${C_YELLOW}unknown: pick 10 to update once, then the menu tells you when a new version is out${C_OFF}" ;;
    *) row Version "${C_DIM}could not check for updates (no answer from GitHub)${C_OFF}" ;;
  esac
}



# Start, restart or stop, depending on whether it runs. Returns 1 for "Back".
control_proxy() {
  if service_running; then
    section "The proxy is running" "$C_GREEN"
    say "    1) Restart it ${C_DIM}(picks up new settings and a new sign-in)${C_OFF}"
    say "    2) Stop it ${C_DIM}(your apps get no answer until you start it again)${C_OFF}"
    say "    0) Back"
    ask "Choose [1]: " 1
    case "$REPLY" in
      1) restart_checked ;;
      2) pause_service ;;
      *) return 1 ;;
    esac
  else
    section "The proxy is stopped" "$C_YELLOW"
    say "    1) Start it"
    say "    0) Back"
    ask "Choose [1]: " 1
    case "$REPLY" in
      1) restart_checked ;;
      *) return 1 ;;
    esac
  fi
}

wait_once() { # wait_once port: the proxy answers /health right now
  case "$HOST" in 0.0.0.0|::|'[::]') probe=127.0.0.1 ;; *:*) probe="[$HOST]" ;; *) probe=$HOST ;; esac
  node -e "fetch('http://$probe:$1/health',{signal:AbortSignal.timeout(1500)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null
}

if [ "$INSTALLED" = 1 ] && [ "$ARGC" = 0 ] && [ "$TTY" = 1 ]; then
  # an install moved from the old names needs its service again
  if [ "$OLD_SERVICE" = 1 ]; then
    HOST=$(env_get VENICE_WEB_HOST); HOST=${HOST:-127.0.0.1}
    PORT=$(env_get VENICE_WEB_PORT); PORT=${PORT:-3456}
    KEY=$(env_get VENICE_WEB_API_KEY)
    install_service
    if wait_for_proxy && service_running; then ok "the proxy is running again as $LABEL"; fi
  fi
  command_file >/dev/null || install_command
  UPDATE_STATE=$(update_state) # once, not at every return to the menu
  while :; do
    banner
    say "   installed in $INSTALL_DIR"
    menu_status
    section "Use it"
    say "    1) Show how to connect your apps"
    say "    2) Start, restart or stop the proxy"
    say "    3) Sign in again"
    section "Settings"
    say "    4) Change who can use it ${C_DIM}(this computer / other devices, port, API key)${C_OFF}"
    say "    5) Choose which models your apps see ${C_DIM}(all, long-context only, or one by one)${C_OFF}"
    say "    6) Set a system prompt ${C_DIM}(for apps that send none; every model or one by one)${C_OFF}"
    if autostart_on; then say "    7) Stop starting it at boot"; else say "    7) Start it automatically at boot"; fi
    section "Problems"
    say "    8) Diagnose a problem ${C_DIM}(signed out, blocked connection, not running...)${C_OFF}"
    say "    9) Logs ${C_DIM}(view, log level, delete)${C_OFF}"
    section "Maintenance"
    if [ "$UPDATE_STATE" = available ]; then
      say "   10) Update to the latest version  $(update_mark) ${C_YELLOW}a new version is available${C_OFF}"
    else
      say "   10) Update to the latest version ${C_DIM}(keeps the sign-in and the settings)${C_OFF}"
    fi
    say "   11) Uninstall"
    say ""
    say "    0) Quit"
    ask "Choose [1]: " 1
    case "$REPLY" in
      1) show_details ;;
      2) control_proxy || continue ;;
      3) section "Sign in to venice.ai"
         CAN_GO_BACK=1; WENT_BACK=0
         if sign_in force; then CAN_GO_BACK=0; restart_checked; ok "signed in as $(signed_in_as)"
         else CAN_GO_BACK=0; [ "$WENT_BACK" = 1 ] && continue; warn "not signed in"; fi ;;
      4) section "Who will use the proxy?"
         CAN_GO_BACK=1; WENT_BACK=0
         settle_settings ask
         CAN_GO_BACK=0
         [ "$WENT_BACK" = 0 ] || continue
         restart_checked
         if [ -f "$CONFIG_FILE" ]; then node "$INSTALL_DIR/src/sync.mjs" --config "$CONFIG_FILE" >/dev/null || true; fi
         show_details ;;
      5) section "Which models should your apps see?"
         set +e; node "$INSTALL_DIR/src/choose-models.mjs" </dev/tty; code=$?; set -e
         # 0: saved; 3: "Back", nothing changed
         if [ "$code" = 0 ]; then
           restart_checked
           if [ -f "$CONFIG_FILE" ]; then node "$INSTALL_DIR/src/sync.mjs" --config "$CONFIG_FILE" || true; fi
         elif [ "$code" = 3 ]; then continue; fi ;;
      6) if [ ! -f "$INSTALL_DIR/src/set-system-prompt.mjs" ]; then warn "this needs the latest version: pick \"Update to the latest version\" first"
         else
           set +e; node "$INSTALL_DIR/src/set-system-prompt.mjs" </dev/tty; code=$?; set -e
           # 0: saved; 3: "Back", nothing changed
           if [ "$code" = 0 ]; then restart_checked; elif [ "$code" = 3 ]; then continue; fi
         fi ;;
      7) if autostart_on; then
           set_autostart 0 && ok "it no longer starts at boot (it keeps running until you stop it or the computer restarts)"
         else
           set_autostart 1 && ok "it starts automatically at boot"
         fi ;;
      8) run_doctor || true; show_details ;;
      9) if [ -f "$INSTALL_DIR/src/log-settings.mjs" ]; then
           # view, log level, delete (its own submenu)
           set +e; node "$INSTALL_DIR/src/log-settings.mjs" --log-file "$LOG_FILE" </dev/tty; code=$?; set -e
           # 0: log level changed; 3: "Back", no restart needed
           if [ "$code" = 0 ]; then restart_checked; elif [ "$code" = 3 ]; then continue; fi
         else show_logs || true; fi ;;
      10) MODE=update
         step 1/6 "Node.js and curl"; ok "Node.js $NODE_MAJOR, curl"
         break ;;
      11) if yesno "Remove the proxy? [y/N] " n; then
           if yesno "Also delete the session, settings and log? [y/N] " n; then PURGE=1; fi
           uninstall
           exit 0
         fi ;;
      0|q|Q) exit 0 ;;
      *) warn "pick a number from the list" ;;
    esac
    back_to_menu
  done
fi

# ------------------------------------------------------------------- source

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
INSTALL_REAL=$(CDPATH= cd -- "$INSTALL_DIR" 2>/dev/null && pwd -P || printf '%s' "$INSTALL_DIR")
if [ -f "$SCRIPT_DIR/src/proxy.mjs" ] && [ "$SCRIPT_DIR" != "$INSTALL_REAL" ]; then
  SOURCE_DIR=$SCRIPT_DIR
  step 2/6 "Download"
  ok "using the code in $SCRIPT_DIR"
else
  have git || die "git is required to download the code (apt install git)"
  CLONE_DIR=$(mktemp -d)
  trap 'rm -rf "$CLONE_DIR"' EXIT
  step 2/6 "Download"
  note "downloading $REPO_URL${REPO_BRANCH:+ (branch $REPO_BRANCH)} ..."
  if ! git clone --depth 1 ${REPO_BRANCH:+-b "$REPO_BRANCH"} "$REPO_URL" "$CLONE_DIR" >/dev/null 2>&1; then
    # a test branch that was merged and deleted: the default branch
    [ -n "$REPO_BRANCH" ] && rm -rf "$CLONE_DIR" && mkdir -p "$CLONE_DIR" && git clone --depth 1 "$REPO_URL" "$CLONE_DIR" >/dev/null 2>&1 || die "could not clone $REPO_URL"
  fi
  ok "downloaded the latest version"
  SOURCE_DIR=$CLONE_DIR
fi

# ------------------------------------------------------------------- cloudflare

if [ "$SKIP_CHECK" = 0 ] && [ "$MODE" = install ]; then
  step 3/6 "Can this connection reach Venice?"
  set +e
  node "$SOURCE_DIR/src/preflight.mjs"
  code=$?
  set -e
  case "$code" in
    0) ok "Venice answers from this internet connection" ;;
    1)
      if [ "$TTY" = 1 ]; then
        yesno "Install anyway? [y/N] " n || die "nothing was installed"
      else
        die "nothing was installed (--skip-check installs anyway)"
      fi ;;
    *) note "the check was inconclusive; continuing (node $INSTALL_DIR/src/preflight.mjs repeats it)" ;;
  esac
elif [ "$MODE" = update ]; then
  step 3/6 "Can this connection reach Venice?"
  note "skipped on an update (\"Diagnose a problem\" checks it)"
fi

# ------------------------------------------------------------------- code

mkdir -p "$INSTALL_DIR" "$CONFIG_DIR"
chmod 700 "$CONFIG_DIR" 2>/dev/null || true
for item in src scripts packaging docs package.json README.md CLAUDE.md LICENSE install.sh; do
  [ -e "$SOURCE_DIR/$item" ] || continue
  rm -rf "${INSTALL_DIR:?}/$item"
  cp -R "$SOURCE_DIR/$item" "$INSTALL_DIR/$item"
done
write_version
ok "installed in $INSTALL_DIR"
install_command

# ------------------------------------------------------------------- settings

step 4/6 "Who will use the proxy?"
if [ "$MODE" = update ]; then settle_settings keep; else settle_settings ask; fi
if is_loopback "$HOST"; then ok "for this computer only, port $PORT"; else ok "for other devices too, port $PORT, with an API key"; fi

# ------------------------------------------------------------------- sign in

step 5/6 "Sign in to venice.ai"
LOGIN_OK=1
if [ "$FORCE_LOGIN" = 1 ]; then sign_in force || LOGIN_OK=0; else sign_in missing || LOGIN_OK=0; fi
if account=$(signed_in_as); then ok "signed in as $account"; else warn "not signed in yet"; fi

# ------------------------------------------------------------------- opencode

step 6/6 "Start"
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
  note "OpenCode is not set up here: skipped opencode.json (--sync writes it anyway)"
fi

if [ "$NUL_PLUGIN" = 1 ]; then
  mkdir -p "$PLUGIN_DIR"
  cp "$INSTALL_DIR/packaging/opencode-nul-sanitizer.ts" "$PLUGIN_DIR/venice-web-nul-sanitizer.ts"
  say "installed $PLUGIN_DIR/venice-web-nul-sanitizer.ts"
fi

# ------------------------------------------------------------------- service

if [ "$SERVICE" = 1 ]; then
  settle_autostart
  install_service
  if service_installed && wait_for_proxy; then
    if service_running; then ok "the proxy is running"
    else warn "something answers on port $PORT, but it is not this proxy (it did not start); see: $(menu_command) --logs"; fi
  elif service_installed; then warn "the proxy does not answer yet; see: $(menu_command) --logs"; fi
else
  say "no background service (--no-service); start it with: node $INSTALL_DIR/src/proxy.mjs"
fi

# ------------------------------------------------------------------- done

show_details
if [ "$SYNC" = 1 ]; then note "OpenCode: restart it and pick a venice-web model."; fi
if ! signed_in_as >/dev/null && [ "$TTY" = 1 ]; then
  section "NEXT STEP: sign in to venice.ai" "$C_YELLOW"
  say "  The proxy runs, but cannot answer your apps until it is signed in."
  if yesno "  Sign in now? [Y/n] " y; then
    if sign_in force; then restart_service; fi
  fi
fi
# the last thing on screen, framed like the banner so it is read
if account=$(signed_in_as); then colour=$C_GREEN; else colour=$C_YELLOW; fi
say ""
printf '  %s==================================================================%s\n' "$colour" "$C_OFF"
if [ -n "${account:-}" ]; then printf '     %s[ok] All done. Venice Web Proxy is installed.%s\n' "$C_GREEN" "$C_OFF"
else printf '     %s[!]  Installed, but not signed in to venice.ai yet.%s\n' "$C_YELLOW" "$C_OFF"; fi
say ""
say "     To sign in again, change settings, update or uninstall, type:"
printf '     %s%s%s\n' "$C_CYAN$C_BOLD" "$(menu_command)" "$C_OFF"
printf '  %s==================================================================%s\n' "$colour" "$C_OFF"
