#!/usr/bin/env python3
"""Static and browser checks for SPEC Workstream ZA on the site's own pages: the busy page's wording (ZA1-AC4), the
tour (ZA3-AC4) and the shared colour tokens (ZA5-AC6). Written from docs/SPEC.md "Workstream ZA" and the pages as they
were before it (commit 0317882); nothing here reads the Z build.

Usage: node build.mjs && python3 tests/e2e/site/test_z_site.py [dist/site]
Writes reports/test_z_site.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

dist/site is served from 127.0.0.1 by tests/support/serve.py with the demo's E1 headers; any request to another
origin is aborted and recorded as a failure.

Readings (where the spec leaves a detail open):
ZS1 ZA1-AC4 busy.html: its text (tags stripped, spaces folded) holds "has used up today's share" (straight or curly
    apostrophe) and "midnight UTC", and never "free demo" or "No sign-in".
ZS2 ZA3-AC4 the steps are found by their ids today: builder steps step-path, step-lifepath, step-finish (/builder/);
    play step step-roll (/play/); the GM's steps step-tracker, step-live, step-join, step-round
    (/run/). Each step's tour-try links are the `a[data-testid=tour-try]` inside its tour-step.
ZS3 ZA3-AC4 "the time line": the element with class `time` (today `p.sub.time`); its text is exactly
    "Takes about 5 minutes.". "No sign-in" is in no text of the page.
ZS4 ZA3-AC4 "the final link": the last `a.back` or `a.go` link after the steps (inside the element holding #next)
    reads "Back to the front page" and links to "/". No link on the page reads "Open the tracker", and no link goes
    to /tracker/. "Start a party from the tracker" text: the page text no longer has "Start a live party" (the
    tracker's button) and does say "Run a game".
ZS5 ZA5-AC6 "the :root palette" is the custom properties declared in :root of src/site/site.css, src/tracker/tracker.css,
    src/builder/builder.css and src/library/library.css at commit 0317882 (listed in PALETTE with their light and dark
    colours). dist/site/css/tokens.css exists and declares each of them; none of the four page stylesheets declares
    `--ink:` any more. Every built HTML page that links one of those four stylesheets links /css/tokens.css before it.
    "Nothing changes on screen": on each such page, in light and in dark, a probe element coloured `var(--x)` computes
    to the same colour as before, for every palette variable.
"""
from html.parser import HTMLParser
import sys, os, re, json, traceback

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import serve  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = [a for a in sys.argv[1:] if not a.startswith('--')]
_arg = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/site'
SITE = _arg if os.path.isdir(_arg) else ROOT + '/dist/site'
REPORTS = ROOT + '/reports'
passed, failed, ERRORS = [], [], []

# ZS5: the palette at commit 0317882, name -> (light, dark); a single value is the same in both
PALETTE = {
    '--bg': ('#fff', '#150b0f'), '--ink': ('#1a1214', '#f7eef0'), '--mut': ('#6b5a5f', '#bda8af'),
    '--pan': ('#f7f1f2', '#21141a'), '--line': ('#e4d6d9', '#3c2731'), '--red': ('#d4163c', '#d4163c'),
    '--gold': ('#ffc929', '#ffc929'), '--gink': ('#2a1d00', '#2a1d00'), '--deep': ('#a80f2e', '#8c0c26'),
    '--blk': ('#141414', '#141414'), '--grn': ('#157a3d', '#2fb866'), '--yel': ('#f2b705', '#f2b705'),
    '--hred': ('#c8102e', '#e8294f'), '--hredt': ('#c8102e', '#ff6b86'), '--ok': ('#e3f5ea', '#12301f'),
    '--bad': ('#fde6ea', '#3a0f19'), '--blue': ('#2a6fdb', '#2a6fdb'), '--redtx': ('#d4163c', '#eb3d60'),
}
# which page stylesheet declared which variables before Z (a page is checked for the ones its own sheet had)
SHEETS = {
    '/site.css': ['--bg', '--ink', '--mut', '--pan', '--line', '--red', '--gold', '--gink'],
    '/tracker/tracker.css': ['--bg', '--ink', '--mut', '--pan', '--line', '--red', '--deep', '--gold', '--gink', '--blk',
                             '--grn', '--yel', '--hred', '--hredt', '--ok', '--bad', '--blue'],
    '/builder/builder.css': ['--bg', '--ink', '--mut', '--pan', '--line', '--red', '--redtx', '--deep', '--gold', '--gink'],
    '/library/library.css': ['--bg', '--ink', '--mut', '--pan', '--line', '--red', '--deep', '--gold', '--gink', '--blk',
                             '--grn', '--hredt', '--ok', '--bad'],
}
SHEET_FILES = {'/site.css': 'site.css', '/tracker/tracker.css': 'tracker/tracker.css',
               '/builder/builder.css': 'builder/builder.css', '/library/library.css': 'library/library.css'}
