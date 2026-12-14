'use strict';
/* global DCCBoard */
// Built-in panel `roster` (spec H4-AC6; docs/TRACKER-UI.md "Panel roster"): a live card per crawler with quick
// actions. Each card's readout is redrawn when that crawler's version changes; its controls (the amount box) are made
// once, so typing is never lost to an update.
DCCBoard.register({
  id: 'roster',
  title: 'Roster',
  roles: ['gm'],
  order: 10,
  mount(container, ctx) {
    const P = DCCPlay;
    const esc = (v) =>
      String(v === null || v === undefined ? '' : v).replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
      );
    const tid = (id) => `data-testid="${id}"`;
    const sname = (r) => String(r.identity.name).replace(/ \(sample\)$/, '');
    const isDying = (r) => r.state.dying !== null && r.state.dying !== undefined;
    const cards = new Map(); // cid -> { el, info, msg, ver, key }
    let partyId = '';
    // Spec ZB4-AC3: a crawler made from the samples carries one of the three sample numbers in DCCSamples
    const SAMPLE_NOS =
      typeof DCCSamples !== 'undefined' && DCCSamples.DRAFTS ? DCCSamples.DRAFTS.map((d) => String(d.no)) : [];
    const isSample = (r) => SAMPLE_NOS.indexOf(String((r.identity && r.identity.no) || '')) >= 0;
    const unclaimed = (c) => !c.claimed && !(typeof c.player === 'string' && c.player);
    let clearAsk = false;
    let clearing = false;
    let clearMsg = '';

    ctx.dom.html(container, `<div class="rc-bar"></div><div class="rgrid" ${tid('roster')}></div>`);
    const bar = container.firstElementChild;
    const grid = container.lastElementChild;
    const samplesLeft = (state) =>
      state && state.crawlers ? state.crawlers.filter((c) => unclaimed(c) && isSample(c.rec)) : [];
    let barKey = null;
    function drawBar(state) {
      const n = samplesLeft(state).length;
      const key = `${n}|${clearAsk}|${clearing}|${clearMsg}`;
      if (key === barKey) return;
      const had = document.activeElement && bar.contains(document.activeElement);
      barKey = key;
      if (!n) clearAsk = false;
      const msg = clearMsg
        ? `<p class="msg" data-kind="error" role="alert" ${tid('roster-clear-msg')}>${esc(clearMsg)}</p>`
        : '';
      ctx.dom.html(
        bar,
        !n
          ? msg
          : clearAsk
            ? `<div class="rc-ask" role="group" aria-label="Remove the sample crawlers"><p class="sm">Remove ${n} sample crawler${n === 1 ? '' : 's'} nobody has claimed? Players' own crawlers stay.</p><div class="row"><button type="button" class="btn red" data-clear="confirm" ${tid('roster-clear-confirm')} ${clearing ? 'disabled' : ''}>Remove ${n}</button><button type="button" class="btn" data-clear="cancel" ${tid('roster-clear-cancel')}>Keep them</button></div>${msg}</div>`
            : `<div class="row"><button type="button" class="btn" data-clear="ask" ${tid('roster-clear-samples')}>Remove the sample crawlers</button></div>${msg}`,
      );
      if (had) {
        const b = bar.querySelector('button:not([disabled])');
        if (b) b.focus();
      }
    }
    function clearSamples() {
      const ids = samplesLeft(ctx.getState()).map((c) => c.rec.id);
      if (!ids.length || clearing) return;
      clearing = true;
      clearMsg = '';
      drawBar(ctx.getState());
      let failed = false;
      ids
        .reduce(
          (p, cid) =>
            p.then(() =>
              ctx.send({ type: 'remove', cid }).catch((e) => {
                if (!(e && e.message === 'not_found')) failed = true;
              }),
            ),
          Promise.resolve(),
        )
        .then(() => {
          clearing = false;
          clearAsk = false;
          clearMsg = failed ? "Some samples weren't removed. Try again." : '';
          barKey = null;
          drawBar(ctx.getState());
        });
    }
    function onBar(ev) {
      const b = ev.target.closest('button[data-clear]');
      if (!b) return;
      const a = b.dataset.clear;
      if (a === 'ask') {
        clearAsk = true;
        clearMsg = '';
      } else if (a === 'cancel') clearAsk = false;
      else if (a === 'confirm') return clearSamples();
      drawBar(ctx.getState());
    }

    function playerOf(c) {
      if (typeof c.player === 'string') return c.player || 'Unassigned';
      return c.claimed ? 'Claimed' : 'Unclaimed';
    }
    function infoHtml(c) {
      const r = c.rec;
      const st = r.state;
      const d = P.derive(r);
      const dying = isDying(r);
      const slots = [];
      for (let i = 0; i < 10; i++) slots.push(`<span class="${i < d.slotsNow ? 'on' : 'off'}"></span>`);
      return `<div class="rc-top"><b ${tid('roster-name')}>${esc(sname(r))}</b>${isSample(r) ? `<span class="ch smp" ${tid('sample-chip')}>Sample</span>` : ''}<span class="sm mut" ${tid('roster-player')}>${esc(playerOf(c))}</span></div>
      <div class="rhb ${d.band}" data-band="${d.band}" role="img" aria-label="Health: ${d.slotsNow} of 10 slots, ${d.pct} percent" ${tid('roster-health')}>${slots.join('')}</div>
      <div class="rc-stats"><span class="band ${d.band}" ${tid('roster-band')}>${d.pct}%${st.dead ? ' · Dead' : dying ? ' · Dying ' + st.dying : ''}</span>
      <span class="num" ${tid('roster-mana')}>${st.mana}/${d.maxMana} mana</span>
      ${dying && !st.dead ? `<span class="ch rm" ${tid('roster-dying')}>Dying</span>` : ''}
      <span>AI Favor <b class="num" ${tid('roster-favor')}>${st.aiFavor}</b></span>
      ${st.floor >= 2 ? `<span>Popularity <b class="num" ${tid('roster-pop')}>${st.popularity}</b></span>` : ''}
      <span class="sm mut">Floor ${st.floor}</span></div>`;
    }
    function actHtml(c) {
      const id = esc(c.rec.id);
      const name = esc(sname(c.rec));
      return `<label class="vh" for="ra-${id}">Damage amount for ${name} (health; blank is one slot)</label>
      <input class="inp" id="ra-${id}" type="number" inputmode="numeric" min="1" max="9999" placeholder="Amount" ${tid('roster-amount')}>
      <button class="btn red" data-act="damage" aria-label="Damage ${name}" ${tid('roster-damage')}>Damage</button>
      <div class="row"><button class="btn" data-act="heal" ${tid('roster-heal')}>Heal 1 slot<span class="vh"> for ${name}</span></button>
      <button class="btn gold" data-act="favor-up" ${tid('roster-favor-up')}>Favor +1<span class="vh"> AI Favor for ${name}</span></button>
      <button class="btn" data-act="favor-down" ${tid('roster-favor-down')}>Favor −1<span class="vh"> AI Favor for ${name}</span></button>
      <a class="btn ghost" href="/p/${esc(partyId)}?crawler=${encodeURIComponent(c.rec.id)}" ${tid('roster-open')}>Open</a></div>`;
    }

    function draw(state) {
      if (!state) return;
      drawBar(state);
      partyId = state.party && typeof state.party.id === 'string' ? state.party.id : partyId;
      if (!state.crawlers.length) {
        cards.forEach((k) => k.el.remove());
        cards.clear();
        if (!grid.querySelector('[data-testid="roster-empty"]'))
          ctx.dom.html(
            grid,
            `<p class="msg gm" ${tid('roster-empty')}>No crawlers in this party yet. Add them on the tracker.</p>`,
          );
        return;
      }
      const empty = grid.querySelector('[data-testid="roster-empty"]');
      if (empty) empty.remove();
      const seen = new Set();
      state.crawlers.forEach((c, i) => {
        const cid = c.rec.id;
        seen.add(cid);
        let k = cards.get(cid);
        if (!k) {
          const el = document.createElement('article');
          el.className = 'rcard';
          el.dataset.testid = 'roster-card';
          el.dataset.id = cid;
          ctx.dom.html(
            el,
            `<div class="rc-info"></div><div class="rc-act">${actHtml(c)}</div><div class="rc-msg" role="status"></div>`,
          );
          k = { el, info: el.querySelector('.rc-info'), msg: el.querySelector('.rc-msg'), key: null };
          cards.set(cid, k);
        }
        const key = `${c.ver}|${playerOf(c)}`;
        if (k.key !== key) {
          k.key = key;
          ctx.dom.html(k.info, infoHtml(c));
          k.el.classList.toggle('dying', isDying(c.rec));
          k.el.querySelector('[data-act="favor-down"]').disabled = c.rec.state.aiFavor <= 0;
        }
        if (grid.children[i] !== k.el) grid.insertBefore(k.el, grid.children[i] || null);
      });
      cards.forEach((k, cid) => {
        if (!seen.has(cid)) {
          k.el.remove();
          cards.delete(cid);
        }
      });
    }

    const REASONS = {
      forbidden: "That isn't yours to change.",
      not_found: 'That crawler is no longer in the party.',
      stale: 'It changed on another device first. Nothing was overwritten; try again.',
      rate: 'Too many changes at once. Wait a moment.',
      closed: 'Not connected. Reload the page.',
    };
    function say(k, text) {
      ctx.dom.html(k.msg, text ? `<p class="msg" data-kind="error" ${tid('roster-msg')}>${esc(text)}</p>` : '');
    }
    function act(k, cid, op, btn) {
      say(k, '');
      btn.disabled = true;
      return ctx
        .send(Object.assign({ cid }, op))
        .then(
          () => {},
          (e) => {
            const code = e && e.message;
            if (code !== 'dropped') say(k, REASONS[code] || "That can't be done right now.");
          },
        )
        .then(() => {
          const s = ctx.getState();
          const c = s && s.crawlers.find((x) => x.rec.id === cid);
          btn.disabled = btn.dataset.act === 'favor-down' && (!c || c.rec.state.aiFavor <= 0);
        });
    }
    function onClick(ev) {
      const btn = ev.target.closest('button[data-act]');
      const card = btn && btn.closest('[data-testid="roster-card"]');
      if (!card) return;
      const cid = card.dataset.id;
      const k = cards.get(cid);
      const s = ctx.getState();
      const c = s && s.crawlers.find((x) => x.rec.id === cid);
      if (!k || !c) return;
      const a = btn.dataset.act;
      if (a === 'damage') {
        const box = card.querySelector('[data-testid="roster-amount"]');
        const typed = parseInt(box.value, 10);
        const one = Math.max(1, P.derive(c.rec).slotValue);
        const amount = Number.isFinite(typed) && typed > 0 ? Math.min(typed, 9999) : one;
        act(k, cid, { type: 'damage', amount, mode: 'normal' }, btn).then(() => {
          box.value = '';
        });
      } else if (a === 'heal') act(k, cid, { type: 'heal', slots: 1 }, btn);
      else if (a === 'favor-up') act(k, cid, { type: 'adjust', field: 'aiFavor', delta: 1 }, btn);
      else if (a === 'favor-down') act(k, cid, { type: 'adjust', field: 'aiFavor', delta: -1 }, btn);
    }

    container.addEventListener('click', onClick);
    bar.addEventListener('click', onBar);
    const off = ctx.subscribe(draw);
    draw(ctx.getState());
    return () => {
      off();
      container.removeEventListener('click', onClick);
      bar.removeEventListener('click', onBar);
    };
  },
});
