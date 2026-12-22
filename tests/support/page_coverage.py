#!/usr/bin/env python3
"""Page-script coverage gate (SPEC "F coverage and tests"; lead decisions from review-F4, decision 7).

Merges the Chromium V8 coverage the served suites wrote (reports/v8cov/<suite>-<pid>.json, from tests/support/v8cov.py:
test_builder and test_tracker with --base-url, and test_party), writes reports/page-coverage.json, prints a table and
exits 1 when a gated file is under 80% of its lines, or a suite's coverage is missing.

Gated (decision 7): every src/tracker/*.js and src/builder/builder.js, each file on its own, from the suites
combined; SPEC H coverage adds src/board/*.js and src/board/panels/*.js (test_board, H4, on the demo; test_board_table,
H2/H4-AC7, on the table: the table half of panels/members.js) and the table home script
src/site/table/table.js (test_table_home, H1). src/shared/dom.js is reported but not gated (decision 7 names only the tracker and builder files).
A served copy that differs from its source (dist/site is out of date) fails too: its line numbers would not match.

Usage: python3 tests/support/page_coverage.py [--allow-missing]   (after the three served suites)
"""
import glob
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from v8cov import OUT_DIR, ROOT, SERVED, SITE, executable_lines  # noqa: E402

THRESHOLD = 80.0
SUITES = ['test_builder', 'test_tracker', 'test_tracker_p', 'test_party', 'test_library', 'test_board', 'test_table_home',
          'test_board_table', 'test_kit', 'test_combat', 'test_x_loot_box', 'test_z_delete_live', 'test_z_board',
          'test_zb_board', 'test_zb_party', 'test_zd_builder', 'test_gc_clock', 'test_zf_board', 'test_zf_party']
REPORT = os.path.join(ROOT, 'reports', 'page-coverage.json')


def gated():
    board = glob.glob(os.path.join(ROOT, 'src', 'board', '*.js')) + glob.glob(os.path.join(ROOT, 'src', 'board', 'panels', '*.js'))
    return sorted({os.path.relpath(f, ROOT) for f in glob.glob(os.path.join(ROOT, 'src', 'tracker', '*.js')) + board}
                  | {'src/builder/builder.js', 'src/library/page.js', 'src/library/stores.js', 'src/site/table/table.js',
                     'src/combat/board.js', 'src/combat/strip.js', 'src/kit/panel.js', 'src/clock/ui.js'})


def main(argv):
    allow_missing = '--allow-missing' in argv
    by_suite, problems = {}, []
    for f in sorted(glob.glob(os.path.join(OUT_DIR, '*.json'))):
        try:
            d = json.load(open(f))
        except (OSError, ValueError) as e:
            problems.append(f'unreadable {os.path.relpath(f, ROOT)}: {e}')
            continue
        if d.get('suite') not in SUITES:
            continue
        suite = by_suite.setdefault(d['suite'], {})
        for src, lines in (d.get('files') or {}).items():
            suite.setdefault(src, set()).update(lines)
    missing = [s for s in SUITES if s not in by_suite]
    if missing and not allow_missing:
        problems.append(f'no coverage from {", ".join(missing)} (run the builder and tracker suites with --base-url, '
                        'and the party suite, first)')
    served_of = {v: k for k, v in SERVED.items()}
    files, gate = {}, gated()
    for src in sorted(set(gate) | set(SERVED.values())):
        path = os.path.join(ROOT, src)
        if not os.path.exists(path):
            continue
        text = open(path, encoding='utf-8').read()
        copy = os.path.join(SITE, served_of[src].lstrip('/')) if src in served_of else None
        same = bool(copy) and os.path.exists(copy) and open(copy, encoding='utf-8').read() == text
        code = executable_lines(text)
        codeset = set(code)
        per = {s: sorted(codeset & by_suite[s].get(src, set())) for s in by_suite}
        hit = set().union(*per.values()) if per else set()
        pct = round(100.0 * len(hit) / len(code), 2) if code else 100.0
        uncovered = sorted(codeset - hit)
        files[src] = {
            'gated': src in gate, 'lines': len(code), 'covered': len(hit), 'pct': pct,
            'by_suite': {s: len(v) for s, v in per.items()},
            'served_copy_matches': same, 'uncovered_lines': uncovered,
        }
        if src in gate:
            if src not in served_of:
                problems.append(f'{src} is not served at a known path (tests/support/v8cov.py SERVED)')
            elif not same:
                problems.append(f'{src}: the served copy dist/site{served_of[src]} differs (run node build.mjs)')
            if pct < THRESHOLD:
                problems.append(f'{src}: {pct}% of {len(code)} lines, under {THRESHOLD:.0f}%')
    ok = not problems
    os.makedirs(os.path.dirname(REPORT), exist_ok=True)
    with open(REPORT, 'w') as f:
        json.dump({'threshold_pct': THRESHOLD, 'suites': sorted(by_suite), 'missing_suites': missing, 'ok': ok,
                   'problems': problems, 'files': files}, f, indent=1)
    print(f'page-script coverage (V8, lines), suites: {", ".join(sorted(by_suite)) or "none"}')
    for src, r in files.items():
        mark = ('ok  ' if r['pct'] >= THRESHOLD else 'LOW ') if r['gated'] else 'info'
        print(f'  {mark} {src:28} {r["pct"]:6.2f}%  {r["covered"]}/{r["lines"]}  {r["by_suite"]}')
    for p in problems:
        print('FAIL', p)
    print(f'wrote {os.path.relpath(REPORT, ROOT)}')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
