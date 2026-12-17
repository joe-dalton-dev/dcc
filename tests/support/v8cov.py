"""Page-script coverage from Chromium's V8 (SPEC "F coverage and tests"; lead decisions from review-F4, decision 7).

The served builder, tracker and party suites call `track(ctx)` on every browser context they make. Each page of a
tracked context gets a CDP session with `Profiler.startPreciseCoverage` (call counts, block detail) before it loads
anything. V8 drops a document's scripts once the page navigates away, and `Profiler.takePreciseCoverage` reports and
resets only what ran since the last take, so a snapshot is taken (and merged) before the suite can lose one:
  - before `Page.goto`, `reload`, `go_back`, `go_forward` and `set_content`;
  - before `Page.close`, `BrowserContext.close` and `Browser.close`;
  - at exit, for pages still open.
(Those methods are wrapped once, here.) A navigation the page starts itself (a click that sets `location`) loses the
counts of the old document since the last snapshot; CDP can't be asked during a navigation request without stalling
it, so that small part is not counted (it errs low, never high).
A snapshot is mapped to source lines at once. A served script maps to its source file by URL path (SERVED below:
dist/site is a copy of src, checked when the report is merged); a line is covered when any non-blank character on it
ran (V8's innermost range with a count above 0), the same rule c8 and v8-to-istanbul use. Lines that are blank or
only a comment are not counted.

Each process writes reports/v8cov/<suite>-<pid>.json ({suite, files: {src path: [covered line numbers]}}) at exit;
a suite's main process calls `reset()` first so an old run never counts. tests/support/page_coverage.py merges the
three suites, writes reports/page-coverage.json and fails under 80% of lines per gated file.
"""
import atexit
import glob
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT_DIR = os.path.join(ROOT, 'reports', 'v8cov')
SITE = os.path.join(ROOT, 'dist', 'site')
# served path -> source file (repository-relative); dist/site holds verbatim copies (SPEC F1-AC1)
SERVED = {
    '/tracker/tracker.js': 'src/tracker/tracker.js',
    '/tracker/local.js': 'src/tracker/local.js',
    '/tracker/party.js': 'src/tracker/party.js',
    '/tracker/panels.js': 'src/tracker/panels.js',
    '/builder/builder.js': 'src/builder/builder.js',
    '/js/dom.js': 'src/shared/dom.js',
    '/library/page.js': 'src/library/page.js',
    '/library/stores.js': 'src/library/stores.js',
    '/kit/panel.js': 'src/kit/panel.js',
    '/clock/ui.js': 'src/clock/ui.js',  # spec GC: the game clock header and tile (test_gc_clock)
    '/table/table.js': 'src/site/table/table.js',  # SPEC H coverage: the table home script (test_table_home, H1)
}
# SPEC H4: the DM board's scripts, served under /board/ as copies of src/board/ (the board suite's reading H5)
for _dir, _sub in (('src/board', ''), ('src/board/panels', 'panels/')):
    for _f in sorted(glob.glob(os.path.join(ROOT, _dir, '*.js'))):
        SERVED[f'/board/{_sub}{os.path.basename(_f)}'] = f'{_dir}/{os.path.basename(_f)}'
COMBAT_SOURCES = ['src/combat/board.js', 'src/combat/strip.js']  # spec M3-AC8 (wherever the build serves them)


def discover_combat():
    """Map the served copies of the M3 page scripts by content: any .js under dist/site identical to the source."""
    for src in COMBAT_SOURCES:
        f = os.path.join(ROOT, src)
        if src in SERVED.values() or not os.path.exists(f):
            continue
        text = open(f, encoding='utf-8').read()
        for copy in sorted(glob.glob(os.path.join(SITE, '**', os.path.basename(src)), recursive=True)):
            if open(copy, encoding='utf-8').read() == text:
                SERVED['/' + os.path.relpath(copy, SITE).replace(os.sep, '/')] = src
                break


discover_combat()
SUITE = os.path.splitext(os.path.basename(sys.argv[0] or 'suite'))[0]

_covered = {}  # src path -> set of covered line numbers (1-based)
_sessions = {}  # page -> CDP session
_sources = {}  # served path -> (text, line spans in UTF-16 units)
_installed = False


# ------------------------------------------------------------------ source lines
def executable_lines(text):
    """1-based numbers of the lines that hold code: not blank, not only a // or /* */ comment."""
    out, in_block = [], False
    for i, line in enumerate(text.split('\n'), 1):
        s = line.strip()
        if in_block:
            if '*/' in s:
                in_block = False
                rest = s.split('*/', 1)[1].strip()
                if rest and not rest.startswith('//'):
                    out.append(i)
            continue
        if not s or s.startswith('//'):
            continue
        if s.startswith('/*'):
            if '*/' not in s[2:]:
                in_block = True
                continue
            rest = s[2:].split('*/', 1)[1].strip()
            if not rest or rest.startswith('//'):
                continue
        out.append(i)
    return out


