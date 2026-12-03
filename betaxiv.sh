#!/usr/bin/env bash
# Keep betaXiv running in a tmux session.
#   ./betaxiv.sh start     start it in the background (does nothing if it is already running)
#   ./betaxiv.sh stop      stop it
#   ./betaxiv.sh restart   stop, then start (e.g. after pulling a new version)
#   ./betaxiv.sh status    is it running?
#   ./betaxiv.sh logs      show the server's recent output
#   ./betaxiv.sh attach    watch it live (detach again with Ctrl-b d)
#   ./betaxiv.sh open      start if needed, then open it in your browser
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
up() { curl -fsS -o /dev/null "$URL/" 2>/dev/null; }

start() {
  need tmux "Install it with: brew install tmux"
  need python3 "Install Python 3.9 or newer."
  if running; then echo "betaXiv is already running at $URL"; return; fi
  if up; then echo "Something else is already serving $URL. Stop it first, or set BETAXIV_PORT." >&2; exit 1; fi
  # Restart the server if it ever exits, so it keeps running until you stop it.
  tmux new-session -d -s "$SESSION" -c "$DIR" \
    "export PATH='$PATH'; while true; do python3 -u server.py --port $PORT; echo 'betaXiv exited, restarting in 3 s (./betaxiv.sh stop to stop)'; sleep 3; done"
  for _ in $(seq 1 30); do up && break; sleep 0.5; done
  if up; then echo "betaXiv is running at $URL"; else echo "betaXiv did not come up yet; see ./betaxiv.sh logs" >&2; exit 1; fi
}

stop() {
  if running; then tmux kill-session -t "$SESSION"; echo "betaXiv stopped"; else echo "betaXiv is not running"; fi
}

case "${1:-status}" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) if running; then echo "betaXiv is running at $URL (tmux session '$SESSION')"; else echo "betaXiv is not running"; fi ;;
  logs) running && tmux capture-pane -p -t "$SESSION" -S -200 || echo "betaXiv is not running" ;;
  attach) tmux attach -t "$SESSION" ;;
  open) start; open "$URL" 2>/dev/null || xdg-open "$URL" 2>/dev/null || echo "Open $URL" ;;
  *) sed -n '2,10p' "$0"; exit 1 ;;
esac
