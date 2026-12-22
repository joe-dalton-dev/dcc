"""Small steps for SPEC Workstream ZF (DM board slice), used by the older board and combat suites and by
tests/e2e/board/test_zf_board.py. Each one does nothing when it is not needed, so a suite written before ZF keeps its
checks: the step is only the extra press ZF asks of a person (ZF tests: "press the tile, open the menu, open the
fold")."""


def open_menu(p):
    """ZF3-AC1 / AC-S2: under 600 px the header's `hd-more` parts are behind `header-menu`."""
    b = p.locator('[data-testid="header-menu"]')
    if b.count() and b.first.is_visible() and b.first.get_attribute('aria-expanded') != 'true':
        b.first.click()
        p.wait_for_timeout(150)


def open_tile(p, pid):
    """ZF1-AC2, AC4: in the fight view the other panels are tucked away; their tile shows one."""
    t = p.locator(f'[data-testid="board-tile"][data-panel="{pid}"]')
    if t.count() and t.first.get_attribute('aria-pressed') != 'true':
        t.first.click()
        p.wait_for_timeout(300)


def arrange(p, on=True):
    """ZF1-AC3: panel-up, panel-down, panel-wide and panel-full are drawn only while arranging."""
    b = p.locator('[data-testid="board-arrange"]')
    if b.count() and (b.first.get_attribute('aria-pressed') == 'true') != on:
        b.first.click()
        p.wait_for_timeout(200)


def open_mob_more(p):
    """ZF2-AC3: mob-card and all in it sit folded in the `mob-more` details."""
    d = p.locator('[data-testid="mob-more"]')
    if d.count() and not d.first.evaluate('e => e.open'):
        d.first.locator('summary').first.click()
        p.wait_for_timeout(100)


def tick(box):
    """ZF2-AC4: the targets are chips; a person presses the chip (the check box's label)."""
    if box.is_checked():
        return
    label = box.locator('xpath=ancestor::label[1]')
    if label.count():
        label.first.click()
    else:
        box.set_checked(True)
