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
# Set BETAXIV_PORT to use another port (default 8787).
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${BETAXIV_PORT:-8787}"
SESSION="betaxiv"
URL="http://localhost:$PORT"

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
    "export PATH='$PATH'; while true; do $awake python3 -u server.py --port $PORT; echo 'betaXiv exited, restarting in 3 s (./betaxiv.sh stop to stop)'; sleep 3; done"
  for _ in $(seq 1 30); do up && break; sleep 0.5; done
  if up; then echo "betaXiv is running at $URL"; else echo "betaXiv did not come up yet; see ./betaxiv.sh logs" >&2; exit 1; fi
}

stop() {
  if running; then tmux kill-session -t "$SESSION"; echo "betaXiv stopped"; else echo "betaXiv is not running"; fi
}

# macOS: compile app/betaXiv.applescript into ~/Applications/betaXiv.app (paths are baked in,
# so run it again if you move this folder) and put a shortcut on the Desktop.
build_app() {
  need osacompile "This works on macOS only."
  local dest="$HOME/Applications/betaXiv.app" tmp
  tmp="$(mktemp -d)"
  sed -e "s|__BETAXIV_SH__|$DIR/betaxiv.sh|" -e "s|__BETAXIV_URL__|$URL|" "$DIR/app/betaXiv.applescript" > "$tmp/s.applescript"
  mkdir -p "$HOME/Applications"
  rm -rf "$dest"
  osacompile -o "$dest" "$tmp/s.applescript"
  # icon: app/icon.png (rendered from app/icon.svg) → .icns
  if [ -f "$DIR/app/icon.png" ]; then
    mkdir -p "$tmp/i.iconset"
    for s in 16 32 128 256 512; do
      sips -z $s $s "$DIR/app/icon.png" --out "$tmp/i.iconset/icon_${s}x${s}.png" >/dev/null
      sips -z $((s*2)) $((s*2)) "$DIR/app/icon.png" --out "$tmp/i.iconset/icon_${s}x${s}@2x.png" >/dev/null
    done
    iconutil -c icns "$tmp/i.iconset" -o "$dest/Contents/Resources/applet.icns"
    rm -f "$dest/Contents/Resources/Assets.car"  # holds the default icon, which newer macOS prefers
    plutil -remove CFBundleIconName "$dest/Contents/Info.plist" 2>/dev/null || true
  fi
  codesign --force --sign - "$dest" >/dev/null 2>&1 || true  # re-sign after editing the bundle
  touch "$dest"
  rm -rf "$tmp"
  osascript -e "tell application \"Finder\" to if not (exists file \"betaXiv\" of desktop) then make alias file to (POSIX file \"$dest\") at desktop with properties {name:\"betaXiv\"}" >/dev/null 2>&1 || true
  echo "Built $dest (shortcut on your Desktop). Drag it to the Dock to keep it there."
}

case "${1:-status}" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) if running; then echo "betaXiv is running at $URL (tmux session '$SESSION')"; else echo "betaXiv is not running"; fi ;;
  logs) running && tmux capture-pane -p -t "$SESSION" -S -200 || echo "betaXiv is not running" ;;
  attach) tmux attach -t "$SESSION" ;;
  open) start; open "$URL" 2>/dev/null || xdg-open "$URL" 2>/dev/null || echo "Open $URL" ;;
  app) build_app ;;
  phone) running || start; osascript -l JavaScript "$DIR/app/phone-qr.js" "$URL" "$DIR/app/icon.png" ;;
  *) sed -n '2,11p' "$0"; exit 1 ;;
esac
