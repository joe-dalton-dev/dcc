'use strict';
/* global DCCEffects */
// Panels (spec workstream P, docs/TRACKER-UI.md "Feed panel" and "Popularity panel"): the roll feed and the
// Popularity board, each `{ mount(container, ctx) → unmount }`, for the tracker now and the DM board later.
// ctx = { role: 'gm' | 'player', getState() → { crawlers: [{ rec, ver, claimed? }], logs: { cid: [entry] } },
//         subscribe(cb) → unsubscribe, send(op) → Promise, dom: DCCDom }.
// Classic script loaded after dom.js and before tracker.js: everything stays inside this function, so its names never
// meet the tracker's top-level ones. Exposes window.DCCPanels (feed, popularity) and window.DCCFeedView, the log row
// markup that the tracker's Log view shares with the feed panel. All markup goes through ctx.dom.html; every value
// put into markup is escaped here.
(() => {
  const FX = DCCEffects,
    P = DCCPlay;
  const M = '−';
  const esc = (v) =>
    String(v === null || v === undefined ? '' : v).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const sg = (n) => (n < 0 ? M + -n : '+' + n);
  const tid = (id) => `data-testid="${id}"`;
  const sname = (rec) => String(rec.identity.name).replace(/ \(sample\)$/, '');
  // Gear, advancement, loot and level entries (spec K, src/rules/kit.js) carry no total and no degree
  const KIT_KINDS = ['use', 'give', 'advance', 'loot', 'level', 'clock']; // clock: rests on the game clock (spec GC)
  const KINDS = ['d20', 'damage', 'effect', 'pop'].concat(KIT_KINDS);

  // ---------------------------------------------------------------- one log row (Log view and feed panel)
  function tm(t) {
    const d = new Date(t);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  // The kept die is plain, the other struck through
  function d20s(arr, mode) {
    const ki =
      arr.length > 1
        ? mode === 'adv'
          ? arr.indexOf(Math.max.apply(null, arr))
          : arr.indexOf(Math.min.apply(null, arr))
        : 0;
    return '[' + arr.map((v, i) => (i === ki ? esc(v) : `<s>${esc(v)}</s>`)).join(', ') + ']';
  }
  // A kit entry's detail: an advance's checks (skill, rank change, die) and what was learned, else its notes (what a
  // use did), else a level-up's dice, else its terms
  function kitText(e) {
    if (e.kind === 'advance' && Array.isArray(e.rolls))
      return e.rolls
        .map((o) => `${o.n} ${o.up ? o.rk + ' → ' + (o.rk + 1) : 'stays ' + o.rk} (${o.roll})`)
        .concat(e.learned ? ['Learned ' + e.learned] : [])
        .join(' · ');
    if (Array.isArray(e.notes) && e.notes.length) return e.notes.join(' · ');
    if (e.kind === 'level' && Array.isArray(e.dice) && e.dice.length) return '[' + e.dice.join(', ') + ']';
    return e.terms || '';
  }
  function diceHtml(e) {
    if (KIT_KINDS.indexOf(e.kind) >= 0) return esc(kitText(e));
    if (e.kind !== 'd20') return esc(e.terms);
    const pre = e.mode === 'adv' ? 'Adv ' : e.mode === 'dis' ? 'Dis ' : '';
    const first = Array.isArray(e.first)
      ? d20s(e.first, e.mode) + ` → <span class="ch ai" ${tid('log-reroll')}>AI Favor reroll</span> `
      : '';
    return `${pre}d20 ${first}${d20s(e.dice || [], e.mode)}${e.typed ? ` <span class="ch ty" ${tid('log-typed')}>typed</span>` : ''} ${esc(e.terms)}`;
  }
  // A show check's Popularity change, as the log row says it
  function popText(p) {
    if (p.party) return '+1 for the party';
    const note = String(p.note || '');
    return (
      'Popularity ' +
      sg(p.delta) +
      (/annoyed/.test(note) ? ' · host annoyed' : /likes you/.test(note) ? ' · host likes you' : '')
    );
  }
  function brinkHtml(b) {
    const dice = Array.isArray(b.dice) ? b.dice.join(', ') : '';
    return `<span class="ch ${b.saved ? 'ai' : 'rm'}" ${tid('log-brink')}>${b.saved ? 'Saved from the brink' : 'Brink check failed'}: CON ${esc(b.total)} vs ${esc(b.target)}${dice ? ` [${esc(dice)}]` : ''}</span>`;
  }
  /** One log entry as a row; rowId is 'log-row' (Log view) or 'feed-row' (feed panel). */
  function rowHtml(e, rowId) {
    const kind = KINDS.indexOf(e.kind) >= 0 ? e.kind : 'd20';
    const typed = e.source ? e.source === 'typed' : e.typed === true;
    const cls = kind === 'damage' || kind === 'effect' ? ' dmg' : kind === 'pop' ? ' popr' : '';
    const extra = [];
    if (kind === 'damage' && e.typed) extra.push(`<span class="ch ty" ${tid('log-typed')}>typed</span>`);
    if (kind === 'd20' && Array.isArray(e.fx) && e.fx.length)
      extra.push(`<span class="ch rm">Disadvantage from ${esc(e.fx.join(', '))}</span>`);
    if (kind === 'd20' && e.roll && e.roll.show)
      extra.push(
        e.pop
          ? `<span class="ch ai" ${tid('log-pop')}>${esc(popText(e.pop))}</span>`
          : `<span class="ch">Show check</span>`,
      );
    if (kind === 'effect') {
      if (e.type) extra.push(`<span class="ch">${esc(e.type)}</span>`);
      const sl = Number(e.slots) || 0;
      extra.push(
        `<span class="ch${sl ? ' rm' : ''}">${sl ? M + sl + ' slot' + (sl === 1 ? '' : 's') : 'no slot lost'}</span>`,
      );
      if (e.brink && typeof e.brink === 'object') extra.push(brinkHtml(e.brink));
    }
    if (kind === 'pop' && e.note) extra.push(`<span class="ch">${esc(e.note)}</span>`);
    const meta = `<span class="lmeta"><span class="ch src${typed ? ' ty' : ''}" ${tid('log-source')}>${typed ? 'typed' : 'app'}</span>${e.by ? ` <span ${tid('log-by')}>by ${esc(e.by === 'GM' ? 'DM' : e.by)}</span>` : ''}</span>`;
    const degree = kind === 'd20' ? P.degreeLabel(e.degree) || e.degree || '' : '';
    return `<div class="le${cls}" data-kind="${kind}" ${tid(rowId)}><span class="tm" ${tid('log-time')}>${tm(e.t)}</span><div class="wh"><b ${tid('log-who')}>${esc(e.who)} · ${esc(e.what)}</b><span class="num" ${tid('log-dice')}>${diceHtml(e)}</span>${extra.length ? `<span class="chips">${extra.join('')}</span>` : ''}${meta}</div><div class="tt"><span ${tid('log-total')}>${esc(e.total)}</span><small ${tid('log-degree')}>${esc(degree)}&nbsp;</small></div></div>`;
  }
  /** The newest 50 entries over every crawler (or crawler cid), DCCEffects.feed over a ctx-shaped state. */
  function rows(state, cid) {
    const s = state || {};
    const opts = { n: 50 };
    if (cid) opts.cid = cid;
    return FX.feed(s.logs || {}, s.crawlers || [], opts);
  }

  // ---------------------------------------------------------------- shared mount plumbing
  // Keeps focus on the same control across a re-render: controls carry a data-k key unique in the panel
  function keepFocus(container, draw) {
    const a = document.activeElement;
    const k = a && container.contains(a) && a.dataset ? a.dataset.k : null;
    draw();
    if (!k) return;
    const el = [...container.querySelectorAll('[data-k]')].find((x) => x.dataset.k === k);
    if (el) el.focus({ preventScroll: true });
  }
  function mounter(build) {
    return {
      mount(container, ctx) {
        const p = build(container, ctx);
        const draw = () => keepFocus(container, () => ctx.dom.html(container, p.html()));
        const onClick = (ev) => {
          const el = ev.target.closest('[data-pa]');
          if (!el || el.disabled || !container.contains(el)) return;
          if (p.click(el.dataset.pa, el) !== false) draw();
        };
        const onChange = (ev) => {
          const el = ev.target;
          if (!el.dataset || !el.dataset.pc || !container.contains(el)) return;
          p.change(el.dataset.pc, el);
          draw();
        };
        container.addEventListener('click', onClick);
        container.addEventListener('change', onChange);
        p.redraw = draw;
        const off = ctx.subscribe(draw);
        draw();
        let on = true;
        return function unmount() {
          if (!on) return;
          on = false;
          container.removeEventListener('click', onClick);
          container.removeEventListener('change', onChange);
          if (typeof off === 'function') off();
          ctx.dom.html(container, '');
        };
      },
    };
  }

  // ---------------------------------------------------------------- feed panel (P3-AC3)
  function feedPanel(container, ctx) {
    let cid = '';
    return {
      html() {
        const st = ctx.getState() || {},
          cs = st.crawlers || [];
        if (cid && !cs.some((c) => c.rec.id === cid)) cid = '';
        const list = rows(st, cid);
        const opts =
          `<option value="">Everyone</option>` +
          cs
            .map(
              (c) =>
                `<option value="${esc(c.rec.id)}"${c.rec.id === cid ? ' selected' : ''}>${esc(sname(c.rec))}</option>`,
            )
            .join('');
        return `<section class="card feed-panel" ${tid('feed-panel')} aria-label="Roll feed"><div class="h4"><h3>Roll feed</h3><span class="sm mut">newest 50</span></div>
        <div class="fld"><label for="ff-${esc(cid || 'all')}" class="lbl">Show rolls for</label><select class="inp" id="ff-${esc(cid || 'all')}" data-pc="filter" data-k="filter" ${tid('feed-filter')}>${opts}</select></div>
        ${list.length ? `<div class="lg">${list.map((e) => rowHtml(e, 'feed-row')).join('')}</div>` : `<p class="msg gm" ${tid('feed-empty')}>No rolls yet.</p>`}</section>`;
      },
      click() {
        return false;
      },
      change(k, el) {
        if (k === 'filter') cid = el.value;
      },
    };
  }

  // ---------------------------------------------------------------- Popularity panel (P5-AC3)
  const ONCE_TXT = { weapon: 'given once', charisma: 'given once' };
  function popPanel(container, ctx) {
    const gm = ctx.role === 'gm';
    const ui = { open: null, ticks: [], msg: '' };
    let self = null;
    const cha = (rec) => rec.stats.CHA.enh;
    const popOf = (rec) => FX.cleanPop(rec.state.pop);
    const awardOk = (rec, a) => {
      const p = popOf(rec);
      if (a.once && p.awards.indexOf(a.id) >= 0) return false;
      return !a.needs || cha(rec) >= a.needs.min;
    };
    const lossOk = (rec, l) => {
      if (popOf(rec).losses.indexOf(l.id) >= 0) return false;
      return !l.needs || cha(rec) <= l.needs.max;
    };
    const find = (cid) => ((ctx.getState() || {}).crawlers || []).find((c) => c.rec.id === cid) || null;
    function send(op, c) {
      return ctx.send(Object.assign({ cid: c.rec.id, base: c.ver }, op));
    }
    function say(t) {
      ui.msg = t;
      if (self && self.redraw) self.redraw();
    }
    function award(c, a) {
      return send({ type: 'popAward', reason: a.id }, c).then(
        () => `${sname(c.rec)}: Popularity +1 (${a.short})`,
        () => null,
      );
    }
    function rankRow(c) {
      const r = c.rec,
        id = esc(r.id),
        n = esc(sname(r));
      let h = `<div class="pop-rank" ${tid('pop-rank')} data-id="${id}" data-name="${id}"><div class="pop-top"><b ${tid('pop-rank-name')}>${n}</b><span class="pop-v" ${tid('pop-rank-value')}>${esc(r.state.popularity)}</span></div>`;
      if (!gm) return h + '</div>';
      h += `<div class="chips" role="group" aria-label="Awards for ${n}">${FX.AWARDS.map((a) => {
        const ok = awardOk(r, a);
        const why = ok ? '' : a.once && popOf(r).awards.indexOf(a.id) >= 0 ? ONCE_TXT[a.id] : 'needs CHA 10+';
        return `<button class="ch" data-pa="award" data-cid="${id}" data-reason="${a.id}" data-k="award-${id}-${a.id}" ${tid('pop-award')} title="${esc(a.label)}" ${ok ? '' : 'disabled'}>+1 ${esc(a.short)}<span class="vh"> for ${n}</span>${why ? `<small> · ${esc(why)}</small>` : ''}</button>`;
      }).join('')}</div>`;
      const open = ui.open === r.id;
      h += `<button class="btn" data-pa="loss-open" data-cid="${id}" data-k="lopen-${id}" aria-expanded="${open}" ${tid('pop-loss-open')}>${open ? 'Close the losses form' : 'End of Floor 2 losses…'}</button>`;
      if (open) {
        const n2 = ui.ticks.length;
        h += `<fieldset class="pop-loss-form"><legend>End of Floor 2 losses for ${n}</legend>${FX.LOSSES.map((l) => {
          const taken = popOf(r).losses.indexOf(l.id) >= 0,
            ok = lossOk(r, l),
            on = ok && ui.ticks.indexOf(l.id) >= 0;
          const why = taken ? 'already taken' : ok ? '' : 'needs CHA 5 or less';
          return `<label class="pop-chk"><input type="checkbox" data-pc="tick" data-reason="${l.id}" data-k="tick-${l.id}" ${tid('pop-loss')}${on ? ' checked' : ''}${ok ? '' : ' disabled'}><span>${esc(l.label)}${why ? ` <small class="mut">(${why})</small>` : ''}</span></label>`;
        }).join('')}
        <button class="btn red" data-pa="loss-apply" data-cid="${id}" data-k="lapply-${id}" ${tid('pop-loss-apply')} ${n2 ? '' : 'disabled'}>${n2 ? `Take ${M}${n2} Popularity` : 'Tick a loss first'}</button></fieldset>`;
      }
      return h + '</div>';
    }
    self = {
      html() {
        const st = ctx.getState() || {};
        const cs = (st.crawlers || []).slice().sort((a, b) => {
          const d = b.rec.state.popularity - a.rec.state.popularity;
          return d || sname(a.rec).localeCompare(sname(b.rec));
        });
        if (ui.open && !cs.some((c) => c.rec.id === ui.open)) ui.open = null;
        let h = `<section class="card pop-panel" ${tid('pop-panel')} aria-label="Popularity"><div class="h4"><h3>Popularity</h3><span class="sm mut">Floor 2 on · highest first</span></div>`;
        h += `<div class="ls">${cs.map(rankRow).join('') || '<p class="sm mut">No crawlers yet.</p>'}</div>`;
        if (gm && cs.length)
          h += `<div class="fld"><span class="lbl">Award to everyone</span><div class="chips">${FX.AWARDS.filter(
            (a) => !a.once,
          )
            .map(
              (a) =>
                `<button class="ch ai" data-pa="award-all" data-reason="${a.id}" data-k="all-${a.id}" ${tid('pop-award-all')} title="${esc(a.label)}">Everyone +1: ${esc(a.short)}</button>`,
            )
            .join('')}</div></div>`;
        if (ui.msg) h += `<p class="msg okm" role="status" ${tid('pop-msg')}>${esc(ui.msg)}</p>`;
        return h + '</section>';
      },
      click(k, el) {
        const ds = el.dataset;
        if (k === 'loss-open') {
          const c = find(ds.cid);
          if (!c) return;
          if (ui.open === ds.cid) ui.open = null;
          else {
            ui.open = ds.cid;
            // Charisma 5 or less is ticked from the sheet (enhanced CHA), when not yet taken
            const low = FX.LOSSES.find((l) => l.id === 'lowCharisma');
            ui.ticks = low && lossOk(c.rec, low) ? ['lowCharisma'] : [];
          }
          ui.msg = '';
          return;
        }
        if (k === 'award') {
          const c = find(ds.cid),
            a = FX.AWARDS.find((x) => x.id === ds.reason);
          if (!c || !a || !awardOk(c.rec, a)) return false;
          award(c, a).then((t) => t && say(t));
          return false;
        }
        if (k === 'award-all') {
          const a = FX.AWARDS.find((x) => x.id === ds.reason && !x.once);
          const cs = (ctx.getState() || {}).crawlers || [];
          if (!a || !cs.length) return false;
          Promise.all(cs.map((c) => award(c, a))).then((done) => {
            const n = done.filter(Boolean).length;
            say(`Everyone: Popularity +1 (${a.short}) for ${n} crawler${n === 1 ? '' : 's'}`);
          });
          return false;
        }
        if (k === 'loss-apply') {
          const c = find(ds.cid),
            picked = FX.LOSSES.filter((l) => ui.ticks.indexOf(l.id) >= 0 && c && lossOk(c.rec, l)).map((l) => l.id);
          if (!c || !picked.length) return false;
          send({ type: 'popLoss', reasons: picked }, c).then(
            () => {
              ui.open = null;
              ui.ticks = [];
              say(`${sname(c.rec)}: Popularity ${M}${picked.length} (end of Floor 2)`);
            },
            () => {},
          );
          return false;
        }
        return false;
      },
      change(k, el) {
        if (k !== 'tick') return;
        const id = el.dataset.reason,
          i = ui.ticks.indexOf(id);
        if (el.checked && i < 0) ui.ticks.push(id);
        if (!el.checked && i >= 0) ui.ticks.splice(i, 1);
      },
    };
    return self;
  }

  // Spec ZC4-AC1: a crawler is a sample only when the server seeded it as one (`sample: true` on the record).
  // A record with no `sample` key at all (stored before ZC) counts only if it is among the game's first three
  // crawlers and its number is one of DCCSamples' numbers. `list` is the game's records in order.
  const isSample = (rec, list) => {
    if (!rec) return false;
    if (rec.sample === true) return true;
    if ('sample' in rec) return false;
    const nos =
      typeof DCCSamples !== 'undefined' && DCCSamples.DRAFTS ? DCCSamples.DRAFTS.map((d) => String(d.no)) : [];
    const i = Array.isArray(list) ? list.findIndex((r) => r && r.id === rec.id) : -1;
    return i >= 0 && i < 3 && nos.indexOf(String((rec.identity && rec.identity.no) || '')) >= 0;
  };

  const panels = (window.DCCPanels = window.DCCPanels || {});
  panels.isSample = isSample;
  panels.feed = mounter(feedPanel);
  panels.popularity = mounter(popPanel);
  window.DCCFeedView = { esc, rowHtml, rows, popText };
})();