def _u16(s):
    return len(s.encode('utf-16-le')) // 2


def _spans(text):
    """For each line, the UTF-16 offsets of its first and past-last non-blank character (V8 counts UTF-16 units)."""
    spans, pos = [], 0
    for line in text.split('\n'):
        lead = _u16(line[:len(line) - len(line.lstrip())])
        body = _u16(line.strip())
        spans.append((pos + lead, pos + lead + body))
        pos += _u16(line) + 1
    return spans, pos


def _source(path):
    if path not in _sources:
        f = os.path.join(SITE, path.lstrip('/'))
        text = open(f, encoding='utf-8').read() if os.path.exists(f) else None
        _sources[path] = (text, _spans(text) if text is not None else None)
    return _sources[path]


def _path_of(url):
    if not url or '://' not in url:
        return None
    rest = url.split('://', 1)[1]
    path = '/' + rest.split('/', 1)[1] if '/' in rest else '/'
    return path.split('?', 1)[0].split('#', 1)[0]


def _absorb(result):
    """Add one takePreciseCoverage result to the covered lines."""
    for script in result.get('result', []):
        path = _path_of(script.get('url'))
        if path not in SERVED:
            continue
        text, sp = _source(path)
        if text is None:
            continue
        (spans, total) = sp
        ranges = [r for fn in script.get('functions', []) for r in fn.get('ranges', [])]
        # paint outer ranges first, inner ones over them: the innermost range decides each character's count
        ranges.sort(key=lambda r: (r['startOffset'], -r['endOffset']))
        ran = bytearray(total + 1)
        for r in ranges:
            a, b = max(0, r['startOffset']), min(total, r['endOffset'])
            if b > a:
                ran[a:b] = (b'\x01' if r['count'] > 0 else b'\x00') * (b - a)
        lines = _covered.setdefault(SERVED[path], set())
        for n, (a, b) in enumerate(spans, 1):
            if b > a and n not in lines and ran.find(b'\x01', a, b) >= 0:
                lines.add(n)


# ------------------------------------------------------------------ CDP sessions
def _snapshot(page):
    s = _sessions.get(page)
    if s is None:
        return
    try:
        _absorb(s.send('Profiler.takePreciseCoverage'))
    except Exception:  # noqa: BLE001  (page or browser already gone: nothing left to read)
        _sessions.pop(page, None)


def _attach(page):
    if page in _sessions:
        return
    try:
        s = page.context.new_cdp_session(page)
        s.send('Profiler.enable')
        s.send('Profiler.startPreciseCoverage', {'callCount': True, 'detailed': True})
        _sessions[page] = s
    except Exception:  # noqa: BLE001
        pass


def snapshot_all():
    for p in list(_sessions):
        _snapshot(p)


def _install():
    """Wrap new_page, the navigations and the close methods once, so every tracked page is covered start to end."""
    global _installed
    if _installed:
        return
    _installed = True
    from playwright.sync_api import Browser, BrowserContext, Page

    ctx_new_page = BrowserContext.new_page

    def new_page(self, *a, **k):
        p = ctx_new_page(self, *a, **k)
        if getattr(self, '_dcc_v8cov', False):
            _attach(p)
        return p
    BrowserContext.new_page = new_page

    def before(cls, name, drop=False):
        orig = getattr(cls, name)

        def wrapped(self, *a, **k):
            pages = [self] if cls is Page else (self.pages if cls is BrowserContext else
                                                [p for c in self.contexts for p in c.pages])
            for p in list(pages):
                _snapshot(p)
                if drop:
                    _sessions.pop(p, None)
            return orig(self, *a, **k)
        setattr(cls, name, wrapped)
    for name in ('goto', 'reload', 'go_back', 'go_forward', 'set_content'):
        before(Page, name)
    before(Page, 'close', drop=True)
    before(BrowserContext, 'close', drop=True)
    before(Browser, 'close', drop=True)
    atexit.register(write)


def track(ctx):
    """Collect V8 coverage for every page this context opens from now on."""
    _install()
    ctx._dcc_v8cov = True
    for p in ctx.pages:
        _attach(p)


# ------------------------------------------------------------------ output
def reset(suite=SUITE):
    """Remove this suite's files from an earlier run (call once, in the suite's main process)."""
    for f in glob.glob(os.path.join(OUT_DIR, f'{suite}-*.json')):
        try:
            os.remove(f)
        except OSError:
            pass


def write():
    snapshot_all()
    if not _covered:
        return None
    os.makedirs(OUT_DIR, exist_ok=True)
    out = os.path.join(OUT_DIR, f'{SUITE}-{os.getpid()}.json')
    with open(out, 'w') as f:
        json.dump({'suite': SUITE, 'files': {k: sorted(v) for k, v in sorted(_covered.items())}}, f)
    return out
