#!/usr/bin/env bash
# Spec E1 in CI step 6: run each Worker in workerd (wrangler dev, local only) and check its headers.
# The demo must answer 200 with the demo headers; the table, with no Access token, 403 with the table headers.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
node build.mjs >/dev/null
export WRANGLER_SEND_METRICS=false
pids=()
# Each wrangler dev runs in its own process group, so cleanup stops wrangler and workerd, not just npx.
cleanup() { for p in "${pids[@]}"; do kill -- "-$p" 2>/dev/null || true; done; }
trap cleanup EXIT

start() { # site port
  if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$2/"; then echo "port $2 is already in use"; return 1; fi
  setsid npx wrangler dev -c "wrangler/$1.json" --local --port "$2" --ip 127.0.0.1 >"/tmp/wrangler-$1.log" 2>&1 &
  pids+=($!)
  for _ in $(seq 60); do
    if curl -s -o /dev/null "http://127.0.0.1:$2/"; then return 0; fi
    sleep 1
  done
  echo "wrangler dev for $1 did not start"; cat "/tmp/wrangler-$1.log"; return 1
}

expect() { # site url status
  local code
  code=$(curl -s -o /dev/null --max-time 20 -w '%{http_code}' "$2")
  if [ "$code" != "$3" ]; then echo "FAIL $1 $2: HTTP $code, expected $3"; return 1; fi
  node scripts/check-headers.mjs "$2" "$1"
}

start demo 8787
start table 8788
fails=0
for path in / /site.css /fonts/OFL.txt /missing; do
  want=200; [ "$path" = /missing ] && want=404
  expect demo "http://127.0.0.1:8787$path" "$want" || fails=$((fails + 1))
done
for path in / /site.css; do
  expect table "http://127.0.0.1:8788$path" 403 || fails=$((fails + 1))
done
if [ "$fails" -ne 0 ]; then echo "header scan: $fails failure(s)"; exit 1; fi
echo "header scan: all passed"
