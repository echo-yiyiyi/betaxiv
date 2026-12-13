#!/usr/bin/env bash
# Keep betaXiv running in a tmux session.
#   ./betaxiv.sh start     start it in the background (does nothing if it is already running)
#   ./betaxiv.sh stop      stop it
#   ./betaxiv.sh restart   stop, then start (e.g. after pulling a new version)
#   ./betaxiv.sh status    is it running?
#   ./betaxiv.sh logs      show the server's recent output
#   ./betaxiv.sh attach    watch it live (detach again with Ctrl-b d)
#   ./betaxiv.sh open      start if needed, then open it in your browser
#   ./betaxiv.sh app       (macOS) build betaXiv.app, a switch you click to start / open / stop it
#   ./betaxiv.sh phone     (macOS) show the QR code that pairs your phone (see README, "On your phone")
# With a remote.conf (see below), betaXiv runs on another machine and these open, close and show it from here;
#   ./betaxiv.sh claude-signin   a long-lived Claude sign-in for a server that is always on (server-signin: on that machine)
#   ./betaxiv.sh server-status | server-start | server-restart | server-stop | server-update | server-logs   act on that machine.
#   ./betaxiv.sh offline-setup   (macOS) let this Mac read and translate with no network (see README, "Offline")
#   ./betaxiv.sh local-on | local-off | local-status   local mode: betaXiv and a local model run on this Mac
# Set BETAXIV_PORT to use another port (default 8787).
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${BETAXIV_PORT:-8787}"
SESSION="betaxiv"
URL="http://localhost:$PORT"
# Remote mode: betaXiv runs on another machine (say an always-on workstation) and this one only opens it.
# remote.conf (next to this script, not in git) holds BETAXIV_REMOTE=<ssh host> and optionally BETAXIV_REMOTE_DIR
# (default: betaxiv, in the remote home) and BETAXIV_REMOTE_TS (its Tailscale name, for when ssh cannot reach it).
[ -f "$DIR/remote.conf" ] && . "$DIR/remote.conf"
REMOTE="${BETAXIV_REMOTE:-}"

# Finder-launched scripts get a short PATH; add the usual install places for tmux, python and claude.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"

need() { command -v "$1" >/dev/null 2>&1 || { echo "betaXiv: '$1' not found. $2" >&2; exit 1; }; }
running() { tmux has-session -t "$SESSION" 2>/dev/null; }
up() { [ "$(curl -s -o /dev/null -w '%{http_code}' "$URL/" 2>/dev/null)" != 000 ]; }  # any answer (401 on a shared machine)

# Phone access on a Mac that will not run Tailscale's app (see README): keep the userspace tailscaled running.
if [ "$(uname)" = Darwin ]; then TS_DIR_DEFAULT="$HOME/Library/Application Support/betaxiv-tailscale"; else TS_DIR_DEFAULT="$HOME/.local/share/betaxiv-tailscale"; fi
TS_DIR="${TAILSCALE_DIR:-$TS_DIR_DEFAULT}"
ts_start() {
  [ -f "$TS_DIR/tailscaled.state" ] && command -v tailscaled >/dev/null 2>&1 || return 0
  tmux has-session -t bx-ts 2>/dev/null && return 0
  tmux new-session -d -s bx-ts "tailscaled --tun=userspace-networking --socket='$TS_DIR/tailscaled.sock' --statedir='$TS_DIR' >'$TS_DIR/log.txt' 2>&1"
}

# A long-lived Claude sign-in for an always-on server (claude setup-token), kept where only you can read it.
TOKEN_FILE="${BETAXIV_TOKEN_FILE:-$HOME/.config/betaxiv/claude_token}"
claude_signin() {
  need claude "Install Claude Code first: https://claude.com/claude-code"
  echo "1) Sign in: open the link below on any computer, approve, and paste the code back here."
  echo "2) Then paste the token it prints (starts with sk-ant-oat) when asked. Nothing is shown as you paste."
  echo
  claude setup-token || true  # quitting it with Ctrl-C after it printed the token is fine
  echo
  claude_save
}
claude_save() {
  local t
  read -rsp "Paste the token here, then press Return: " t; echo
  t="$(printf %s "$t" | tr -d '[:space:]')"
  case "$t" in sk-ant-*) ;; *) echo "That doesn't look like a token (it starts with sk-ant-). Nothing saved." >&2; exit 1 ;; esac
  mkdir -p "$(dirname "$TOKEN_FILE")"
  (umask 077; printf %s "$t" > "$TOKEN_FILE")
  echo "Saved (readable only by you). Restarting betaXiv so it uses it..."
  if running; then stop; fi; start
}

