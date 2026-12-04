#!/usr/bin/env bash
# Aegis launcher for macOS / Linux.  Run:  ./start-mac-linux.sh   (or: bash start-mac-linux.sh)
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Download the LTS version from https://nodejs.org and run this script again."
  exit 1
fi
if [ ! -d node_modules ]; then
  echo "First run: installing dependencies. This takes about a minute..."
  npm install || { echo "npm install failed. Check your internet connection and try again."; exit 1; }
fi
PORT="${PORT:-3000}"
( sleep 3; if command -v open >/dev/null; then open "http://localhost:$PORT"; elif command -v xdg-open >/dev/null; then xdg-open "http://localhost:$PORT"; fi ) >/dev/null 2>&1 &
npm start
