#!/usr/bin/env python3
"""Make the guided tour's screenshots (spec G1, ZC5-AC7): src/site/tour/img/*.png.

Usage: node build.mjs && python3 scripts/tour-shots.py [--out src/site/tour/img]

Runs the TABLE app locally the way the live suites do (tests/support/vcommon.py Server('table'): wrangler dev with the
board-table test config, a test Access key and a temporary local D1, all removed at the end). A DM and two players
(example.test addresses) sign in with test Access tokens, the DM makes a game, a player brings a saved character.
Only the original sample crawlers and one invented crawler (a golden test draft, renamed) appear. Game codes are never
shown: the DM board's code is overwritten with a fixed fake before the picture, and the join screen shows the same
fake. Live dice are rolled by the server, so a rolled number can differ between runs; the pictures show the layout.
Re-run it when the screens change, then check the images by eye before committing.
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT + '/tests/support')
os.makedirs(ROOT + '/reports', exist_ok=True)
import vcommon as V  # noqa: E402
import zc_live as Z  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

OUT = os.path.join(ROOT, 'src', 'site', 'tour', 'img')
if '--out' in sys.argv:
    OUT = os.path.abspath(sys.argv[sys.argv.index('--out') + 1])
DESK = {'width': 1200, 'height': 760}
PHONE = {'width': 390, 'height': 760}
GOLD = {c['id']: c for c in json.load(open(os.path.join(ROOT, 'tests', 'golden', 'builder_golden.json')))['crawlers']}
FAKE_CODE = 'WXYZ-2345'  # shown wherever a game code would be; it is not any real game's code
DM, ANN, BEA = Z.GM, Z.ANN, Z.BEA
# The rules gate's key (spec N3-AC4): the pictures show the tools, not the gate
OWNED = "try { localStorage.setItem('dccRules.v1.owned', '1') } catch (e) {}"
T = V.T


class Quiet:
    """The bits of a vcommon suite that a context needs; nothing is checked here."""

    def __init__(self):
        self.csp, self.outside, self.errors = [], [], []


def context(browser, base, tokens, email, vp):
    kw = {'viewport': vp, 'color_scheme': 'light', 'extra_http_headers': {'Cf-Access-Jwt-Assertion': tokens[email]}}
    if vp['width'] < 500:
        kw.update(is_mobile=True, has_touch=True, device_scale_factor=1)
    ctx = browser.new_context(**kw)
    ctx.add_init_script(OWNED)
    return ctx


def shot(p, name, clip=None):
    path = os.path.join(OUT, name + '.png')
    p.screenshot(path=path, clip=clip, animations='disabled', caret='hide')
    print(f'wrote {os.path.relpath(path, ROOT)} ({os.path.getsize(path)} bytes)')


def nav_forward(p):
    p.locator('#card .nav button').last.click()


def fake_code(p, base):
    """Overwrite every game code in the page text with the fixed fake, and the local host name with a made-up one
    (display only, never a real code or address)."""
    p.evaluate("""([fake, host]) => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const re = /\\b[A-Z0-9]{4}-[A-Z0-9]{4}\\b/g;
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const t = n.nodeValue.replace(re, fake).split(host).join('dcc.example.test');
        if (t !== n.nodeValue) n.nodeValue = t;
      }
    }""", [FAKE_CODE, base.replace('http://', '')])


def builder(ctx, base):
    p = ctx.new_page()
    p.goto(base + '/builder/')
    p.wait_for_selector('#card [data-mode]')
    p.wait_for_timeout(300)
    shot(p, 'builder-path')
    d = GOLD[1]['draft']
    p.click(f'#card [data-mode="{d["m"]}"]')
    p.click('#card [data-an="0"]')
    nav_forward(p)
    for v in d['a']:
        p.click(f'#card [data-a="{v}"]')
    for i, stage in enumerate(d['lp']):
        p.click(f'#card [data-bg="{stage["b"]}"]')
        for n in stage['pk']:
            p.click(f'#card [data-pk="{n}"]')
        if i == 1:
            p.evaluate("window.scrollTo(0, document.querySelector('#card').getBoundingClientRect().top + scrollY - 130)")
            shot(p, 'builder-lifepath')
        nav_forward(p)
    nav_forward(p)  # stats
    p.click(f'#card [data-cb="{d["cb"]["k"]}"]')
    p.click(f'#card [data-wp="{d["cb"]["n"]}"]')
    nav_forward(p)
    for f, v in (('n', 'Wren'), ('no', '7310099')):
        p.fill(f'#f-{f}', v)
    for f in ['pr', 't', 'l', 'r', 'cl', 'pk', 'od']:
        if d.get(f) and p.locator(f'#f-{f}').count():
            p.fill(f'#f-{f}', d[f])
    p.locator('#f-od').evaluate('e => e.blur()')
    p.get_by_test_id('save-character').first.evaluate("e => { e.scrollIntoView({ block: 'end' }); window.scrollBy(0, 130); }")
    p.wait_for_timeout(300)
    box = p.locator('#card').bounding_box()
    shot(p, 'builder-finish', clip={'x': box['x'] - 16, 'y': 0, 'width': box['width'] + 32, 'height': DESK['height']})
    p.close()


def roll_attack(p):
    """Open the Roll tab, pick the first attack, roll it and call a Success (the server rolls the dice)."""
    Z.tab(p, 'roll')
    p.get_by_test_id('roll-kind-attack').first.click()
    p.locator('[data-testid="roll-option"]').first.click()
    p.get_by_test_id('roll-go').first.click()
    p.get_by_test_id('roll-result').first.wait_for()
    if p.get_by_test_id('degree-success').count():
        p.get_by_test_id('degree-success').first.click()
    p.wait_for_timeout(500)


def main():
    os.makedirs(OUT, exist_ok=True)
    srv = V.Server('table', emails=Z.EMAILS, gm=f'{Z.GM},{Z.GM2}', tag='tour')
    try:
        srv.start()
        base, tok = srv.base, srv.tokens
        S = {'base': base, 'tokens': tok}
        R = Quiet()
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            # the DM makes a game ("Game night": three sample crawlers come with it) and adds the two players
            dm = context(b, base, tok, DM, DESK)
            pid = Z.new_game(R, b, S, dm, 'Game night')
            h = dm.new_page()
            h.goto(base + '/run/')
            for email in (ANN, BEA):
                r = Z.api(h, 'POST', f'/api/parties/{pid}/members', json.dumps({'email': email}))
                assert r[0] in (200, 201), r
            h.close()
            # Ann (a player) makes characters in the builder, then has Juno saved to bring in
            ann = context(b, base, tok, ANN, DESK)
            builder(ann, base)
            a = ann.new_page()
            Z.settle(a, base + '/play/', 200)
            r = Z.api(a, 'POST', '/api/characters', json.dumps({'code': Z.make_code('DCC5', 'Juno', '7310042')}))
            assert r[0] == 201, r
            a.close()
            # step 4: the DM opens the game's character sheets
            d = dm.new_page()
            Z.settle(d, f'{base}/p/{pid}')
            Z.party_ready(d)
            d.locator('[data-testid="party-row"]').first.wait_for()
            fake_code(d, base)
            d.evaluate('window.scrollTo(0, 0)')
            shot(d, 'tracker-party')
            # step 6: the DM board header with the game code strip
            bd = dm.new_page()
            Z.settle(bd, f'{base}/b/{pid}')
            Z.board_ready(bd)
            V.wait_for(lambda: re.search(r'[A-Z0-9]{4}-[A-Z0-9]{4}', V.txt(T(bd, 'board-party-code'))), 10, page=bd)
            fake_code(bd, base)
            bd.evaluate('window.scrollTo(0, 0)')
            shot(bd, 'board-header')
            bd.close()
            # step 7: a player on a phone sees the game's crawlers on the join screen, code typed in the code box
            bea = context(b, base, tok, BEA, PHONE)
            j = bea.new_page()
            Z.settle(j, f'{base}/p/{pid}')
            V.wait_for(lambda: V.shown(T(j, 'join-screen')), 15, page=j)
            j.evaluate('window.scrollTo(0, 0)')
            shot(j, 'party-join')
            j.close()
            # step 5 and 8: Ann brings Juno, takes a hit and attacks
            ap = ann.new_page()
            Z.settle(ap, f'{base}/p/{pid}')
            V.wait_for(lambda: V.shown(T(ap, 'join-screen')), 15, page=ap)
            ap.locator('[data-testid="join-bring-pick"]').filter(has_text='Juno').first.click()
            V.wait_for(lambda: not V.shown(T(ap, 'join-screen')), 20, page=ap)
            ap.wait_for_timeout(600)
            ap.evaluate('window.scrollTo(0, 0)')
            # step 5: Juno takes a hit (30 health, 7 damage), then rolls an attack on the Roll tab
            Z.tab(ap, 'status')
            ap.get_by_test_id('open-damage').first.click()
            ap.get_by_test_id('dmg-amount').first.fill('7')
            ap.get_by_test_id('dmg-amount').first.evaluate('e => e.blur()')
            ap.get_by_test_id('dmg-apply').first.click()
            ap.wait_for_function("() => !document.querySelector('#toast.on')", timeout=15000)
            roll_attack(ap)
            ap.evaluate('window.scrollTo(0, 0)')
            shot(ap, 'tracker-roll')
            ap.close()
            # step 8: the same on her phone, and the DM's roll log
            ph_ctx = context(b, base, tok, ANN, PHONE)
            ph = ph_ctx.new_page()
            Z.settle(ph, f'{base}/p/{pid}')
            Z.party_ready(ph)
            roll_attack(ph)
            ph.wait_for_timeout(800)
            ph.evaluate('window.scrollTo(0, 0)')
            shot(ph, 'party-round-phone')
            d.reload()
            Z.party_ready(d)
            Z.tab(d, 'log')
            d.wait_for_timeout(800)
            fake_code(d, base)
            d.evaluate('window.scrollTo(0, 0)')
            shot(d, 'party-round-gm')
            ph_ctx.close()
            b.close()
    finally:
        srv.cleanup()


if __name__ == '__main__':
    main()
