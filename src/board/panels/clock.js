'use strict';
/* global DCCBoard, DCCClockUI */
// Board panel `clock` (spec GC; mockup v3): the Floor clock tile at the bottom of the DM board. It starts minimised
// and opens to the DM's moves (−1 h, −10 m, +10 m, +1 h, skip ahead a rest, set the time, flashback), who is resting,
// and the last 3 clock moves. The tile itself is DCCClockUI.tile (src/clock/ui.js), shared with the player's Sheet tab.
const cur = { ctx: null, draw: null, tile: null };
function tileFor() {
  if (!cur.tile) {
    cur.tile = DCCClockUI.tile({
      role: 'gm',
      bare: true,
      getState: () => cur.ctx.getState(),
      cid: () => null,
      send: (op) => cur.ctx.send(op),
      redraw: () => cur.draw && cur.draw(),
    });
  }
  return cur.tile;
}
DCCBoard.register({
  id: 'clock',
  title: 'Floor clock',
  roles: ['gm'],
  order: 900,
  mount(container, ctx) {
    // The board remounts panels (resize, reorder); the tile keeps its open state and messages across a remount
    cur.ctx = ctx;
    cur.draw = draw;
    const t = tileFor();
    // A value being typed in Set time keeps its focus and caret across a redraw
    function draw() {
      const a = document.activeElement;
      const keep = a && container.contains(a) && a.dataset ? a.dataset.testid : null;
      let s = null;
      let e = null;
      try {
        s = a.selectionStart;
        e = a.selectionEnd;
      } catch {}
      ctx.dom.html(container, t.html());
      if (!keep) return;
      const el = container.querySelector(`[data-testid="${keep}"]`);
      if (!el) return;
      el.focus({ preventScroll: true });
      try {
        if (s !== null && el.setSelectionRange) el.setSelectionRange(s, e);
      } catch {}
    }
    function onClick(ev) {
      const el = ev.target.closest('[data-clk]');
      if (el && container.contains(el)) t.click(el);
    }
    function onInput(ev) {
      if (ev.target && container.contains(ev.target)) t.input(ev.target);
    }
    container.addEventListener('click', onClick);
    container.addEventListener('input', onInput);
    container.addEventListener('change', onInput);
    const off = ctx.subscribe(draw);
    draw();
    return () => {
      if (cur.draw === draw) cur.draw = null;
      off();
      container.removeEventListener('click', onClick);
      container.removeEventListener('input', onInput);
      container.removeEventListener('change', onInput);
    };
  },
});
