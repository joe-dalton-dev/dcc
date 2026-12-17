'use strict';
/* exported DCCClockUI */
/* global DCCClock */
// The game clock on screen (spec GC; mockup v3, Joseph 16 Dec 2026): the strip in the red header (DM and players,
// in a fight too) and the Floor clock tile at the bottom (the DM board's panel and the player's Sheet tab), which
// starts minimised and opens to more. Only the DM moves the clock; players start and stop their own rests.
// Classic script, loaded after /js/dcc-rules.js (DCCClock). Markup only through the page's DCCDom; every value put in
// markup is escaped here. Clicks: elements carry data-clk (actions) and data-clk-in (the Set time fields).
const DCCClockUI = (() => {
  const C = () => DCCClock;
  const esc = (v) =>
    String(v === null || v === undefined ? '' : v).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const tid = (id) => `data-testid="${id}"`;
  const pad = (n) => String(n).padStart(2, '0');
  const sname = (rec) => String(rec.identity.name).replace(/ \(sample\)$/, '');
  const REST_KINDS = ['short', 'long', 'day'];
  const SHORT = { short: 'Short', long: 'Long', day: 'Day' };
  const REASONS = {
    forbidden: 'Only the DM moves the clock.',
    crossing: 'The clock did something new in that time. Try again to choose what to do with it.',
    resting: 'Already resting.',
    not_resting: 'Not resting now.',
    dead: "A dead crawler can't rest.",
    stale: 'That changed on another screen. Try again.',
    rate: 'Too many changes at once. Wait a moment.',
    closed: 'Not connected. Reload the page.',
  };
  const reason = (e) => REASONS[e && e.message] || "That can't be done right now.";

  // ------------------------------------------------------------ shared readings
  function hm(s) {
    s = Math.max(0, s);
    return Math.floor(s / 3600) + ':' + pad(Math.floor((s % 3600) / 60));
  }
  function pctUsed(c) {
    return Math.min(100, (100 * c.t) / C().total(c));
  }
  function bar(c, cls) {
    const p = pctUsed(c);
    // A <progress> (no inline style: the CSP allows none), styled in clock.css
    return `<progress class="${cls}" max="1000" value="${Math.round(p * 10)}" aria-label="${Math.round(p)} percent of the floor's time used"></progress>`;
  }
  function inFight(fight) {
    return !!(fight && fight.round >= 0 && fight.id);
  }

  /** The strip in the red header: the floor, time to collapse, a bar, the time, the fight round, a flashback. */
  function headHtml(c, fight) {
    if (!c) return '';
    const K = C();
    const left = K.left(c);
    const fighting = inFight(fight);
    const gone = left === 0;
    const flash = c.now !== null;
    const what = gone ? 'Floor collapsed' : `${K.span(left)} to collapse`;
    return `<div class="clk-h${flash ? ' flash' : ''}" ${tid('clock-head')}>
<span class="clk-f"><b class="wide">Floor ${esc(c.floor)} · <span ${tid('clock-left')}>${esc(what)}</span></b><b class="narrow" aria-hidden="true">F${esc(c.floor)} · ${gone ? 'collapsed' : esc(hm(left)) + ' left'}</b></span>
${bar(c, 'clk-bar')}
<span class="clk-t" ${tid('clock-stamp')}>${esc(K.stamp(c.t, fighting))}</span>${fighting ? `<span class="clk-chip" ${tid('clock-round')}>Round ${esc(fight.round)}</span>` : ''}${flash ? `<span class="clk-chip fl" ${tid('clock-flash-chip')}>Flashback</span>` : ''}</div>`;
  }

  // ------------------------------------------------------------ the tile
  /**
   * A Floor clock tile. opts: { role: 'gm' | 'player', bare (the board panel's own heading names it), getState() (the party state: clock, crawlers, fight, you),
   * cid() (the player's own crawler id, or null), send(op) → Promise, redraw() }. Returns { html(), click(el),
   * input(el) }: click and input return true when they handled the element.
   */
  function tile(opts) {
    const ui = { open: false, mode: null, msg: null, busy: false, setDay: 1, setTime: '', setDays: 5, back: null };
    const gm = opts.role === 'gm';
    const say = (kind, t) => {
      ui.msg = t ? { kind, t } : null;
    };
    function state() {
      return opts.getState() || {};
    }
    function send(op, done) {
      ui.busy = true;
      say('', '');
      opts.redraw();
      return opts.send(op).then(
        (r) => {
          ui.busy = false;
          if (done) done(r);
          opts.redraw();
        },
        (e) => {
          ui.busy = false;
          if (!(e && e.message === 'dropped')) say('error', reason(e));
          opts.redraw();
        },
      );
    }

    // -------------------------------------------------------- the DM's moves
    function move(by, why) {
      const c = state().clock;
      if (!c) return;
      const K = C();
      const hi = c.now !== null ? c.now : K.total(c);
      const to = Math.max(0, Math.min(hi, c.t + by));
      if (to < c.t && c.now === null && K.crossed(c, to).length) {
        ui.mode = 'confirm';
        ui.back = { by, why, to };
        opts.redraw();
        return;
      }
      send(why ? { type: 'clockMove', by, why } : { type: 'clockMove', by });
    }
    function setTo() {
      const c = state().clock;
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(ui.setTime).trim());
      if (!c || !m || Number(m[1]) > 29 || Number(m[2]) > 59)
        return say('error', 'Type the time as hours and minutes, 00:00 to 29:59.');
      const K = C();
      const to = (ui.setDay - 1) * K.DAY + Number(m[1]) * 3600 + Number(m[2]) * 60;
      const days = ui.setDays;
      const after = () => {
        if (to === c.t) return;
        if (to < c.t && c.now === null && K.crossed(c, to).length) {
          ui.mode = 'confirm';
          ui.back = { to, set: true };
          return opts.redraw();
        }
        ui.mode = null;
        send({ type: 'clockMove', to, why: 'set' });
      };
      if (days !== c.days) {
        if (days * K.DAY < Math.max(c.t, to))
          return say('error', `The floor can't end before Day ${K.stamp(Math.max(c.t, to)).slice(4)}.`);
        return send({ type: 'clockDays', days }, () => {
          ui.mode = null;
          after();
        });
      }
      ui.mode = null;
      after();
    }
    function answer(how) {
      const b = ui.back;
      ui.mode = null;
      ui.back = null;
      if (!b || !how) return opts.redraw();
      send(
        b.set
          ? { type: 'clockMove', to: b.to, why: 'set', how }
          : Object.assign({ type: 'clockMove', by: b.by, how }, b.why ? { why: b.why } : {}),
      );
    }
    function openSet() {
      const c = state().clock;
      if (!c) return;
      const K = C();
      ui.mode = 'set';
      ui.setDay = Math.floor(c.t / K.DAY) + 1;
      const r = c.t % K.DAY;
      ui.setTime = pad(Math.floor(r / 3600)) + ':' + pad(Math.floor((r % 3600) / 60));
      ui.setDays = c.days;
      say('', '');
      opts.redraw();
    }

    // -------------------------------------------------------- the player's rests
    function mine() {
      const id = opts.cid && opts.cid();
      const s = state();
      return id && s.crawlers ? s.crawlers.find((c) => c.rec.id === id) || null : null;
    }
    function rest(kind, away) {
      const me = mine();
      if (!me) return;
      const op = { type: 'restStart', cid: me.rec.id, kind };
      if (away) op.away = true;
      send(op, (r) => {
        if (r && r.instant) say('ok', `${C().REST_NAMES[kind]} done: you're healed.`);
        else
          say(
            'ok',
            away
              ? 'Your crawler rests until you are back.'
              : `${C().REST_NAMES[kind]} started. It ends as the DM moves the clock.`,
          );
      });
    }
    function stop() {
      const me = mine();
      if (me) send({ type: 'restStop', cid: me.rec.id }, () => say('ok', 'Stopped resting.'));
    }

    // -------------------------------------------------------- markup
    function msgHtml() {
      if (!ui.msg) return '<div class="clk-msg" role="status"></div>';
      return `<div class="clk-msg" role="status"><p class="msg${ui.msg.kind === 'ok' ? ' okm' : ''}" data-kind="${ui.msg.kind}" ${tid('clock-msg')}>${esc(ui.msg.t)}</p></div>`;
    }
    function bigHtml(c) {
      const K = C();
      const left = K.left(c);
      return `${c.now !== null ? `<div class="clk-fb" ${tid('clock-flash-banner')}>Flashback · ${esc(K.stamp(c.t))} · now is ${esc(K.stamp(c.now))}</div>` : ''}
<div class="clk-big"><span class="n" ${tid('clock-tile-left')}>${left ? esc(K.span(left)) : 'Collapsed'}</span><span class="sm mut">${left ? 'to collapse · ' : ''}${esc(K.stamp(c.t))} · Day ${esc(K.dayOf(c))} of ${esc(c.days)}</span></div>
${bar(c, 'clk-bar big')}`;
    }
    function restRows(c, s) {
      const K = C();
      const rows = c.rests
        .map((r) => {
          const cr = (s.crawlers || []).find((x) => x.rec.id === r.cid);
          if (!cr) return '';
          const left = Math.max(0, r.end - c.t);
          return `<li ${tid('clock-resting-row')}><b>${esc(sname(cr.rec))}</b> · ${r.away ? 'away, resting' : esc(K.REST_NAMES[r.kind].toLowerCase())}<span>${esc(K.span(left))} left</span></li>`;
        })
        .join('');
      return rows ? `<div class="clk-lbl">Resting</div><ul class="clk-rest" ${tid('clock-resting')}>${rows}</ul>` : '';
    }
    function logHtml(c) {
      if (!c.log.length) return '';
      return `<ul class="clk-log" aria-label="Last clock moves" ${tid('clock-log')}>${c.log.map((l) => `<li ${tid('clock-log-row')}><span class="mut">${esc(C().stamp(l.t))}</span><span>${esc(l.text)}</span></li>`).join('')}</ul>`;
    }
    function confirmHtml(c) {
      const K = C();
      const b = ui.back;
      const over = K.crossed(c, b.to);
      return `<div class="clk-cf" role="alertdialog" aria-labelledby="clk-cf-h" ${tid('clock-confirm')}><p id="clk-cf-h"><b>Going back to ${esc(K.stamp(b.to))} passes over:</b></p><ul>${over.map((m) => `<li ${tid('clock-crossed')}>${esc(m.text)} <span class="mut">(${esc(K.stamp(m.t))})</span></li>`).join('')}</ul>
<button type="button" class="btn gold" data-clk="undo" ${tid('clock-undo')}>Fix a mistake: undo those too</button><button type="button" class="btn" data-clk="keep" ${tid('clock-keep')}>Keep them, move the clock only</button><button type="button" class="btn" data-clk="asflash" ${tid('clock-asflash')}>It's a flashback</button><button type="button" class="btn" data-clk="cancel" ${tid('clock-cancel')}>Cancel</button></div>`;
    }
    function setHtml(c) {
      const K = C();
      const dayOpts = [];
      for (let d = 1; d <= c.days; d++)
        dayOpts.push(`<option value="${d}"${d === ui.setDay ? ' selected' : ''}>${d}</option>`);
      const lastOpts = [];
      for (let d = 1; d <= K.MAX_DAYS; d++)
        lastOpts.push(`<option value="${d}"${d === ui.setDays ? ' selected' : ''}>${d}</option>`);
      return `<div class="clk-set" ${tid('clock-set')}><p><b>Set the clock to</b></p><div class="clk-row"><label>Day <select data-clk-in="day" ${tid('clock-set-day')}>${dayOpts.join('')}</select></label><label>Time <input type="text" inputmode="numeric" maxlength="5" data-clk-in="time" value="${esc(ui.setTime)}" aria-describedby="clk-set-hint" ${tid('clock-set-time')}></label></div>
<p class="sm mut" id="clk-set-hint">A dungeon day runs 00:00 to 29:59.</p>
<div class="clk-row"><label>This floor lasts <select data-clk-in="days" ${tid('clock-set-days')}>${lastOpts.join('')}</select> days</label></div>
<div class="clk-row"><button type="button" class="btn gold" data-clk="set-apply" ${tid('clock-set-apply')}>Set the clock</button><button type="button" class="btn" data-clk="set-cancel" ${tid('clock-set-cancel')}>Cancel</button></div></div>`;
    }
    function dmBody(c, s) {
      const flash = c.now !== null;
      const dis = ui.busy ? ' disabled' : '';
      if (ui.mode === 'confirm' && ui.back) return bigHtml(c) + confirmHtml(c) + msgHtml();
      return `${bigHtml(c)}
<div class="clk-g4"><button type="button" class="btn" data-clk="b60" ${tid('clock-back60')}${dis}>−1 h<span class="vh">, back 1 hour</span></button><button type="button" class="btn" data-clk="b10" ${tid('clock-back10')}${dis}>−10 m<span class="vh">, back 10 minutes</span></button><button type="button" class="btn" data-clk="f10" ${tid('clock-fwd10')}${dis}>+10 m<span class="vh">, forward 10 minutes</span></button><button type="button" class="btn" data-clk="f60" ${tid('clock-fwd60')}${dis}>+1 h<span class="vh">, forward 1 hour</span></button></div>
<div class="clk-lbl" id="clk-skip-l">Skip ahead a rest</div>
<div class="clk-g3" role="group" aria-labelledby="clk-skip-l">${REST_KINDS.map((k) => `<button type="button" class="btn" data-clk="skip" data-k="${k}" ${tid('clock-skip-' + k)}${dis}>${SHORT[k]} · ${esc(C().span(C().REST[k]))}</button>`).join('')}</div>
<div class="clk-g2"><button type="button" class="btn" data-clk="set-open" ${tid('clock-set-open')}${dis}>Set time…</button>${flash ? `<button type="button" class="btn pur" data-clk="flash-end" ${tid('clock-flash-end')}${dis}>Back to now</button>` : `<button type="button" class="btn" data-clk="flash-start" ${tid('clock-flash-start')}${dis}>Flashback</button>`}</div>
${ui.mode === 'set' ? setHtml(c) : ''}${msgHtml()}${restRows(c, s)}${logHtml(c)}`;
    }
    function restButton(me, s, kind) {
      const K = C();
      const len = K.restLength(s.crawlers, me.rec.id, kind);
      const changed = len.secs !== len.normal;
      const time = len.secs === 0 ? 'instant' : K.span(len.secs);
      return `<button type="button" class="btn clk-rb" data-clk="rest" data-k="${kind}" ${tid('prest-' + kind)}${ui.busy ? ' disabled' : ''}><span>${esc(K.REST_NAMES[kind])}${changed ? `<small class="gd">${esc(len.item)}</small>` : ''}</span><span class="num">${changed ? `<s>${esc(K.span(len.normal))}</s> ` : ''}${esc(time)}</span></button>`;
    }
    function playerBody(c, s) {
      const K = C();
      const me = mine();
      const next = K.nextCheck(c);
      const r = me ? K.restOf(c, me.rec.id) : null;
      const dis = ui.busy ? ' disabled' : '';
      let rest = '';
      if (me && r) {
        rest = `<p class="clk-now" ${tid('clock-my-rest')}><b>${r.away ? 'Away: resting until you are back' : esc(K.REST_NAMES[r.kind])}</b> · ${esc(K.span(Math.max(0, r.end - c.t)))} left${r.away ? '' : ` (ends ${esc(K.stamp(r.end))})`}</p>
<button type="button" class="btn${r.away ? ' gold' : ''}" data-clk="stop" ${tid(r.away ? 'prest-back' : 'prest-stop')}${dis}>${r.away ? "I'm back" : 'Stop resting'}</button>`;
      } else if (me) {
        rest = `<div class="clk-g1">${REST_KINDS.map((k) => restButton(me, s, k)).join('')}</div>
<button type="button" class="btn blu" data-clk="away" ${tid('prest-away')}${dis}>I'm leaving: rest until I'm back</button>
<p class="sm mut">A rest ends when the DM's clock passes its end. An instant rest heals at once.</p>`;
      }
      return `${bigHtml(c)}
<div class="clk-g2 info"><div ${tid('clock-next-level')}>Next level<br><b>${next === null ? '—' : next === 0 ? 'now' : 'in ' + esc(K.span(next))}</b></div><div>Your rest<br><b>${r ? (r.away ? 'away' : esc(K.span(Math.max(0, r.end - c.t))) + ' left') : 'not resting'}</b></div></div>
${me ? `<div class="clk-lbl">Rest</div>${rest}` : ''}${msgHtml()}${logHtml(c)}
<p class="sm mut">Only the DM moves the clock.</p>`;
    }
    function summary(c) {
      const K = C();
      const left = K.left(c);
      if (gm) return `${left ? esc(K.span(left)) : 'Collapsed'} · Day ${esc(K.dayOf(c))} of ${esc(c.days)}`;
      const next = K.nextCheck(c);
      return `${left ? esc(K.span(left)) : 'Collapsed'}${next !== null ? ` · next level ${next === 0 ? 'now' : 'in ' + esc(K.span(next))}` : ''}`;
    }
    function html() {
      const s = state();
      const c = s.clock;
      if (!c) return '';
      // On the board the panel's own section names it; on the Sheet tab the tile is its own named section
      const tag = opts.bare ? 'div' : 'section';
      return `<${tag} class="clk-tile${c.now !== null ? ' flash' : ''}"${opts.bare ? '' : ' aria-label="Floor clock"'} ${tid('clock-tile')}>
<button type="button" class="clk-tg" data-clk="toggle" aria-expanded="${ui.open}" aria-controls="clk-body-${gm ? 'gm' : 'pl'}" ${tid('clock-toggle')}><span class="t${opts.bare ? ' vh' : ''}">Floor clock</span><span class="s">${summary(c)}</span><span class="c" aria-hidden="true">${ui.open ? 'Minimise ▴' : 'Open ▾'}</span></button>
<div class="clk-body" id="clk-body-${gm ? 'gm' : 'pl'}"${ui.open ? '' : ' hidden'}>${ui.open ? (gm ? dmBody(c, s) : playerBody(c, s)) : ''}</div></${tag}>`;
    }

    // -------------------------------------------------------- events
    const MOVES = { b60: -3600, b10: -600, f10: 600, f60: 3600 };
    function click(el) {
      const a = el && el.dataset ? el.dataset.clk : null;
      if (!a || el.disabled) return false;
      if (a === 'toggle') {
        ui.open = !ui.open;
        if (!ui.open) ui.mode = null;
        opts.redraw();
        return true;
      }
      if (gm) {
        if (MOVES[a]) move(MOVES[a]);
        else if (a === 'skip') move(C().REST[el.dataset.k], el.dataset.k);
        else if (a === 'set-open') openSet();
        else if (a === 'set-cancel') {
          ui.mode = null;
          opts.redraw();
        } else if (a === 'set-apply') {
          setTo();
          opts.redraw();
        } else if (a === 'flash-start') send({ type: 'clockFlash', on: true });
        else if (a === 'flash-end') send({ type: 'clockFlash', on: false });
        else if (a === 'undo' || a === 'keep') answer(a);
        else if (a === 'asflash') answer('flash');
        else if (a === 'cancel') answer(null);
        else return false;
        return true;
      }
      if (a === 'rest') rest(el.dataset.k);
      else if (a === 'away') rest('long', true);
      else if (a === 'stop') stop();
      else return false;
      return true;
    }
    function input(el) {
      const k = el && el.dataset ? el.dataset.clkIn : null;
      if (!k) return false;
      if (k === 'day') ui.setDay = Number(el.value) || 1;
      else if (k === 'days') ui.setDays = Number(el.value) || 1;
      else ui.setTime = String(el.value);
      return true;
    }
    return { html, click, input, isOpen: () => ui.open };
  }

  return { headHtml, tile };
})();
