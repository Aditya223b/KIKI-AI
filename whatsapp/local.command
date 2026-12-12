#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
export KIKI_SIGNUP_PORT=3086
export KIKI_WORKER_TOKEN="$(node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))")"
export TTS_PROVIDER="${TTS_PROVIDER:-sarvam}"
export KIKI_BIND_HOST=127.0.0.1 PORT=3087 DATA_DIR="$PWD/data/whatsapp-demo" KIKI_API_URL=http://127.0.0.1:3087
if lsof -iTCP:"$PORT" -sTCP:LISTEN -t >/dev/null; then
  echo "Port $PORT is already in use. Close the previous demo before restarting."
  exit 1
fi
node server/index.js &
api_pid=$!
trap 'kill "$api_pid" 2>/dev/null || true' EXIT
for i in {1..50}; do
  if curl -fsS "$KIKI_API_URL/api/status" >/dev/null 2>&1; then break; fi
  kill -0 "$api_pid"
  sleep .2
done
curl -fsS "$KIKI_API_URL/api/status" >/dev/null
cd whatsapp
npm start
