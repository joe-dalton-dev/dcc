#!/usr/bin/env bash
# Build, then run every suite. Exit 0 only if all pass (docs/ARCHITECTURE.md).
#   1. node build.mjs
#   2. node --test on tests/unit/*.test.mjs
#   3. every tests/e2e/<page>/test_*.py against dist/<page>.html (file mode; site: dist/site)
#   4. the builder, tracker and library suites again in served mode (spec F1-AC7): dist/site served by
#      tests/support/serve.py with the demo E1 headers, each suite given --base-url http://localhost:<port>/<page>/
#   5. the live party suite (spec F4): tests/e2e/party/test_party.py starts and stops `wrangler dev` with the demo
#      config itself (a free port, a temporary state folder and session key outside the repository); the DM board
#      suite (spec H4, tests/e2e/board/test_board.py) does the same, right after it; then the table parties and the
#      board's members panel on the table (spec H2, H4-AC7, tests/e2e/board-table/test_board_table.py) against
#      `wrangler dev` with the table config and a test Access setup
#   (the table library suite, tests/e2e/library/test_library_table.py, runs in step 3 with the library suites; it
#    starts the table app itself and ignores the dist/library.html argument)
#   The combat suite (spec M3, tests/e2e/combat/test_combat.py) runs against the tracker page in all three: file mode,
#   served mode (--base-url .../tracker/) and party mode (--party, its own wrangler dev)
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
mkdir -p reports

declare -a NAMES=() RESULTS=()
declare -A seen=()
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
  [ "$page" = party ] && continue # runs against wrangler dev, below
  [ "$page" = board ] && continue # runs against wrangler dev, below
  [ "$page" = board-table ] && continue # runs against wrangler dev (table), below
  [ "$page" = combat ] && continue # runs against dist/tracker.html, below
  target="$ROOT/dist/$page.html"
  [ "$page" = site ] && target="$ROOT/dist/site"
  [ "$page" = table ] && target="$ROOT/dist/site" # serves dist/site itself (spec H1-AC6)
  echo "-- $t  ($target)"
  if [ ! -e "$target" ]; then echo "missing $target"; record "$t" FAIL; continue; fi
  if python3 "$t" "$target"; then record "$t" PASS; else record "$t" FAIL; fi
done
# Spec M3: the combat board and the mob strip live on the tracker page
t=tests/e2e/combat/test_combat.py
echo "-- $t  ($ROOT/dist/tracker.html)"
if python3 "$t" "$ROOT/dist/tracker.html"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec X4-AC4: the mob's system AI text on the DM board (tracker page)
t=tests/e2e/combat/test_x_board_aitext.py
echo "-- $t  ($ROOT/dist/tracker.html)"
if python3 "$t" "$ROOT/dist/tracker.html"; then record "$t" PASS; else record "$t" FAIL; fi

echo "== e2e tests, served mode"
SERVE=tests/support/serve.py
SERVED_PAGES=(builder tracker library) # as CI step 5 (served mode); library: spec L2
if [ ! -f "$SERVE" ]; then
  echo "served mode SKIPPED: $SERVE not found (it serves dist/site with the demo headers; spec F1-AC7)"
  NAMES+=("e2e served mode ($SERVE missing)"); RESULTS+=(SKIP)
else
  port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
  python3 "$SERVE" dist/site --port "$port" > reports/serve.log 2>&1 &
  serve_pid=$!
  trap 'kill "$serve_pid" 2>/dev/null' EXIT
  up=0
  for _ in $(seq 1 50); do
    if python3 -c "import urllib.request,sys; urllib.request.urlopen('http://localhost:$port/', timeout=1)" 2>/dev/null; then up=1; break; fi
    if ! kill -0 "$serve_pid" 2>/dev/null; then break; fi
    sleep 0.2
  done
  if [ "$up" -ne 1 ]; then
    echo "served mode: $SERVE did not start on port $port (see reports/serve.log)"
    record "e2e served mode (server did not start)" FAIL
  else
    for page in "${SERVED_PAGES[@]}"; do
      main="tests/e2e/$page/test_$page.py"
      url="http://localhost:$port/$page/"
      if [ ! -f "$main" ]; then echo "missing $main"; record "$main (served)" FAIL; continue; fi
      # every suite of the page, the page's own first (the tracker also has test_tracker_p.py, spec P, and
      # test_kit.py, spec K2)
      for t in "$main" tests/e2e/"$page"/test_*.py; do
        [ -n "${seen[$t]:-}" ] && continue
        seen[$t]=1
        echo "-- $t  ($url)"
        if python3 "$t" --base-url "$url"; then record "$t (served)" PASS; else record "$t (served)" FAIL; fi
      done
    done
    # Spec M3: the combat suite in served mode (this-device), on the tracker page
    t=tests/e2e/combat/test_combat.py; url="http://localhost:$port/tracker/"; echo "-- $t  ($url)"
    if python3 "$t" --base-url "$url"; then record "$t (served)" PASS; else record "$t (served)" FAIL; fi
  fi
  kill "$serve_pid" 2>/dev/null
  wait "$serve_pid" 2>/dev/null
  trap - EXIT
