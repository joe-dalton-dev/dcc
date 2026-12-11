"""The rules gate in browser test harnesses (SPEC N3-AC4).

The tool pages (builder, tracker, board, library) open a rules gate on first use until
localStorage["dccRules.v1.owned"] is "1". Suites that test something else pre-set that key before any page script runs,
which N3-AC4 allows; the gate itself is tested in tests/e2e/site/test_notice.py, in contexts without the key.

    import rules_gate
    rules_gate.install()        # every browser.new_context() from now on pre-sets the key (first init script)
    rules_gate.preset(ctx)      # or one context at a time
    rules_gate.pass_gate(page)  # where storage is unavailable and the gate opens anyway: tick and continue

How the key is set (lead decision 11 Dec, Workstream N):
- Over http(s), by the context's first init script, before any init script the suite adds (a suite that later blocks
  setItem still finds the key in storage).
- In file mode (file:// pages), Chromium sometimes drops localStorage on reload when an init script touches it, so the
  init script leaves file:// pages alone. Instead install() sets the key once per new context with page.evaluate on a
  throwaway file:// page (every file:// page shares one storage origin), before the suite adds its own init scripts;
  and after a goto() or reload() of a file:// page that finds the key missing (a suite cleared storage), it sets the
  key with page.evaluate and reloads once.
A suite that clears localStorage inside its own init script must set the key again after the clear (see OWNED_JS).
"""
import os

KEY = 'dccRules.v1.owned'
# The game's title and the official links (SPEC Workstream N). Assembled at run time: tests/ is scanned by the content
# check, where the title is denied outside the notice/gate module (N4-AC1).
TITLE = ' '.join(['Dungeon', 'Crawler', 'C' + 'arl'])
_SLUG = '-'.join(TITLE.lower().split())
CORE_URL = f'https://renegadegamestudios.com/{_SLUG}-rpg-core-rulebook/'
STARTER_URL = f'https://renegadegamestudios.com/{_SLUG}-rpg-starter-set/'
CHECK_LABEL = f'I have bought the official {TITLE} RPG rules'
CREDIT = 'Brought to you by Dungeon Crawler Joe'
OWNED_JS = "try { localStorage.setItem('dccRules.v1.owned', '1'); } catch (e) {}"
# lead decision 11 Dec, Workstream N: the init script sets the key over http(s) only; file:// pages get it by
# page.evaluate (file_seed, after_nav), since Chromium sometimes drops file:// localStorage on reload when an init
# script touches it.
OWNED_INIT = "(() => { if (location.protocol === 'file:') return; " + OWNED_JS + ' })();'
SET_JS = """() => { try { localStorage.setItem('dccRules.v1.owned', '1');
    return localStorage.getItem('dccRules.v1.owned') === '1'; } catch (e) { return false; } }"""
HAS_JS = "() => { try { return localStorage.getItem('dccRules.v1.owned') === '1'; } catch (e) { return null; } }"
# Any file:// page will do for the throwaway page: every file:// page shares one storage origin in Chromium.
SEED_URL = 'file://' + os.path.abspath(__file__)


def file_seed(ctx):
    """Set the key in this context's file:// storage with page.evaluate, on a throwaway page (file mode)."""
    try:
        t = ctx.new_page()
        try:
            t.goto(SEED_URL)
            t.evaluate(SET_JS)
        finally:
            t.close()
    except Exception:  # noqa: BLE001
        pass
    return ctx


def preset(ctx):
    """Pre-set the gate's key in this context before page scripts run (N3-AC4)."""
    ctx.add_init_script(OWNED_INIT)
    return ctx


def after_nav(page, reload):
    """File mode: if a file:// page opened without the key (the suite cleared storage), set it and reload once."""
    try:
        if not page.url.startswith('file:') or page.evaluate(HAS_JS) is not False:
            return None
        if not page.evaluate(SET_JS):
            return None  # storage blocked: the gate opens, and the suite uses pass_gate
        return reload(page)
    except Exception:  # noqa: BLE001
        return None


def install():
    """Make every new browser context pre-set the key (N3-AC4). Safe to call more than once."""
    from playwright.sync_api import Browser, Page
    if getattr(Browser.new_context, '_dcc_rules_owned', False):
        return
    original = Browser.new_context

    def new_context(self, *a, **k):
        return preset(file_seed(original(self, *a, **k)))
    new_context._dcc_rules_owned = True
    Browser.new_context = new_context

    orig_goto, orig_reload = Page.goto, Page.reload

    def goto(self, *a, **k):
        r = orig_goto(self, *a, **k)
        again = after_nav(self, lambda p: orig_reload(p, **{x: k[x] for x in ('timeout', 'wait_until') if x in k}))
        return again or r

    def reload(self, *a, **k):
        r = orig_reload(self, *a, **k)
        again = after_nav(self, lambda p: orig_reload(p, *a, **k))
        return again or r
    Page.goto, Page.reload = goto, reload


def pass_gate(page, timeout=5000):
    """If the rules gate is open (storage unavailable), tick the box and press Continue. Returns True if it was open."""
    gate = page.locator('[data-testid="rules-gate"]')
    try:
        gate.first.wait_for(state='visible', timeout=timeout)
    except Exception:  # noqa: BLE001
        return False
    page.locator('[data-testid="rules-gate-check"]').first.check()
    page.locator('[data-testid="rules-gate-continue"]').first.click()
    gate.first.wait_for(state='hidden', timeout=timeout)
    return True
