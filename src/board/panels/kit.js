'use strict';
/* global DCCBoard */
// Board panel `kit` (Phase 4c K2 on the DM board, integrator; docs/TRACKER-UI.md "Board panels combat and kit"): a
// thin adapter around the GM loot panel, window.DCCKitPanel (src/kit/panel.js, loaded by the board page before the
// panel files). The board's ctx is passed on with `library` added: the API store (/api/library, the GM's D1 loot
// tables) on the table, this device's store on the demo. The tracker's own loot panel is unchanged.
DCCBoard.register({
  id: 'kit',
  title: 'Give loot',
  roles: ['gm'],
  order: 50,
  mount(container, ctx) {
    const panel = window.DCCKitPanel;
    if (!panel || typeof panel.mount !== 'function') throw new Error('DCCKitPanel is not loaded');
    return panel.mount(container, {
      role: ctx.role,
      getState: ctx.getState,
      subscribe: ctx.subscribe,
      send: ctx.send,
      dom: ctx.dom,
      library: DCCBoard.library(),
    });
  },
});
