#!/usr/bin/env bash
# Delete one party with no public HTTP route (spec F3-AC16). Runbook: docs/RUNBOOK.md, "Delete a party (admin)".
#   bash scripts/admin-delete-party.sh <staging|demo> <partyId>
# How it reaches the party's object: it sets the Worker secret ADMIN_DELETE_PARTY to the party id; the Worker's cron
# trigger (every minute) asks that Party object to delete itself, as a GM delete does (sockets closed 4004, all
# storage deleted); then this script deletes the secret again. Needs a Cloudflare login or CLOUDFLARE_API_TOKEN.
# The id's shape is checked before anything is called. The secret is deleted again on any exit (success, failure,
# Ctrl-C), so no later cron run keeps calling the object. `demo` is production: it is refused unless
# CONFIRM_PRODUCTION=yes is set, and only the GM decides that (review-F3 decision 7).
set -euo pipefail

usage() {
  echo "usage: $0 <staging|demo> <partyId: 64 lowercase hex characters>" >&2
  exit 2
}

[ "$#" -eq 2 ] || usage
env_name="$1"
party_id="$2"
case "$env_name" in
  staging | demo) ;;
  *) usage ;;
esac
[[ "$party_id" =~ ^[0-9a-f]{64}$ ]] || usage
if [ "$env_name" = demo ] && [ "${CONFIRM_PRODUCTION:-}" != yes ]; then
  echo "Refusing: demo is production. Only with the GM's approval, run again with CONFIRM_PRODUCTION=yes." >&2
  exit 3
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
config="$ROOT/wrangler/$env_name.json"
wait_s="${ADMIN_DELETE_WAIT:-150}"

# Remove the secret on any exit, keeping the script's own exit status. A signal ends the script through exit, so the
# EXIT trap runs for Ctrl-C and kill too.
cleanup() {
  local status=$?
  trap - EXIT INT TERM HUP
  if npx wrangler secret delete ADMIN_DELETE_PARTY -c "$config" --force; then
    echo "ADMIN_DELETE_PARTY deleted from $env_name."
  else
    echo "Could not delete ADMIN_DELETE_PARTY from $env_name: delete it by hand (docs/RUNBOOK.md)." >&2
    [ "$status" -ne 0 ] || status=1
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

echo "Setting ADMIN_DELETE_PARTY on $env_name; the next cron run (within a minute) deletes the party."
# The id goes in on stdin with no trailing newline. Not through a pipe: with pipefail, printf's SIGPIPE when wrangler
# exits without reading would fail the run.
npx wrangler secret put ADMIN_DELETE_PARTY -c "$config" < <(printf '%s' "$party_id")
echo "Waiting ${wait_s}s for the cron run..."
sleep "$wait_s"
echo "Done. Check the Worker's logs for 'admin delete: party deleted' (or 'admin delete: no such party')."