start() {
  need tmux "Install it with: brew install tmux"
  ts_start
  need python3 "Install Python 3.9 or newer."
  if running; then echo "betaXiv is already running at $URL"; return; fi
  if up; then echo "Something else is already serving $URL. Stop it first, or set BETAXIV_PORT." >&2; exit 1; fi
  # Restart the server if it ever exits, so it keeps running until you stop it.
  # On macOS, keep the Mac from sleeping while betaXiv runs on the charger, so your phone can reach it
  # (caffeinate -s does nothing on battery; closing the lid still sleeps). BETAXIV_AWAKE=0 turns this off.
  local awake=""
  [ "${BETAXIV_AWAKE:-1}" != 0 ] && command -v caffeinate >/dev/null 2>&1 && awake="caffeinate -s"
  tmux new-session -d -s "$SESSION" -c "$DIR" \
    "export PATH='$PATH'; while true; do [ -s '$TOKEN_FILE' ] && export CLAUDE_CODE_OAUTH_TOKEN=\"\$(cat '$TOKEN_FILE')\"; $awake python3 -u server.py --port $PORT; echo 'betaXiv exited, restarting in 3 s (./betaxiv.sh stop to stop)'; sleep 3; done"
  for _ in $(seq 1 30); do up && break; sleep 0.5; done
  if up; then echo "betaXiv is running at $URL"; else echo "betaXiv did not come up yet; see ./betaxiv.sh logs" >&2; exit 1; fi
}

stop() {
  if running; then tmux kill-session -t "$SESSION"; echo "betaXiv stopped${REMOTE:+ here (it keeps running on $REMOTE)}"; else echo "betaXiv is not running"; fi
}

