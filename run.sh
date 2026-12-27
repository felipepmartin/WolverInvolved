#!/usr/bin/env bash
# Starts WolverInvolved locally: the API server (port 5555) and the React UI (port 9000).
# Usage: ./run.sh            start, keeping your data
#        ./run.sh --reset    start from a fresh copy of the seed data
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
UI="$ROOT/pkg80246f5f/ui/react"
SERVER="$ROOT/server"

command -v node >/dev/null || { echo "Node.js 20.18+ is required (brew install node)."; exit 1; }

[ -d "$SERVER/node_modules" ] || (cd "$SERVER" && npm install)
[ -d "$UI/node_modules" ] || (cd "$UI" && npm ci)
[ -f "$UI/.env" ] || cp "$UI/.env.sample" "$UI/.env"

(cd "$SERVER" && node src/index.js "$@") &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null' EXIT INT TERM

echo
echo "  Open http://localhost:9000/local/wolverinvolved/uiservice/"
echo
cd "$UI" && npm run dev
