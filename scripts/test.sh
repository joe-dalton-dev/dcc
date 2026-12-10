#!/usr/bin/env bash
# Build, then run every suite. Exit 0 only if all pass (docs/ARCHITECTURE.md).
#   1. node build.mjs
#   2. node --test on tests/unit/*.test.mjs
#   3. every tests/e2e/<page>/test_*.py against dist/<page>.html
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
mkdir -p reports

declare -a NAMES=() RESULTS=()
fails=0
record() { NAMES+=("$1"); RESULTS+=("$2"); [ "$2" = PASS ] || fails=$((fails + 1)); }

echo "== build"
if node build.mjs; then record "build" PASS; else record "build" FAIL; fi

echo "== unit tests"
shopt -s nullglob
units=(tests/unit/*.test.mjs tests/unit/**/*.test.mjs)
if [ ${#units[@]} -eq 0 ]; then
  echo "no unit tests found under tests/unit/"
  record "unit (none found)" MISSING
else
  # Node 22 treats a bare directory argument as a module, so pass the files themselves
  if node --test "${units[@]}"; then record "unit (${#units[@]} files)" PASS; else record "unit (${#units[@]} files)" FAIL; fi
fi

echo "== e2e tests"
e2e=(tests/e2e/*/test_*.py)
if [ ${#e2e[@]} -eq 0 ]; then
  echo "no e2e tests found under tests/e2e/"
  record "e2e (none found)" MISSING
fi
for t in "${e2e[@]}"; do
  page="$(basename "$(dirname "$t")")"
  target="$ROOT/dist/$page.html"
  [ "$page" = site ] && target="$ROOT/dist/site"
  echo "-- $t  ($target)"
  if [ ! -e "$target" ]; then echo "missing $target"; record "$t" FAIL; continue; fi
  if python3 "$t" "$target"; then record "$t" PASS; else record "$t" FAIL; fi
done

echo
echo "== summary"
for i in "${!NAMES[@]}"; do printf '%-8s %s\n' "${RESULTS[$i]}" "${NAMES[$i]}"; done
if [ "$fails" -eq 0 ]; then echo "ALL PASSED"; else echo "$fails suite(s) not passing"; fi
[ "$fails" -eq 0 ]
