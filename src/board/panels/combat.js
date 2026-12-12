'use strict';
/* global DCCBoard */
// Board panel `combat` (Phase 4b on the DM board, integrator; docs/TRACKER-UI.md "Board panels combat and kit"): a
// thin adapter around the combat board, window.DCCCombatBoard (src/combat/board.js, loaded by the board page before
// the panel files). The board's ctx already has the panel contract's role, getState (the party snapshot, `fight`
// included), subscribe, send and dom; the adapter adds `library`, the GM library the board starts fights from: the
// API store (/api/library, the D1 library) on the table, this device's store on the demo. openEvade is left out (the
// board then sends the Evade itself); preselect is null (a Library "Start fight" opens the tracker's Combat panel).
// The tracker's own Combat button is unchanged. It starts wide (a whole row of the grid, spec R1-AC3).
DCCBoard.register({
  id: 'combat',
  title: 'Combat',
  roles: ['gm'],
  order: 25,
  size: 'wide', // a fight needs the room (spec R1-AC3); the GM can narrow it, kept on the device
  mount(container, ctx) {
    const board = window.DCCCombatBoard;
    if (!board || typeof board.mount !== 'function') throw new Error('DCCCombatBoard is not loaded');
    return board.mount(container, {
      role: ctx.role,
      getState: ctx.getState,
      subscribe: ctx.subscribe,
      send: ctx.send,
      dom: ctx.dom,
      library: DCCBoard.library(),
      preselect: null,
    });
  },
});