# Remote mode: an SSH tunnel from localhost:$PORT to betaXiv's owner-only socket there, kept open by a loop.
# On the same network ssh goes straight there; elsewhere through Tailscale (tailscale nc), so no VPN is needed.
# With BETAXIV_OFFLINE_FALLBACK=1, when neither way reaches it for a while (no network), betaXiv runs here offline
# instead, on the same address, until that machine can be reached again (see README, "Offline").
ts_cli() {
  local b; for b in /opt/homebrew/bin/tailscale /usr/local/bin/tailscale "$HOME/.local/bin/tailscale"; do
    [ -x "$b" ] && [ -S "$TS_DIR/tailscaled.sock" ] && { echo "$b --socket='$TS_DIR/tailscaled.sock'"; return; }
  done; return 1
}
remote_opts() {  # ssh options for one way there: direct, or through Tailscale
  REMOTE_OPTS=(-o BatchMode=yes -o ConnectTimeout=8 -o ServerAliveInterval=20 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes)
  if [ "$1" = tailscale ]; then
    local ts; ts="$(ts_cli)" && [ -n "${BETAXIV_REMOTE_TS:-}" ] || return 1
    REMOTE_OPTS+=(-o "ProxyCommand=$ts nc $BETAXIV_REMOTE_TS 22")
  fi
}
reachable() {
  local via; for via in direct tailscale; do
    remote_opts "$via" || continue
    ssh "${REMOTE_OPTS[@]}" -o ConnectTimeout=5 "$REMOTE" true 2>/dev/null && return 0
  done; return 1
}
offline_setup() {
  local model="${BETAXIV_LOCAL_MODEL:-$HOME/Library/Application Support/betaxiv/models/MiniCPM5-15B-A2.5B-Q4_K_M.gguf}"
  command -v llama-server >/dev/null || { need brew "Install Homebrew from https://brew.sh first"; brew install llama.cpp; }
  if [ ! -s "$model" ]; then
    echo "Downloading the local model, OpenBMB's MiniCPM5-15B-A2.5B (4-bit, about 9.1 GB)…"
    mkdir -p "$(dirname "$model")"
    curl -fL --retry 3 -C - -o "$model.part" "https://huggingface.co/openbmb/MiniCPM5-15B-A2.5B-GGUF/resolve/main/MiniCPM5-15B-A2.5B-Q4_K_M.gguf"
    mv "$model.part" "$model"
  fi
  python3 "$DIR/server.py" --prefetch
  echo "Ready: with no network, betaXiv runs on this Mac by itself, with MiniCPM5 in place of Claude."
}
# Local mode and your library, kept in step (README, "Offline"): while the Mac is connected to the server, every
# 10 minutes it sends what you did in local mode and copies the papers marked Available offline. One loop at a time.
sync_when_connected() {
  local pidf="$DIR/data/sync.pid"
  mkdir -p "$DIR/data"
  [ -f "$pidf" ] && kill "$(cat "$pidf")" 2>/dev/null || true
  ( for _ in $(seq 1 30); do up && break; sleep 1; done
    while up; do
      { echo "$(date '+%F %T')"; python3 "$DIR/server.py" --sync; } >>"$DIR/data/sync.log" 2>&1
      sleep 600
    done ) &
  echo $! >"$pidf"
}
online() { up && ! curl -s "$URL/api/status" | grep -q '"offline": true'; }
offline_until_reachable() {
  echo "$(date +%T) can't reach $REMOTE: betaXiv runs offline on this computer"
  python3 -u "$DIR/server.py" --port "$PORT" --offline &
  local pid=$!
  trap 'kill $pid 2>/dev/null' EXIT
  while kill -0 "$pid" 2>/dev/null; do
    sleep 20
    if reachable; then
      echo "$(date +%T) $REMOTE is reachable again: back to it"
      kill "$pid"; wait "$pid" 2>/dev/null; break
    fi
  done
  trap - EXIT
}
tunnel() {
  local rdir="${BETAXIV_REMOTE_DIR:-betaxiv}" via home down_since=""
  while true; do
    for via in direct tailscale; do
      remote_opts "$via" || continue
      # start betaXiv there if it is not running, and learn where its socket is
      home="$(ssh "${REMOTE_OPTS[@]}" "$REMOTE" "cd $rdir && ./betaxiv.sh start >/dev/null 2>&1; echo \$HOME")" || continue
      down_since=""
      echo "$(date +%T) connected to $REMOTE ($via)"
      python3 "$DIR/server.py" --prefetch >/dev/null 2>&1 &  # keep the pages' libraries here too, for offline
      sync_when_connected
      ssh "${REMOTE_OPTS[@]}" -N -L "$PORT:$home/$rdir/data/betaxiv.sock" -L "$((PORT + 1)):127.0.0.1:$((PORT + 1))" "$REMOTE"
      echo "$(date +%T) connection to $REMOTE closed ($via)"
    done
    # out of reach for 20 s on end, so a short drop does not switch you to the offline library
    [ -n "$down_since" ] || down_since=$SECONDS
    if [ $((SECONDS - down_since)) -ge 20 ] && [ "${BETAXIV_OFFLINE_FALLBACK:-0}" = 1 ]; then
      offline_until_reachable; down_since=""; continue
    fi
    sleep 5
  done
}
# Local mode (switched on in betaXiv.app, or local-on): betaXiv runs on this Mac, offline, with the translation
# model loaded, instead of opening the other machine. Off by default; data/local_mode marks it on.
LOCAL_FLAG="$DIR/data/local_mode"
local_mode() { [ -f "$LOCAL_FLAG" ]; }
local_start() {
  need tmux "Install it with: brew install tmux"
  if running; then echo "betaXiv runs on this Mac (local mode) at $URL"; return; fi
  if up; then echo "Something else is already serving $URL. Stop it first, or set BETAXIV_PORT." >&2; exit 1; fi
  tmux new-session -d -s "$SESSION" -c "$DIR" "export PATH='$PATH'; exec python3 -u server.py --port $PORT --offline --warm"
  for _ in $(seq 1 40); do up && break; sleep 0.5; done
  up || { echo "betaXiv did not start; see ./betaxiv.sh logs" >&2; exit 1; }
  echo "Loading the local model…"
  local st=""
  for _ in $(seq 1 120); do  # about 10 s, longer the first time
    st="$(curl -s "$URL/api/status" | sed -n 's/.*"model": *"\([a-z]*\)".*/\1/p')"
    case "$st" in ready|failed|missing) break ;; esac; sleep 0.5
  done
  case "$st" in
    ready) echo "betaXiv runs on this Mac (local mode) at $URL, local model loaded" ;;
    missing) echo "betaXiv runs on this Mac (local mode), but the local model isn't downloaded: ./betaxiv.sh offline-setup" ;;
    *) echo "betaXiv runs on this Mac (local mode), but the local model did not load (is llama.cpp installed? ./betaxiv.sh offline-setup)" ;;
  esac
}
remote_start() {
  if local_mode; then local_start; return; fi
  need tmux "Install it with: brew install tmux"
  ts_start  # for the way through Tailscale
  if running; then echo "betaXiv (on $REMOTE) is open at $URL"; return; fi
  if up; then echo "Something else is already serving $URL. Stop it first, or set BETAXIV_PORT." >&2; exit 1; fi
  tmux new-session -d -s "$SESSION" -c "$DIR" "export PATH='$PATH'; exec '$DIR/betaxiv.sh' tunnel"
  for _ in $(seq 1 100); do up && break; sleep 0.5; done  # offline here takes ~20-30 s to take over
  if up; then echo "betaXiv (on $REMOTE) is open at $URL"; else echo "Could not reach $REMOTE yet; see ./betaxiv.sh logs" >&2; exit 1; fi
}