fi

echo "== e2e tests, live party (wrangler dev)"
PARTY=tests/e2e/party/test_party.py
if [ ! -f "$PARTY" ]; then
  echo "missing $PARTY"
  record "$PARTY" FAIL
elif python3 "$PARTY"; then record "$PARTY" PASS; else record "$PARTY" FAIL; fi
# Spec W1: the claimed player's four tabs (its own wrangler dev, like the party suite)
t=tests/e2e/party/test_player_tabs.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec W2: the claimed player's Fight tab: targets, the confirm bar, the item sheet, inventory (its own wrangler dev)
t=tests/e2e/party/test_player_fight.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec X4-AC3, AC4: system AI text on the player's Fight tab (its own wrangler dev)
t=tests/e2e/party/test_x_player_aitext.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec X5-AC5: the Hotlist cap and pocket slots on the player's Fight tab (its own wrangler dev)
t=tests/e2e/party/test_x5_fight_pockets.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec ZA2-AC6, ZA5: the GM's tab names and the phone Fight and Gear tabs (its own wrangler dev)
t=tests/e2e/party/test_z_party.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec ZB: the second review pass on the player screen (its own wrangler dev)
t=tests/e2e/party/test_zb_party.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec ZC: the third review pass on the player screen (its own wrangler dev)
t=tests/e2e/party/test_zc_party.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec ZF4-ZF7: the player page on one phone screen (its own wrangler dev)
t=tests/e2e/party/test_zf_party.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec M3: the combat suite in party mode (it starts its own wrangler dev, like the party suite)
t=tests/e2e/combat/test_combat.py; echo "-- $t  (--party)"
if python3 "$t" --party; then record "$t (party)" PASS; else record "$t (party)" FAIL; fi

echo "== e2e tests, DM board (wrangler dev)"
BOARD=tests/e2e/board/test_board.py
if [ ! -f "$BOARD" ]; then
  echo "missing $BOARD"
  record "$BOARD" FAIL
elif python3 "$BOARD"; then record "$BOARD" PASS; else record "$BOARD" FAIL; fi
# Spec V3-AC2/AC3: the board's invite strip, demo and table (it starts its own wrangler dev servers)
t=tests/e2e/board/test_board_invite.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec J2: the party code on the strips and the /join/ page, demo and table (its own wrangler dev servers)
t=tests/e2e/board/test_join.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec ZA2-AC5, ZA4: the board's header, the Level up panel, Start fight and the End confirm (its own wrangler dev)
t=tests/e2e/board/test_z_board.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec ZB: the second review pass on the DM board (its own wrangler dev)
t=tests/e2e/board/test_zb_board.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec ZC: the third review pass on the DM board (its own wrangler dev)
t=tests/e2e/board/test_zc_board.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec ZE: one DM header (dm-bar) with a small game code button, board and party page on the table (its own wrangler dev)
t=tests/e2e/board/test_ze_header.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec ZF1-ZF3: the DM board's tile row, Arrange, the fight view and the phone header (its own wrangler dev)
t=tests/e2e/board/test_zf_board.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec GC: the game clock in the header, the DM board tile and the player's Sheet tab (its own wrangler dev)
t=tests/e2e/board/test_gc_clock.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi
# Spec ZA7-AC1: the spoils card after End combat (its own wrangler dev)
t=tests/e2e/combat/test_z7_spoils.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi

echo "== e2e tests, table parties and the board on the table (wrangler dev, table config)"
BOARD_TABLE=tests/e2e/board-table/test_board_table.py
if [ ! -f "$BOARD_TABLE" ]; then
  echo "missing $BOARD_TABLE"
  record "$BOARD_TABLE" FAIL
elif python3 "$BOARD_TABLE"; then record "$BOARD_TABLE" PASS; else record "$BOARD_TABLE" FAIL; fi
# Spec Z: the delete pop-up on the Sheet tab, the board and the GM's party card, against wrangler dev (table)
t=tests/e2e/board-table/test_z_delete_live.py; echo "-- $t"
if python3 "$t"; then record "$t" PASS; else record "$t" FAIL; fi

echo "== page-script coverage (review-F4 decision 7, SPEC H coverage: 80% of lines per gated page file)"
if python3 tests/support/page_coverage.py; then record "page-script coverage" PASS; else record "page-script coverage" FAIL; fi

echo
echo "== summary"
for i in "${!NAMES[@]}"; do printf '%-8s %s\n' "${RESULTS[$i]}" "${NAMES[$i]}"; done
if [ "$fails" -eq 0 ]; then echo "ALL PASSED"; else echo "$fails suite(s) not passing"; fi
[ "$fails" -eq 0 ]
