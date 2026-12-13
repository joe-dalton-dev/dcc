#!/usr/bin/env bash
# Spec E6-AC2: an unsigned request to a site behind Access is redirected to the Access login, or refused.
# A 301 to https://dcc.joedalton.us/ is also accepted (the old table names dm. and table., spec U1-AC3). It must never be served (200) or fail with a server error.
set -euo pipefail
url="${1:?usage: smoke-access.sh <url>}"
host="${ACCESS_HOST:-little-flower-b346.cloudflareaccess.com}"
# A new custom domain can take a few minutes to get its certificate: retry while nothing answers (code 000).
for attempt in $(seq 1 20); do
  read -r code location < <(curl -s -o /dev/null --max-time 20 -w '%{http_code} %{redirect_url}\n' "$url" || true)
  [ "${code:-000}" != 000 ] && break
  echo "waiting for $url (attempt $attempt)"; sleep 15
done
case "$code" in
  302 | 303 | 307)
    if [[ "$location" == "https://$host/"* ]]; then echo "ok: $url -> Access login ($code)"; exit 0; fi
    echo "FAIL: $url redirects to $location, not to $host"; exit 1 ;;
  301 | 308)
    # Spec D1-AC3, U1-AC3: an old table name may redirect to the new one (the Worker answers before Access).
    if [[ "$location" == "https://dcc.joedalton.us/"* ]]; then echo "ok: $url -> $location ($code)"; exit 0; fi
    echo "FAIL: $url redirects to $location"; exit 1 ;;
  401 | 403) echo "ok: $url refused ($code)"; exit 0 ;;
  *) echo "FAIL: $url answered $code to an unsigned request"; exit 1 ;;
esac
