"""SPEC ZF (AC-S2 and ZF7): small helpers for the older and the new suites. Each does nothing when it is not needed,
so a suite using them behaves the same at 600 px and wider, on a page without a phone menu and on a page without folds.

open_menu(page)          open the phone header's menu (`header-menu`), when it is drawn and closed
open_fold(page, testid)  open the folded `details` with that testid (the player's Sheet: sheet-fold-*), when it is closed
"""


def open_menu(page):
    btn = page.get_by_test_id('header-menu')
    if btn.count() and btn.first.is_visible() and btn.first.get_attribute('aria-expanded') != 'true':
        btn.first.click(timeout=5000)
        page.wait_for_timeout(150)


def open_fold(page, testid):
    fold = page.get_by_test_id(testid)
    if fold.count() and not fold.first.evaluate('(e) => e.open === true'):
        fold.first.locator('summary').first.click(timeout=5000)
        page.wait_for_timeout(150)
