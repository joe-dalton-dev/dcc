#!/usr/bin/env python3
"""Make the guided tour's screenshots (spec G1): src/site/tour/img/*.png.

Usage: node build.mjs && python3 scripts/tour-shots.py [--out src/site/tour/img]

Runs the demo locally the way the party suite does: `wrangler dev` with the demo config on a free localhost port,
a session key made for the run in a temporary .dev.vars outside the repository, and a temporary state folder; all
removed at the end. Only the original sample crawlers and one golden test crawler (tests/golden) appear. This-device
dice are seeded, so those screens come out the same each run; live-party dice are rolled by the server.
Re-run it when the screens change, then check the images by eye before committing.
"""
import base64
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'src', 'site', 'tour', 'img')
if '--out' in sys.argv:
    OUT = os.path.abspath(sys.argv[sys.argv.index('--out') + 1])
DESK = {'width': 1200, 'height': 760}
PHONE = {'width': 390, 'height': 760}
GOLD = {c['id']: c for c in json.load(open(os.path.join(ROOT, 'tests', 'golden', 'builder_golden.json')))['crawlers']}
# A small seeded random source for this-device dice (mulberry32)
SEED_RNG = """(() => { let a = 20261211; window.__dccTracker.setRng(() => { a |= 0; a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }); })()"""


# Spec N3-AC4: the screenshots show the tools, not the rules gate. Every context starts with the gate's key set,
# before any page script runs (the same thing a visitor's Continue stores).
OWNED = "try { localStorage.setItem('dccRules.v1.owned', '1') } catch (e) {}"


def context(browser, **kw):
    ctx = browser.new_context(**kw)
    ctx.add_init_script(OWNED)
    return ctx


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    port = s.getsockname()[1]
    s.close()
    return port


class Server:
    """wrangler dev with the demo config, in its own process group."""

    def __init__(self):
        self.tmp = tempfile.mkdtemp(prefix='dcc-tour-')
        self.port = free_port()
        self.base = f'http://localhost:{self.port}'
        key = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip('=')
        self.vars = os.path.join(self.tmp, '.dev.vars')
        with open(self.vars, 'w') as f:
            f.write(f'SESSION_KEY={key}\n')
        os.chmod(self.vars, 0o600)
        self.log = open(os.path.join(self.tmp, 'wrangler.log'), 'w')
        self.proc = None

    def start(self, timeout=90):
        wr = os.path.join(ROOT, 'node_modules', '.bin', 'wrangler')
        cmd = ([wr] if os.path.exists(wr) else ['npx', 'wrangler']) + [
            'dev', '-c', 'wrangler/demo.json', '--local', '--port', str(self.port),
            '--local-upstream', f'localhost:{self.port}', '--var', f'ORIGIN:{self.base}',
            '--persist-to', os.path.join(self.tmp, 'state'), '--env-file', self.vars,
            '--inspector-port', str(free_port()), '--show-interactive-dev-session=false']
        env = {**os.environ, 'WRANGLER_SEND_METRICS': 'false', 'NO_COLOR': '1', 'CI': '1'}
        self.proc = subprocess.Popen(cmd, cwd=ROOT, stdout=self.log, stderr=subprocess.STDOUT, env=env,
                                     start_new_session=True)
        end = time.time() + timeout
        while time.time() < end:
            if self.proc.poll() is not None:
                raise RuntimeError(f'wrangler dev exited with {self.proc.returncode}')
            try:
                urllib.request.urlopen(self.base + '/favicon.svg', timeout=2)
                return
            except urllib.error.HTTPError:
                return
            except Exception:  # noqa: BLE001
                time.sleep(0.3)
        raise RuntimeError('wrangler dev did not start')

    def stop(self):
        if self.proc and self.proc.poll() is None:
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
                self.proc.wait(timeout=15)
            except Exception:  # noqa: BLE001
                os.killpg(self.proc.pid, signal.SIGKILL)
        shutil.rmtree(self.tmp, ignore_errors=True)


def shot(p, name, clip=None):
    """Save one screenshot. Link fields are masked, so no secret is ever in an image."""
    mask = [p.locator('[data-testid="link-gm"]'), p.locator('[data-testid="link-invite"]')]
    path = os.path.join(OUT, name + '.png')
    p.screenshot(path=path, clip=clip, mask=mask, mask_color='#d9cfd2', animations='disabled', caret='hide')
    print(f'wrote {os.path.relpath(path, ROOT)} ({os.path.getsize(path)} bytes)')


def T(p, tid):
    return p.get_by_test_id(tid).first


def nav_forward(p):
    p.locator('#card .nav button').last.click()


