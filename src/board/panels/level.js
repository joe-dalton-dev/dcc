'use strict';
/* global DCCBoard, DCCKit */
// Board panel `level` (spec ZA4-AC1; docs/TRACKER-UI.md "DM board"): level up some or all of the game's crawlers from
// the board, with the party page's reasons and labels, through the existing GM-only party op
// `levelUp { cids (1 to 12), reason, n?, adjust?, d2? }`. The form is made once, so a value being typed is never lost
// to an update; only the crawler list is redrawn, and a tick stays as the GM left it. New crawlers come ticked.
DCCBoard.register({
  id: 'level',
  title: 'Level up',
  roles: ['gm'],
  order: 60,
  mount(container, ctx) {
    const esc = (v) =>
      String(v === null || v === undefined ? '' : v).replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
      );
    const tid = (id) => `data-testid="${id}"`;
    const MAX_CIDS = 12;
    const REASONS = (window.DCCKit && DCCKit.LEVEL_REASONS) || ['hours', 'quest', 'boss', 'kill', 'grind', 'other'];
    const TIERS = (window.DCCKit && DCCKit.BOSS_TIERS) || [];
    // The party page's labels (src/tracker/tracker.js LVL_TEXT)
    const TEXT = {
      hours: 'Two hours of play (+1)',
      quest: 'Quest (+N)',
      boss: 'Boss (+tier)',
      kill: 'Kill (1d6 + adjustment)',
      grind: 'Grind (+1)',
      other: 'Other (+N)',
    };
    const REFUSED = {
      invalid: 'No level to add (Level 99 is the most)',
      not_found: 'That crawler is no longer here',
      forbidden: 'Only the GM can level up crawlers',
      rate: 'Too many changes at once. Wait a moment, then try again',
      closed: 'Not connected. Reload the page',
      offline: 'Not connected: wait for Live, then try again',
      stale: 'Changed on another device first: check it and try again',
    };
    const sname = (r) => String(r.identity.name).replace(/ \(sample\)$/, '');
    const unticked = new Set(); // crawler ids the GM unticked; everything else is ticked
    let sending = false;

    ctx.dom.html(
      container,
      `<div class="lvlb" ${tid('lvlb')}>
      <fieldset class="lvlb-picks"><legend>Crawlers</legend><div class="lvlb-list"></div></fieldset>
      <div class="g2"><div class="fld"><label for="lvlb-r">Reason</label><select class="inp" id="lvlb-r" ${tid('lvlb-reason')}>${REASONS.map((r) => `<option value="${esc(r)}">${esc(TEXT[r] || r)}</option>`).join('')}</select></div><div class="lvlb-more"></div></div>
      <div class="lvlb-d2"></div>
      <button type="button" class="btn gold" ${tid('lvlb-go')}>Level up</button>
      <div class="lvlb-out" role="status"></div></div>`,
    );
    const list = container.querySelector('.lvlb-list');
    const reason = container.querySelector('[data-testid="lvlb-reason"]');
    const more = container.querySelector('.lvlb-more');
    const d2Slot = container.querySelector('.lvlb-d2');
    const go = container.querySelector('[data-testid="lvlb-go"]');
    const out = container.querySelector('.lvlb-out');

    const crawlers = () => {
      const st = ctx.getState();
      return st && Array.isArray(st.crawlers) ? st.crawlers.map((c) => c.rec) : [];
    };
    const picked = () =>
      crawlers()
        .filter((r) => !unticked.has(r.id))
        .map((r) => r.id);

    function say(kind, text) {
      ctx.dom.html(
        out,
        text
          ? `<p class="msg${kind === 'ok' ? ' okm' : ''}" data-kind="${kind}" ${kind === 'ok' ? '' : 'role="alert"'} ${tid('lvlb-msg')}>${esc(text)}</p>`
          : '',
      );
    }
    function fields() {
      const why = reason.value;
      ctx.dom.html(
        more,
        why === 'quest' || why === 'other'
          ? `<div class="fld"><label for="lvlb-nv">Levels to add (1–15)</label><input class="inp" id="lvlb-nv" inputmode="numeric" value="1" ${tid('lvlb-n')}></div>`
          : why === 'boss'
            ? `<div class="fld"><label for="lvlb-nv">Boss tier</label><select class="inp" id="lvlb-nv" ${tid('lvlb-n')}>${TIERS.map((t) => `<option value="${esc(t.n)}">${esc(t.n)} ${esc(t.name)}</option>`).join('')}</select></div>`
            : why === 'kill'
              ? `<div class="fld"><label for="lvlb-av">Adjustment for the level gap (−15 to 15)</label><input class="inp" id="lvlb-av" inputmode="numeric" value="0" ${tid('lvlb-adjust')}></div>`
              : '',
      );
      ctx.dom.html(
        d2Slot,
        why === 'grind'
          ? `<label class="kchk"><input type="checkbox" ${tid('lvlb-d2')}> Roll 1d2 for the lowest level</label>`
          : '',
      );
    }
    function controls() {
      const n = Math.min(picked().length, MAX_CIDS);
      go.textContent = `Level up ${n} crawler${n === 1 ? '' : 's'}`;
      go.disabled = sending || n === 0;
    }
    let drawn = ''; // the list as last drawn (ids, names, levels, ticks), so an unchanged list is left alone
    function draw() {
      const rs = crawlers();
      const key = JSON.stringify(rs.map((r) => [r.id, sname(r), r.state.level, unticked.has(r.id)]));
      if (key !== drawn) {
        drawn = key;
        const had = document.activeElement && list.contains(document.activeElement) ? document.activeElement : null;
        const focusId = had ? had.dataset.cid : null;
        ctx.dom.html(
          list,
          rs.length
            ? rs
                .map(
                  (r) =>
                    `<label class="kchk"><input type="checkbox" data-cid="${esc(r.id)}" ${tid('lvlb-pick')}${unticked.has(r.id) ? '' : ' checked'}> <span><span ${tid('lvlb-name')}>${esc(sname(r))}</span> <span class="sm mut">Level ${esc(r.state.level)}</span></span></label>`,
                )
                .join('')
            : `<p class="sm mut" ${tid('lvlb-empty')}>No crawlers in this game yet.</p>`,
        );
        if (focusId) {
          const el = [...list.querySelectorAll('input[data-cid]')].find((x) => x.dataset.cid === focusId);
          if (el) el.focus();
        }
      }
      controls();
    }
    const toInt = (v, d) => {
      const n = Number(String(v).trim().replace('−', '-'));
      return Number.isInteger(n) ? n : d;
    };
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    function send() {
      const cids = picked().slice(0, MAX_CIDS);
      if (!cids.length) return;
      const why = REASONS.indexOf(reason.value) >= 0 ? reason.value : 'hours';
      const op = { type: 'levelUp', cids, reason: why };
      const nEl = container.querySelector('[data-testid="lvlb-n"]');
      const aEl = container.querySelector('[data-testid="lvlb-adjust"]');
      const dEl = container.querySelector('[data-testid="lvlb-d2"]');
      if (why === 'quest' || why === 'other') op.n = clamp(toInt(nEl && nEl.value, 1), 1, 15);
      if (why === 'boss') op.n = clamp(toInt(nEl && nEl.value, 1), 1, 6);
      if (why === 'kill') op.adjust = clamp(toInt(aEl && aEl.value, 0), -15, 15);
      if (why === 'grind') op.d2 = !!(dEl && dEl.checked);
      sending = true;
      say('', '');
      controls();
      ctx
        .send(op)
        .then(
          (r) => {
            const levels = (r && r.level) || {};
            const rs = crawlers();
            const t = cids
              .map((id) => {
                const x = rs.find((y) => y.id === id);
                const lv = Object.prototype.hasOwnProperty.call(levels, id) ? levels[id] : x && x.state.level;
                return x ? `${sname(x)} Level ${lv}` : '';
              })
              .filter(Boolean)
              .join(', ');
            say('ok', t || 'Levelled up.');
          },
          (e) => {
            const code = e && e.message;
            if (code !== 'dropped') say('error', REFUSED[code] || "That can't be done right now");
          },
        )
        .then(() => {
          sending = false;
          draw();
        });
    }
    function onClick(ev) {
      const b = ev.target.closest('button');
      if (b === go && !go.disabled) send();
    }
    function onChange(ev) {
      const t = ev.target;
      if (t === reason) {
        fields();
        say('', '');
      } else if (t.dataset && t.dataset.cid) {
        if (t.checked) unticked.delete(t.dataset.cid);
        else unticked.add(t.dataset.cid);
        drawn = '';
        draw();
      }
    }

    container.addEventListener('click', onClick);
    container.addEventListener('change', onChange);
    fields();
    const off = ctx.subscribe(draw);
    draw();
    return () => {
      off();
      container.removeEventListener('click', onClick);
      container.removeEventListener('change', onChange);
    };
  },
});
