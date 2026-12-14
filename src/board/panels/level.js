'use strict';
/* global DCCBoard, DCCKit */
// Board panel `level` (spec ZA4-AC1; docs/TRACKER-UI.md "DM board"): level up some or all of the game's crawlers from
// the board, with the party page's reasons and labels, through the existing GM-only party op
// `levelUp { cids (1 to 12), reason, n?, adjust?, d2? }`. The form is made once, so a value being typed is never lost
// to an update; only the crawler list is redrawn, and a tick stays as the DM left it. New crawlers come ticked, samples unticked (ZB4-AC3).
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
      forbidden: 'Only the DM can level up crawlers',
      rate: 'Too many changes at once. Wait a moment, then try again',
      closed: 'Not connected. Reload the page',
      offline: 'Not connected: wait for Live, then try again',
      stale: 'Changed on another device first: check it and try again',
    };
    const sname = (r) => String(r.identity.name).replace(/ \(sample\)$/, '');
    // Spec ZB4-AC3: a crawler made from the samples (one of DCCSamples' numbers) starts unticked, the rest ticked;
    // a tick the DM changed stays as left
    const SAMPLE_NOS =
      typeof DCCSamples !== 'undefined' && DCCSamples.DRAFTS ? DCCSamples.DRAFTS.map((d) => String(d.no)) : [];
    const isSample = (r) => SAMPLE_NOS.indexOf(String((r.identity && r.identity.no) || '')) >= 0;
    const ticks = new Map(); // crawler id -> ticked, for the ones the DM changed
    const ticked = (r) => (ticks.has(r.id) ? ticks.get(r.id) : !isSample(r));
    let sending = false;
    let asking = false; // spec ZB4-AC4: Level up asks first, inline

    ctx.dom.html(
      container,
      `<div class="lvlb" ${tid('lvlb')}>
      <fieldset class="lvlb-picks"><legend>Crawlers</legend><div class="lvlb-list"></div></fieldset>
      <div class="g2"><div class="fld"><label for="lvlb-r">Reason</label><select class="inp" id="lvlb-r" ${tid('lvlb-reason')}>${REASONS.map((r) => `<option value="${esc(r)}">${esc(TEXT[r] || r)}</option>`).join('')}</select></div><div class="lvlb-more"></div></div>
      <div class="lvlb-d2"></div>
      <div class="lvlb-acts"><button type="button" class="btn gold" ${tid('lvlb-go')}>Level up</button><span class="lvlb-ask" role="group" aria-label="Level up" hidden><button type="button" class="btn gold" ${tid('lvlb-confirm')}>Level up</button><button type="button" class="btn" ${tid('lvlb-cancel')}>Cancel</button></span></div>
      <div class="lvlb-out" role="status"></div></div>`,
    );
    const list = container.querySelector('.lvlb-list');
    const reason = container.querySelector('[data-testid="lvlb-reason"]');
    const more = container.querySelector('.lvlb-more');
    const d2Slot = container.querySelector('.lvlb-d2');
    const go = container.querySelector('[data-testid="lvlb-go"]');
    const ask = container.querySelector('.lvlb-ask');
    const yes = container.querySelector('[data-testid="lvlb-confirm"]');
    const no = container.querySelector('[data-testid="lvlb-cancel"]');
    const out = container.querySelector('.lvlb-out');

    const crawlers = () => {
      const st = ctx.getState();
      return st && Array.isArray(st.crawlers) ? st.crawlers.map((c) => c.rec) : [];
    };
    const picked = () =>
      crawlers()
        .filter(ticked)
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
      if (n === 0) asking = false;
      go.textContent = `Level up ${n} crawler${n === 1 ? '' : 's'}`;
      go.disabled = sending || n === 0;
      go.hidden = asking;
      ask.hidden = !asking;
      yes.textContent = `Level up ${n}`;
      yes.disabled = sending || n === 0;
    }
    let drawn = ''; // the list as last drawn (ids, names, levels, ticks), so an unchanged list is left alone
    function draw() {
      const rs = crawlers();
      const key = JSON.stringify(rs.map((r) => [r.id, sname(r), r.state.level, ticked(r), isSample(r)]));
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
                    `<label class="kchk"><input type="checkbox" data-cid="${esc(r.id)}" ${tid('lvlb-pick')}${ticked(r) ? ' checked' : ''}> <span><span ${tid('lvlb-name')}>${esc(sname(r))}</span> <span class="sm mut">Level ${esc(r.state.level)}</span>${isSample(r) ? ` <span class="ch smp" ${tid('sample-chip')}>Sample</span>` : ''}</span></label>`,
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
      if (b === go && !go.disabled) {
        asking = true;
        say('', '');
        controls();
        yes.focus();
      } else if (b === no) {
        asking = false;
        controls();
        go.focus();
      } else if (b === yes && !yes.disabled) {
        asking = false;
        send();
        go.focus();
      }
    }
    function onChange(ev) {
      const t = ev.target;
      if (t === reason) {
        fields();
        say('', '');
      } else if (t.dataset && t.dataset.cid) {
        ticks.set(t.dataset.cid, !!t.checked);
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