def builder(ctx, base):
    p = ctx.new_page()
    p.goto(base + '/builder/')
    p.wait_for_selector('#card [data-mode]')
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
    for f in ['n', 'no', 'pr', 't', 'l', 'r', 'cl', 'pk', 'od']:
        if d.get(f):
            p.fill(f'#f-{f}', d[f])
    p.locator('#f-od').evaluate('e => e.blur()')
    p.locator('#toParty').evaluate("e => { e.scrollIntoView({ block: 'end' }); window.scrollBy(0, 130); }")
    box = p.locator('#card').bounding_box()
    shot(p, 'builder-finish', clip={'x': box['x'] - 16, 'y': 0, 'width': box['width'] + 32, 'height': DESK['height']})
    p.close()


def tracker(ctx, base):
    p = ctx.new_page()
    p.goto(base + '/tracker/')
    T(p, 'import-code').wait_for()
    codes = p.evaluate('() => DCCSamples.codes()')
    T(p, 'import-code').fill('\n'.join(codes))
    T(p, 'import-add').click()
    p.locator('[data-testid="party-row"]').first.wait_for()
    p.evaluate(SEED_RNG)
    shot(p, 'tracker-party')
    # Dana takes a hit, then rolls an attack
    p.locator('[data-testid="party-row-name"]', has_text='Dana').first.click()
    T(p, 'tab-status').click()
    T(p, 'open-damage').click()
    T(p, 'dmg-amount').fill('7')
    T(p, 'dmg-amount').evaluate('e => e.blur()')
    T(p, 'dmg-apply').click()
    p.wait_for_function("() => !document.querySelector('#toast.on')", timeout=15000)
    T(p, 'tab-roll').click()
    T(p, 'roll-kind-attack').click()
    p.locator('[data-testid="roll-option"]').first.click()
    T(p, 'roll-go').click()
    T(p, 'roll-result').wait_for()
    if p.get_by_test_id('degree-success').count():
        T(p, 'degree-success').click()
    p.wait_for_timeout(300)
    p.evaluate('window.scrollTo(0, 0)')
    shot(p, 'tracker-roll')
    p.close()


def live(browser, base):
    gm_ctx = context(browser, viewport=DESK, color_scheme='light')
    g = gm_ctx.new_page()
    g.goto(base + '/tracker/')
    T(g, 'party-start').click()
    g.wait_for_url(re.compile(r'/p/[0-9a-f]{64}'))
    T(g, 'party-links').wait_for()
    g.locator('[data-testid="party-row"]').first.wait_for()
    invite = g.evaluate("""() => { const el = document.querySelector('[data-testid="link-invite"]');
        const t = [el.value, el.textContent, el.getAttribute('href')].concat([...el.querySelectorAll('*')]
          .map((e) => e.value || e.textContent || e.getAttribute('href'))).join(' ');
        return (t.match(/https?:\\/\\/\\S+#join=[A-Za-z0-9_-]+/) || [null])[0]; }""")
    g.evaluate('window.scrollTo(0, 0)')
    shot(g, 'party-links')
    # A player joins on a phone and claims a crawler
    ph_ctx = context(browser, viewport=PHONE, color_scheme='light', is_mobile=True, has_touch=True,
                     device_scale_factor=1)
    ph = ph_ctx.new_page()
    ph.goto(invite)
    ph.locator('[data-testid="party-row"]').first.wait_for()
    ph.wait_for_timeout(500)
    shot(ph, 'party-join')
    rid = ph.locator('[data-testid="party-row"]', has_text='Marcus').first.get_attribute('data-id')
    ph.locator(f'[data-testid="claim"][data-id="{rid}"]').first.click()
    ph.wait_for_function("() => !document.querySelector('#toast.on')", timeout=15000)
    # The GM runs a round: combat on, Marcus attacks from the phone, the GM sees it
    T(ph, 'tab-status').click()
    if T(ph, 'combat-toggle').get_attribute('aria-pressed') != 'true':
        T(ph, 'combat-toggle').click()
    T(ph, 'tab-roll').click()
    T(ph, 'roll-kind-attack').click()
    ph.locator('[data-testid="roll-option"]').first.click()
    T(ph, 'roll-go').click()
    T(ph, 'roll-result').wait_for()
    if ph.get_by_test_id('degree-success').count():
        T(ph, 'degree-success').click()
    ph.wait_for_timeout(800)
    ph.evaluate('window.scrollTo(0, 0)')
    shot(ph, 'party-round-phone')
    g.locator('[data-testid="party-row-name"]', has_text='Marcus').first.click()
    T(g, 'tab-log').click()
    g.wait_for_timeout(800)
    g.evaluate('window.scrollTo(0, 0)')
    shot(g, 'party-round-gm')
    ph_ctx.close()
    gm_ctx.close()


def main():
    os.makedirs(OUT, exist_ok=True)
    server = Server()
    try:
        server.start()
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            ctx = context(browser, viewport=DESK, color_scheme='light')
            builder(ctx, server.base)
            tracker(ctx, server.base)
            ctx.close()
            live(browser, server.base)
            browser.close()
    finally:
        server.stop()


if __name__ == '__main__':
    main()