# pages served by this static server, path -> file, for the browser half of ZS5
PAGES = {'/': 'index.html', '/builder/': 'builder/index.html', '/builder/table.html': 'builder/table.html',
         '/tracker/': 'tracker/index.html', '/tracker/table.html': 'tracker/table.html', '/library/': 'library/index.html',
         '/library/table.html': 'library/table.html', '/board/': 'board/index.html', '/tour/': 'tour/index.html',
         '/join/': 'join/index.html', '/table/': 'table/index.html', '/table/run/': 'table/run/index.html',
         '/table/play/': 'table/play/index.html', '/busy.html': 'busy.html', '/maintenance.html': 'maintenance.html',
         '/holding.html': 'holding.html'}


def check(cid, cond, detail=''):
    if cond:
        passed.append(cid)
        print('PASS', cid, flush=True)
    else:
        d = str(detail)
        failed.append({'id': cid, 'detail': d[:800]})
        print('FAIL', cid, '::', d[:300], flush=True)
    return bool(cond)


def section(cid, f, *a, **k):
    try:
        return f(*a, **k)
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')
        return None


def read(rel):
    try:
        return open(os.path.join(SITE, rel), encoding='utf-8').read()
    except OSError:
        return None


class _Text(HTMLParser):
    """The page's visible text: everything outside <script> and <style>, as the browser would read it."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skip = 0
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style'):
            self.skip += 1

    def handle_endtag(self, tag):
        if tag in ('script', 'style') and self.skip:
            self.skip -= 1

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def text_of(html):
    p = _Text()
    p.feed(html or '')
    p.close()
    return re.sub(r'\s+', ' ', ' '.join(p.parts)).strip()


def rgb(hexv):
    h = hexv.lstrip('#')
    if len(h) == 3:
        h = ''.join(c * 2 for c in h)
    return f'rgb({int(h[0:2], 16)}, {int(h[2:4], 16)}, {int(h[4:6], 16)})'


# ------------------------------------------------------------------ ZA1-AC4 busy.html
def t_busy():
    html = read('busy.html')
    if not check('ZA1-AC4 busy.html is built', html is not None, SITE):
        return
    t = text_of(html).replace('’', "'")
    check('ZA1-AC4 ZS1 busy.html says the site "has used up today\'s share"', "has used up today's share" in t, t[:300])
    check('ZA1-AC4 ZS1 busy.html says to come back after midnight UTC', re.search(r'after midnight UTC', t) is not None, t[:300])
    check('ZA1-AC4 busy.html no longer says "free demo"', 'free demo' not in t.lower(), t[:300])
    check('ZA1-AC4 busy.html does not say "No sign-in"', 'no sign-in' not in t.lower(), t[:300])


# ------------------------------------------------------------------ ZA3-AC4 the tour
BUILDER_STEPS = ['step-path', 'step-lifepath', 'step-finish']
PLAY_STEPS = ['step-roll']
RUN_STEPS = ['step-tracker', 'step-live', 'step-join', 'step-round']  # step 4 is the GM's: Run a game


def t_tour(browser, base):
    ctx = browser.new_context(viewport={'width': 1200, 'height': 900})
    outside = []
    ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(base + '/') else (outside.append(r.request.url), r.abort()))
    p = ctx.new_page()
    p.on('pageerror', lambda e: ERRORS.append(f'tour pageerror: {e}'))
    p.goto(base + '/tour/')
    p.wait_for_selector('ol[data-testid="tour-steps"]', timeout=10000)
    st = p.evaluate("""() => {
        const steps = [...document.querySelectorAll('[data-testid="tour-step"]')].map((s) => ({ id: s.id,
            tries: [...s.querySelectorAll('a[data-testid="tour-try"]')].map((a) => a.getAttribute('href')) }));
        const links = [...document.querySelectorAll('a[href]')].map((a) => ({ href: a.getAttribute('href'), text: a.textContent.trim(),
            cls: a.className }));
        const time = document.querySelector('.time');
        const next = document.getElementById('next');
        const host = next ? (next.closest('section, footer, div') || next.parentElement) : null;
        const fin = host ? [...host.querySelectorAll('a.back, a.go')] : [];
        const last = fin.length ? fin[fin.length - 1] : null;
        return { steps, links, time: time ? time.textContent.trim() : null, text: document.body.innerText,
                 last: last ? { href: last.getAttribute('href'), text: last.textContent.trim() } : null,
                 fin: fin.map((a) => ({ href: a.getAttribute('href'), text: a.textContent.trim() })) };
    }""")
    text = st['text']
    check('ZA3-AC4 the tour says nowhere "No sign-in"', 'no sign-in' not in text.lower(), text[:200])
    check('ZA3-AC4 ZS3 the time line reads "Takes about 5 minutes."', st['time'] == 'Takes about 5 minutes.', st['time'])
    tries = [h for s in st['steps'] for h in s['tries']]
    check('ZA3-AC4 no tour-try link goes to /tracker/', tries and not [h for h in tries if '/tracker' in (h or '')], tries)
    by_id = {s['id']: s['tries'] for s in st['steps']}
    for ids, want, what in ((BUILDER_STEPS, '/builder/', 'builder'), (PLAY_STEPS, '/play/', 'play'), (RUN_STEPS, '/run/', 'party, invite and round')):
        got = {i: by_id.get(i) for i in ids}
        check(f'ZA3-AC4 ZS2 the {what} steps\' tour-try links go to {want}',
              all(g and all(h == want for h in g) for g in got.values()), got)
    check('ZA3-AC4 no link on the tour goes to /tracker/', not [x for x in st['links'] if (x['href'] or '').startswith('/tracker')],
          [x for x in st['links'] if (x['href'] or '').startswith('/tracker')])
    check('ZA3-AC4 the "Open the tracker" link is gone', not [x for x in st['links'] if x['text'].lower() == 'open the tracker'], st['fin'])
    check('ZA3-AC4 ZS4 the final link reads "Back to the front page" and goes to /',
          st['last'] == {'href': '/', 'text': 'Back to the front page'}, st['fin'])
    check('ZA3-AC4 ZS4 step text no longer tells people to start a party from the tracker ("Start a live party")',
          'start a live party' not in text.lower(), re.findall(r'[^.]*live party[^.]*', text, re.I)[:3])
    check('ZA3-AC4 ZS4 ... it says to start a game from Run a game', 'Run a game' in text, text[:200])
    check('ZA3-AC4 the tour asked nothing from another origin', not outside, outside)
    ctx.close()


# ------------------------------------------------------------------ ZA5-AC6 tokens
def declared(css):
    return set(re.findall(r'(--[a-z0-9-]+)\s*:', css or ''))


def t_tokens_files():
    tok = read('css/tokens.css')
    if not check('ZA5-AC6 dist/site/css/tokens.css exists', tok is not None, SITE + '/css/tokens.css'):
        tok = ''
    check('ZA5-AC6 tokens.css defines --ink', re.search(r'--ink\s*:', tok) is not None, tok[:200])
    missing = sorted(set(PALETTE) - declared(tok))
    check('ZA5-AC6 ZS5 tokens.css declares the whole :root palette (--ink, --red, --gold and the rest)', not missing, missing)
    src = os.path.join(ROOT, 'src', 'shared', 'tokens.css')
    check('ZA5-AC6 the source is src/shared/tokens.css', os.path.isfile(src), src)
    for name in ('tracker/tracker.css', 'site.css', 'builder/builder.css', 'library/library.css'):
        css = read(name)
        check(f'ZA5-AC6 {name} no longer defines --ink:', css is not None and re.search(r'--ink\s*:', css) is None,
              re.findall(r'--ink\s*:[^;]*', css or '')[:2] if css is not None else 'missing')
        again = sorted(declared(css) & set(PALETTE)) if css is not None else []
        check(f'ZA5-AC6 ZS5 {name} repeats none of the palette variables', css is not None and not again, again)


def link_order(html):
    return re.findall(r'<link\b[^>]*rel=["\']?stylesheet[^>]*href=["\']([^"\']+)["\']', html or '', re.I)


def t_tokens_order():
    pages = []
    for dp, _, files in os.walk(SITE):
        for f in files:
            if f.endswith('.html'):
                pages.append(os.path.relpath(os.path.join(dp, f), SITE))
    seen = 0
    for rel in sorted(pages):
        hrefs = link_order(read(rel))
        own = [i for i, h in enumerate(hrefs) if h in SHEETS]
        if not own:
            continue
        seen += 1
        t = hrefs.index('/css/tokens.css') if '/css/tokens.css' in hrefs else -1
        check(f'ZA5-AC6 ZS5 {rel} loads /css/tokens.css before its own stylesheet', t >= 0 and t < min(own), hrefs)
    check('ZA5-AC6 ZS5 some built pages use the page stylesheets (the check above ran)', seen >= 8, seen)


PROBE = """(names) => { const out = {}; const el = document.createElement('i'); document.body.appendChild(el);
    for (const n of names) { el.style.setProperty('color', 'rgb(1, 2, 3)'); el.style.setProperty('color', `var(${n}, rgb(1, 2, 3))`);
      out[n] = getComputedStyle(el).color; }
    el.remove(); return out; }"""


def t_tokens_screen(browser, base):
    for path, rel in PAGES.items():
        html = read(rel)
        if html is None:
            continue
        hrefs = link_order(html)
        want = sorted({v for h in hrefs if h in SHEETS for v in SHEETS[h]})
        if not want:
            continue
        for i, scheme in enumerate(('light', 'dark')):
            ctx = browser.new_context(viewport={'width': 1200, 'height': 900}, color_scheme=scheme)
            ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(base + '/') or r.request.url.startswith('data:')
                      else r.abort())
            ctx.route('**/api/**', lambda r: r.fulfill(status=404, content_type='application/json', body='{"error":"not_found"}'))
            p = ctx.new_page()
            p.goto(base + path)
            p.wait_for_load_state('load')
            got = p.evaluate(PROBE, want)
            bad = {n: [got.get(n), rgb(PALETTE[n][i])] for n in want if got.get(n) != rgb(PALETTE[n][i])}
            check(f'ZA5-AC6 ZS5 nothing changes on screen: {path} ({scheme}) computes the same palette colours', not bad, bad)
            ctx.close()


def main():
    print(f'# test_z_site.py site {SITE}', flush=True)
    section('ZA1-AC4 busy page', t_busy)
    section('ZA5-AC6 token files', t_tokens_files)
    section('ZA5-AC6 token order', t_tokens_order)
    srv, base = serve.start(SITE, 0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            section('ZA3-AC4 tour', t_tour, browser, base)
            section('ZA5-AC6 palette on screen', t_tokens_screen, browser, base)
            browser.close()
    finally:
        srv.shutdown()
    check('Z zero uncaught page errors on the tour', not ERRORS, ERRORS[:10])
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_z_site.json', 'w') as f:
        json.dump({'suite': 'test_z_site', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
