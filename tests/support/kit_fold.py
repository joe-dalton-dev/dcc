"""SPEC ZA5-AC3: on the Gear tab the Add an item form and the item share-code box are folded behind a button
`kit-add-open` ("Add an item"). Opening shows the form as before, with every K testid unchanged, and an add or an
error keeps it open.

The older Gear-tab suites (K2, K3, K3c, X5, W2, X4, library use) drive the form directly; they call open_kit_add(page)
first, so they work with the fold and without it. Nothing here reads the implementation.
"""


def open_kit_add(page, timeout=5000):
    """Open the Add an item form if it is folded (kit-add-open shown and kit-add-name or kit-add-code hidden).
    Returns True when the form is open afterwards."""
    form = page.locator('[data-testid="kit-add-name"], [data-testid="kit-add-code"]')

    def form_shown():
        return any(form.nth(i).is_visible() for i in range(form.count()))

    if form_shown():
        return True
    btn = page.get_by_test_id('kit-add-open')
    if btn.count() and btn.first.is_visible():
        btn.first.click(timeout=timeout)
        try:
            form.first.wait_for(state='visible', timeout=timeout)
        except Exception:  # noqa: BLE001
            pass
    return form_shown()
