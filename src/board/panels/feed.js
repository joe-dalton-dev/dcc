'use strict';
/* global DCCBoard */
// Board panel `feed` (Phase 4a on the DM board; docs/TRACKER-UI.md "Board panels feed and pop"): a thin adapter
// around the tracker's roll feed, window.DCCPanels.feed (src/tracker/panels.js, loaded before the board's panels).
// The board's ctx already has the shape the panel reads (getState() → { crawlers: [{ rec, ver, claimed, player? }],
// logs: { cid: [entry] } }, subscribe, send, dom, role), so it is passed through unchanged. The board title differs
// from the panel's own region label (`Roll feed`), so no two landmarks share a name (axe landmark-unique).
DCCBoard.register({
  id: 'feed',
  title: 'Party rolls',
  roles: ['gm'],
  order: 30,
  mount(container, ctx) {
    const panel = window.DCCPanels && window.DCCPanels.feed;
    if (!panel || typeof panel.mount !== 'function') throw new Error('DCCPanels.feed is not loaded');
    return panel.mount(container, ctx);
  },
});
