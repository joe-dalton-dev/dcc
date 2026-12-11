'use strict';
/* global DCCBoard */
// Board panel `pop` (Phase 4a on the DM board; docs/TRACKER-UI.md "Board panels feed and pop"): a thin adapter
// around the tracker's Popularity panel, window.DCCPanels.popularity (src/tracker/panels.js). As on the tracker's
// Party view, the panel itself is shown only while some crawler is on Floor 2 or deeper; before that the adapter
// shows a one-line note (`board-pop-off`). The board's ctx is passed through unchanged. The id is `pop`, not
// `popularity`: the board keeps panel ids in its UI-only layout key, which must hold no game field name (H4-AC3).
// The board titles differ from the panels' own region labels, so no two landmarks share a name (axe).
DCCBoard.register({
  id: 'pop',
  title: 'Popularity ranks',
  roles: ['gm'],
  order: 40,
  mount(container, ctx) {
    const panel = window.DCCPanels && window.DCCPanels.popularity;
    if (!panel || typeof panel.mount !== 'function') throw new Error('DCCPanels.popularity is not loaded');
    const host = document.createElement('div');
    container.appendChild(host);
    let inner = null; // the mounted panel's unmount, while some crawler is on Floor 2+
    let shown = null; // true: the panel, false: the note, null: nothing yet

    const onFloor2 = (st) => !!st && (st.crawlers || []).some((c) => Number(c.rec.state.floor) >= 2);
    function sync() {
      const want = onFloor2(ctx.getState());
      if (want === shown) return;
      shown = want;
      if (want) {
        ctx.dom.html(host, '');
        inner = panel.mount(host, ctx);
      } else {
        if (inner) inner();
        inner = null;
        ctx.dom.html(
          host,
          '<p class="msg gm" data-testid="board-pop-off">Popularity starts on Floor 2. It shows here once a crawler gets there.</p>',
        );
      }
    }
    const off = ctx.subscribe(sync);
    sync();
    return function unmount() {
      off();
      if (inner) inner();
      inner = null;
      host.remove();
    };
  },
});
