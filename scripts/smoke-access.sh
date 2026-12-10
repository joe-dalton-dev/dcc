#!/usr/bin/env bash
# Spec E6-AC2: an unsigned request to a site behind Access is redirected to the Access login, or refused.
# It must never be served (200) or fail with a server error.
set -euo pipefail
url="${1:?usage: smoke-access.sh <url>}"
host="${ACCESS_HOST:-little-flower-b346.cloudflareaccess.com}"
read -r code location < <(curl -s -o /dev/null --max-time 20 -w '%{http_code} %{redirect_url}\n' "$url")
case "$code" in
  302 | 303 | 307)
    if [[ "$location" == "https://$host/"* ]]; then echo "ok: $url -> Access login ($code)"; exit 0; fi
    echo "FAIL: $url redirects to $location, not to $host"; exit 1 ;;
  401 | 403) echo "ok: $url refused ($code)"; exit 0 ;;
  *) echo "FAIL: $url answered $code to an unsigned request"; exit 1 ;;
esac