# macOS: compile app/betaXiv.applescript into ~/Applications/betaXiv.app (paths are baked in,
# so run it again if you move this folder) and put a shortcut on the Desktop.
build_app() {
  local dest="$HOME/Applications/betaXiv.app" tmp
  tmp="$(mktemp -d)"
  mkdir -p "$HOME/Applications"
  rm -rf "$dest"
  if command -v swiftc >/dev/null 2>&1 && [ "${BETAXIV_APP:-}" != applescript ]; then
    # the panel (app/betaXiv.swift): needs the Xcode Command Line Tools (xcode-select --install)
    mkdir -p "$dest/Contents/MacOS" "$dest/Contents/Resources"
    swiftc -parse-as-library -O -swift-version 5 -target "$(uname -m)-apple-macos13" \
      "$DIR/app/betaXiv.swift" -o "$dest/Contents/MacOS/betaXiv" || { echo "Building the app failed." >&2; exit 1; }
    cat > "$dest/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>betaXiv</string>
  <key>CFBundleDisplayName</key><string>betaXiv</string>
  <key>CFBundleIdentifier</key><string>io.github.betaxiv.panel</string>
  <key>CFBundleExecutable</key><string>betaXiv</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>BetaxivScript</key><string>$DIR/betaxiv.sh</string>
  <key>BetaxivURL</key><string>$URL</string>
</dict></plist>
PLIST
    local icns="$dest/Contents/Resources/AppIcon.icns"
  else
    # no Swift compiler: a simpler dialog version (app/betaXiv.applescript)
    need osacompile "This works on macOS only."
    sed -e "s|__BETAXIV_SH__|$DIR/betaxiv.sh|" -e "s|__BETAXIV_URL__|$URL|" "$DIR/app/betaXiv.applescript" > "$tmp/s.applescript"
    osacompile -o "$dest" "$tmp/s.applescript"
    rm -f "$dest/Contents/Resources/Assets.car"  # holds the default icon, which newer macOS prefers
    plutil -remove CFBundleIconName "$dest/Contents/Info.plist" 2>/dev/null || true
    local icns="$dest/Contents/Resources/applet.icns"
  fi
  # icon: app/icon.png (rendered from app/icon.svg) → .icns
  if [ -f "$DIR/app/icon.png" ]; then
    mkdir -p "$tmp/i.iconset"
    for s in 16 32 128 256 512; do
      sips -z $s $s "$DIR/app/icon.png" --out "$tmp/i.iconset/icon_${s}x${s}.png" >/dev/null
      sips -z $((s*2)) $((s*2)) "$DIR/app/icon.png" --out "$tmp/i.iconset/icon_${s}x${s}@2x.png" >/dev/null
    done
    iconutil -c icns "$tmp/i.iconset" -o "$icns"
  fi
  codesign --force --sign - "$dest" >/dev/null 2>&1 || true  # (re-)sign after editing the bundle
  touch "$dest"
  rm -rf "$tmp"
  osascript -e "tell application \"Finder\" to if not (exists file \"betaXiv\" of desktop) then make alias file to (POSIX file \"$dest\") at desktop with properties {name:\"betaXiv\"}" >/dev/null 2>&1 || true
  echo "Built $dest (shortcut on your Desktop). Drag it to the Dock to keep it there."
}

