'use strict';
/* global DCCBoard */
// Built-in panel `floor` (spec H8; docs/TRACKER-UI.md "Panel floor"): the party's current Floor and a stepper to move
// every crawler to one Floor with the GM-only op `floorSet { floor }`. The controls are made once, so a value being
// typed is never lost to an update; only the readout is redrawn. The per-crawler Floor stays in the tracker's Edit tab.
DCCBoard.register({
  id: 'floor',
  title: 'Party floor',
  roles: ['gm'],
  order: 15,
  mount(container, ctx) {
    const MIN = 1;
    const MAX = 99;
    const esc = (v) =>
      String(v === null || v === undefined ? '' : v).replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
      );
    const tid = (id) => `data-testid="${id}"`;
    const uid = 'floor-v'; // one floor panel per board

    ctx.dom.html(
      container,
      `<div class="flp" ${tid('floor')}>
      <p class="flnow" ${tid('floor-now')} aria-live="polite"></p>
      <div class="fld"><label for="${uid}">Move the whole party to Floor</label>
      <div class="stp"><button type="button" aria-label="Floor minus 1" data-act="minus" ${tid('floor-minus')}>−</button><input id="${uid}" type="number" inputmode="numeric" min="${MIN}" max="${MAX}" step="1" ${tid('floor-value')}><button type="button" aria-label="Floor plus 1" data-act="plus" ${tid('floor-plus')}>+</button></div></div>
      <button type="button" class="btn gold" data-act="set" ${tid('floor-set')}>Set floor<span class="vh"> for every crawler</span></button>
      <div class="flmsg" role="status"></div></div>`,
    );
    const now = container.querySelector('[data-testid="floor-now"]');
    const box = container.querySelector('[data-testid="floor-value"]');
    const minus = container.querySelector('[data-testid="floor-minus"]');
    const plus = container.querySelector('[data-testid="floor-plus"]');
    const setBtn = container.querySelector('[data-testid="floor-set"]');
    const msg = container.querySelector('.flmsg');
    let dirty = false; // the GM typed or stepped a value not yet set
    let sending = false;

    /** { n, floor, mixed, lo, hi } over the party's crawlers; floor is the one most are on (ties: the lower). */
    function summary(st) {
      const floors = st && Array.isArray(st.crawlers) ? st.crawlers.map((c) => Number(c.rec.state.floor)) : [];
      if (!floors.length) return { n: 0, floor: MIN, mixed: false, lo: MIN, hi: MIN, floors };
      const count = new Map();
      floors.forEach((f) => count.set(f, (count.get(f) || 0) + 1));
      let floor = floors[0];
      count.forEach((k, f) => {
        const best = count.get(floor);
        if (k > best || (k === best && f < floor)) floor = f;
      });
      const lo = Math.min.apply(null, floors);
      const hi = Math.max.apply(null, floors);
      return { n: floors.length, floor, mixed: lo !== hi, lo, hi, floors };
    }
    function valueOf() {
      const v = Number(box.value);
      return Number.isInteger(v) && v >= MIN && v <= MAX ? v : null;
    }
    function say(kind, text) {
      ctx.dom.html(
        msg,
        text
          ? `<p class="msg${kind === 'ok' ? ' okm' : ''}" data-kind="${kind}" ${tid('floor-msg')}>${esc(text)}</p>`
          : '',
      );
    }
    function controls() {
      const s = summary(ctx.getState());
      const v = valueOf();
      const cur = v === null ? s.floor : v;
      minus.disabled = cur <= MIN;
      plus.disabled = cur >= MAX;
      setBtn.disabled = sending || !s.n || v === null || s.floors.every((f) => f === v);
    }
    function draw() {
      const s = summary(ctx.getState());
      ctx.dom.html(
        now,
        !s.n
          ? 'No crawlers yet'
          : s.mixed
            ? `Floor <b class="num">${s.floor}</b> <span class="ch">mixed, ${s.lo}–${s.hi}</span>`
            : `Floor <b class="num">${s.floor}</b>`,
      );
      if (!dirty || valueOf() === s.floor) {
        dirty = false;
        if (document.activeElement !== box || box.value === '') box.value = String(s.floor);
      }
      controls();
    }
    function step(d) {
      const s = summary(ctx.getState());
      const v = valueOf();
      box.value = String(Math.max(MIN, Math.min(MAX, (v === null ? s.floor : v) + d)));
      dirty = true;
      say('', '');
      controls();
    }
    const REASONS = {
      forbidden: 'Only the GM can move the party.',
      invalid: 'Pick a Floor from 1 to 99.',
      rate: 'Too many changes at once. Wait a moment.',
      closed: 'Not connected. Reload the page.',
    };
    function send() {
      const v = valueOf();
      if (v === null) return say('error', REASONS.invalid);
      sending = true;
      say('', '');
      controls();
      ctx
        .send({ type: 'floorSet', floor: v })
        .then(
          () => {
            dirty = false;
            say('ok', `Party moved to Floor ${v}`);
          },
          (e) => {
            const code = e && e.message;
            if (code !== 'dropped') say('error', REASONS[code] || "That can't be done right now.");
          },
        )
        .then(() => {
          sending = false;
          draw();
        });
    }
    function onClick(ev) {
      const btn = ev.target.closest('button[data-act]');
      if (!btn || !container.contains(btn) || btn.disabled) return;
      if (btn.dataset.act === 'minus') step(-1);
      else if (btn.dataset.act === 'plus') step(1);
      else if (btn.dataset.act === 'set') send();
    }
    function onInput() {
      dirty = true;
      say('', '');
      controls();
    }
    function onKey(ev) {
      if (ev.key === 'Enter' && !setBtn.disabled) {
        ev.preventDefault();
        send();
      }
    }

    container.addEventListener('click', onClick);
    box.addEventListener('input', onInput);
    box.addEventListener('keydown', onKey);
    const off = ctx.subscribe(draw);
    draw();
    return () => {
      off();
      container.removeEventListener('click', onClick);
      box.removeEventListener('input', onInput);
      box.removeEventListener('keydown', onKey);
    };
  },
});
