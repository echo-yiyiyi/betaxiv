#!/usr/bin/env bash
# Double-click in Finder: starts betaXiv in the background (tmux) and opens it in your browser.
# The server keeps running after this window closes.
"$(dirname "$0")/betaxiv.sh" open