if [ -n "$REMOTE" ]; then
  case "${1:-status}" in
    start|restart) [ "${1}" = restart ] && stop; remote_start; exit ;;
    tunnel) tunnel; exit ;;
    server-signin) exec ssh -t "$REMOTE" "cd ${BETAXIV_REMOTE_DIR:-betaxiv} && ./betaxiv.sh claude-signin" ;;
    server-save-token) exec ssh -t "$REMOTE" "cd ${BETAXIV_REMOTE_DIR:-betaxiv} && ./betaxiv.sh claude-save" ;;
    status) if running; then echo "betaXiv is running at $URL (on $REMOTE, through a tunnel)"; else echo "betaXiv is not open here (it runs on $REMOTE)"; fi; exit ;;
    # control betaXiv on the remote machine (ssh straight there, else through Tailscale like the tunnel)
    server-logs|server-status|server-start|server-restart|server-stop|server-update)
      rcmd="cd ${BETAXIV_REMOTE_DIR:-betaxiv} && "
      case "$1" in
        server-logs) rcmd+="./betaxiv.sh logs | tail -60" ;;
        server-status) rcmd+='if ./betaxiv.sh status | grep -q "is running"; then echo running; else echo stopped; fi; git log -1 --format="version %h, %cs"' ;;
        server-start) rcmd+="./betaxiv.sh start" ;;
        server-restart) rcmd+="./betaxiv.sh restart" ;;
        server-stop) rcmd+="./betaxiv.sh stop" ;;
        server-update) rcmd+="git pull --ff-only && ./betaxiv.sh restart" ;;
      esac
      sshopts=(-o BatchMode=yes -o ConnectTimeout=8)
      ssh "${sshopts[@]}" "$REMOTE" "$rcmd" 2>/dev/null || {
        ts="$(ts_cli)" && [ -n "${BETAXIV_REMOTE_TS:-}" ] && ssh "${sshopts[@]}" -o "ProxyCommand=$ts nc $BETAXIV_REMOTE_TS 22" "$REMOTE" "$rcmd"; } \
        || { echo "Could not reach $REMOTE" >&2; exit 1; }
      if [ "$1" = server-stop ]; then stop >/dev/null; fi  # nothing to open any more
      if [ "$1" = server-start ]; then remote_start >/dev/null; fi
      exit ;;
  esac
  start() { remote_start; }
fi
case "${1:-status}" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) if running; then echo "betaXiv is running at $URL (tmux session '$SESSION')"; else echo "betaXiv is not running"; fi ;;
  logs) running && tmux capture-pane -p -t "$SESSION" -S -200 || echo "betaXiv is not running" ;;
  attach) tmux attach -t "$SESSION" ;;
  open) start; open "$URL" 2>/dev/null || xdg-open "$URL" 2>/dev/null || echo "Open $URL" ;;
  app) build_app ;;
  where) echo "$REMOTE" ;;
  claude-signin) claude_signin ;;
  offline-setup) offline_setup ;;
  local-on) mkdir -p "$DIR/data"
            if [ -n "$REMOTE" ] && ! local_mode && online; then  # last chance to get the newest offline papers
              python3 "$DIR/server.py" --sync || echo "(Some papers could not be copied; local mode has what is here.)"
            fi
            [ -f "$DIR/data/sync.pid" ] && kill "$(cat "$DIR/data/sync.pid")" 2>/dev/null || true
            touch "$LOCAL_FLAG"; running && tmux kill-session -t "$SESSION"; sleep 1; local_start ;;
  local-off) rm -f "$LOCAL_FLAG"; running && tmux kill-session -t "$SESSION"; sleep 1
             if [ -z "$REMOTE" ]; then echo "Local mode off"; exit; fi
             if (remote_start); then  # a subshell: remote_start exits when it cannot connect
               python3 "$DIR/server.py" --sync || echo "The rest syncs by itself while connected to $REMOTE."
             else
               echo "No connection to $REMOTE now: what you did in local mode syncs by itself once it can be reached."
             fi ;;
  local-status) if local_mode; then echo on; else echo off; fi ;;
  claude-save) claude_save ;;  # only the paste-and-save step  # the machine betaXiv runs on, empty if this one (for the Mac app)
  phone) running || start; osascript -l JavaScript "$DIR/app/phone-qr.js" "$URL" "$DIR/app/icon.png" ;;
  *) sed -n '2,15p' "$0"; exit 1 ;;
esac
