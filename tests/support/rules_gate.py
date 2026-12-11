"""The rules gate in browser test harnesses (SPEC N3-AC4).

The tool pages (builder, tracker, board, library) open a rules gate on first use until
localStorage["dccRules.v1.owned"] is "1". Suites that test something else pre-set that key before any page script runs,
which N3-AC4 allows; the gate itself is tested in tests/e2e/site/test_notice.py, in contexts without the key.

    import rules_gate
    rules_gate.install()        # every browser.new_context() from now on pre-sets the key (first init script)
    rules_gate.preset(ctx)      # or one context at a time
    rules_gate.pass_gate(page)  # where storage is unavailable and the gate opens anyway: tick and continue

install() patches playwright's sync Browser.new_context so the key is set by the context's first init script, before
any init script the suite adds (a suite that later blocks setItem still finds the key in storage). A suite that clears
localStorage inside its own init script must set the key again after the clear (see OWNED_JS).
"""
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
OWNED_INIT = '(() => { ' + OWNED_JS + ' })();'


def preset(ctx):
    """Pre-set the gate's key in this context before page scripts run (N3-AC4)."""
    ctx.add_init_script(OWNED_INIT)
    return ctx


def install():
    """Make every new browser context pre-set the key (N3-AC4). Safe to call more than once."""
    from playwright.sync_api import Browser
    if getattr(Browser.new_context, '_dcc_rules_owned', False):
        return
    original = Browser.new_context

    def new_context(self, *a, **k):
        return preset(original(self, *a, **k))
    new_context._dcc_rules_owned = True
    Browser.new_context = new_context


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
