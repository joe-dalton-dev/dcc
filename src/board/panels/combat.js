'use strict';
/* global DCCBoard */
// Board panel `combat` (Phase 4b on the DM board, integrator; docs/TRACKER-UI.md "Board panels combat and kit"): a
// thin adapter around the combat board, window.DCCCombatBoard (src/combat/board.js, loaded by the board page before
// the panel files). The board's ctx already has the panel contract's role, getState (the party snapshot, `fight`
// included), subscribe, send and dom; the adapter adds `library`, the GM library the board starts fights from: the
// API store (/api/library, the D1 library) on the table, this device's store on the demo. openEvade is left out (the
// board then sends the Evade itself). preselect: a Library "Start fight" left for this board (spec ZA4-AC3, as the
// party page's M4-AC5): a dcc.combat.pending entry under 10 minutes old, read once as the GM and removed whatever its
// age; the encounter is selected in the start form and nothing starts by itself. A player's board leaves it.
// The tracker's own Combat button is unchanged. It starts wide (a whole row of the grid, spec R1-AC3).
(() => {
  const PENDING_KEY = 'dcc.combat.pending';
  const PENDING_MS = 10 * 60 * 1000;
  function takePending() {
    let raw = null;
    try {
      raw = localStorage.getItem(PENDING_KEY);
      if (raw !== null) localStorage.removeItem(PENDING_KEY);
    } catch (e) {
      return null;
    }
    if (raw === null) return null;
    let p = null;
    try {
      p = JSON.parse(raw);
    } catch (e) {}
    const age = p && typeof p.at === 'number' ? Date.now() - p.at : NaN;
    if (!p || typeof p.encounterId !== 'string' || !p.encounterId || p.encounterId.length > 64) return null;
    if (!(age >= 0 && age < PENDING_MS)) return null;
    return { encounterId: p.encounterId };
  }
  // Spec ZB4-AC6: a picked-up Start fight opens the Combat panel (shown again if it was hidden), scrolls it into view
  // and moves focus to its heading. The shell's own Show button does the opening, so the layout keeps the choice.
  function reveal(container) {
    const section = container.closest && container.closest('[data-testid="board-panel"]');
    if (!section || !section.isConnected) return;
    if (container.hidden) {
      const btn = section.querySelector('.bp-tools [data-act="collapse"]');
      if (btn) btn.click();
    }
    const h = section.querySelector('.bp-h h2');
    if (h) {
      h.setAttribute('tabindex', '-1');
      h.focus({ preventScroll: true });
    }
    section.scrollIntoView({ block: 'start' });
  }
  DCCBoard.register({
    id: 'combat',
    title: 'Combat',
    roles: ['gm'],
    order: 25,
    size: 'wide', // a fight needs the room (spec R1-AC3); the GM can narrow it, kept on the device
    mount(container, ctx) {
      const board = window.DCCCombatBoard;
      if (!board || typeof board.mount !== 'function') throw new Error('DCCCombatBoard is not loaded');
      const preselect = ctx.role === 'gm' ? takePending() : null;
      const un = board.mount(container, {
        role: ctx.role,
        getState: ctx.getState,
        subscribe: ctx.subscribe,
        send: ctx.send,
        dom: ctx.dom,
        library: DCCBoard.library(),
        preselect,
      });
      if (preselect) setTimeout(() => reveal(container), 0);
      return un;
    },
  });
})();
