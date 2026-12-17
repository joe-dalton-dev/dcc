/* DCC Crawler Tools: the game clock (DCCClock), spec workstream GC.
   Plain script, no imports, like the other rules modules: defines the global DCCClock and also works under Node
   (require). Pure: no dice, no wall time, no I/O. Times are whole seconds of game time since the floor began.
   The clock is party state beside the fight: { v, floor, days, t, hw, now, log, marks, rests, fid, fround }.
   - t: where the clock is now. Only the DM moves it (clockMove, clockFlash, clockDays); each fight round moves it
     10 seconds (fightClock, called by DCCActions after every fight op).
   - days: the floor's collapse time in 30-hour days (doc 01 §7: Floor 1 lasts 5, Floor 2 lasts 6; the DM can change it).
   - hw: the last 2-hour mark already paid out, so a mark is never paid twice when the clock goes back and forward.
   - now: null, or during a flashback the time to come back to. A flashback changes nothing on the crawlers.
   - log: the last 3 clock moves, newest first ({ t, text }).
   - marks: what the clock did on its own ({ t, kind: 'level' | 'rest', text, cids, ... }), so going back can undo it.
     A rest's mark keeps the crawler's state before and after, so its heal is undone only if nothing else changed.
   - rests: each crawler's running rest ({ cid, kind, start, end, away }). A player starts their own rest; it ends
     when the DM's clock passes its end. An away rest (the player left the game) is a long rest that starts again
     each time it ends, until the player is back.
   apply() is the reducer half for the clock ops, called by DCCActions.applyOp with its working object and helpers
   (open, close, addEntry, entry, rest), so undo, ver, the log and the stamp work as for every other op. */
var DCCClock = (function () {
  'use strict';

  var HOUR = 3600;
  var DAY = 30 * HOUR; // a dungeon day (doc 01 §7)
  var ROUND = 10; // a combat round (doc 01 §7)
  var CHECK = 2 * HOUR; // levels and skill checks every 2 hours of play (doc 02 §8)
  var REST = { short: 2 * HOUR, long: 8 * HOUR, day: DAY }; // doc 04 rest table
  var REST_NAMES = { short: 'Short rest', long: 'Long rest', day: 'Full day' };
  // What an item's Rest effect may set each rest to (spec GC decisions): the normal time, shorter steps, or instant
  var REST_STEPS = {
    short: [2 * HOUR, HOUR, 30 * 60, 0],
    long: [8 * HOUR, 4 * HOUR, 2 * HOUR, 0],
    day: [DAY, 15 * HOUR, 0],
  };
  var REST_WHEN = ['carried', 'equipped'];
  var REST_WHO = ['owner', 'party'];
  // Floor collapse in days (doc 01 §7). Floor 3 and up is not built yet: 10 days, the typical time (doc 09)
  var FLOOR_DAYS = { 1: 5, 2: 6 };
  var OTHER_DAYS = 10;
  var MAX_DAYS = 30;
  var LOG = 3;
  var MARKS = 40;
  var MAX_EVENTS = 200; // clock events (levels, rests ending) handled in one op at most
  var OPS = ['clockMove', 'clockFlash', 'clockDays', 'restStart', 'restStop'];
  var PARTY_OPS = ['clockMove', 'clockFlash', 'clockDays'];
  var HOWS = ['undo', 'keep', 'flash'];
  var WHYS = ['time', 'short', 'long', 'day', 'set'];
  var MINUS = '−';

  function fail(code) {
    throw new Error(code);
  }
  function check(ok) {
    if (!ok) fail('invalid');
  }
  function isInt(v, lo, hi) {
    return Number.isInteger(v) && v >= lo && v <= hi;
  }
  function clone(o) {
    return JSON.parse(JSON.stringify(o));
  }
  function pad(n) {
    return String(n).padStart(2, '0');
  }

  // ---------------------------------------------------------------- reading and showing time
  function daysFor(floor) {
    return FLOOR_DAYS[floor] || OTHER_DAYS;
  }
  /** A new floor's clock: t 0, the floor's collapse days. */
  function fresh(floor) {
    var f = isInt(floor, 1, 99) ? floor : 1;
    return {
      v: 1,
      floor: f,
      days: daysFor(f),
      t: 0,
      hw: 0,
      now: null,
      log: [],
      marks: [],
      rests: [],
      fid: '',
      fround: 0,
    };
  }
  /** A stored clock, checked field by field (tolerant: a bad field falls back), or a fresh one for the floor. */
  function read(c, floor) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return fresh(floor);
    var out = fresh(isInt(c.floor, 1, 99) ? c.floor : floor);
    if (isInt(c.days, 1, MAX_DAYS)) out.days = c.days;
    var end = out.days * DAY;
    if (isInt(c.t, 0, end)) out.t = c.t;
    if (isInt(c.hw, 0, end)) out.hw = c.hw;
    if (isInt(c.now, 0, end) && c.now >= out.t) out.now = c.now;
    if (Array.isArray(c.log))
      out.log = c.log
        .filter(function (l) {
          return l && isInt(l.t, 0, end) && typeof l.text === 'string';
        })
        .slice(0, LOG)
        .map(function (l) {
          return { t: l.t, text: l.text.slice(0, 120) };
        });
    if (Array.isArray(c.marks))
      out.marks = c.marks
        .filter(function (m) {
          return m && isInt(m.t, 0, end) && (m.kind === 'level' || m.kind === 'rest') && typeof m.text === 'string';
        })
        .slice(-MARKS);
    if (Array.isArray(c.rests))
      out.rests = c.rests.filter(function (r) {
        return (
          r &&
          typeof r.cid === 'string' &&
          Object.prototype.hasOwnProperty.call(REST, r.kind) &&
          isInt(r.start, 0, end) &&
          isInt(r.end, r.start, end + DAY)
        );
      });
    if (typeof c.fid === 'string' && c.fid.length <= 40) out.fid = c.fid;
    if (isInt(c.fround, 0, 999)) out.fround = c.fround;
    return out;
  }
  function total(c) {
    return c.days * DAY;
  }
  /** Seconds left before the floor collapses. */
  function left(c) {
    return Math.max(0, total(c) - c.t);
  }
  /** 'Day 2, 04:20' (and ':05' seconds when asked): days start at Day 1, hours run 00 to 29. */
  function stamp(t, secs) {
    var d = Math.floor(t / DAY) + 1,
      r = t % DAY;
    return (
      'Day ' +
      d +
      ', ' +
      pad(Math.floor(r / HOUR)) +
      ':' +
      pad(Math.floor((r % HOUR) / 60)) +
      (secs ? ':' + pad(r % 60) : '')
    );
  }
  /** A length of time in words: '117 h 40 m', '2 h', '40 m', '30 s', 'no time'. */
  function span(s) {
    s = Math.max(0, Math.round(s));
    var h = Math.floor(s / HOUR),
      m = Math.floor((s % HOUR) / 60),
      sec = s % 60;
    var parts = [];
    if (h) parts.push(h + ' h');
    if (m) parts.push((h ? pad(m) : m) + ' m');
    if (sec && !h) parts.push(sec + ' s');
    return parts.length ? parts.join(' ') : 'no time';
  }
  /** The day the clock is on, from 1, and the floor's days. */
  function dayOf(c) {
    return Math.min(c.days, Math.floor(c.t / DAY) + 1);
  }
  /** Seconds until the next 2-hour mark pays out (a level each, skill checks), or null in a flashback. */
  function nextCheck(c) {
    if (c.now !== null) return null;
    var at = (Math.floor(c.hw / CHECK) + 1) * CHECK;
    return at > total(c) ? null : Math.max(0, at - c.t);
  }
  /** A crawler's running rest, or null. */
  function restOf(c, cid) {
    return (
      (c &&
        c.rests.filter(function (r) {
          return r.cid === cid;
        })[0]) ||
      null
    );
  }
  /** The marks a move back to `to` would pass over, newest first. */
  function crossed(c, to) {
    return c.marks
      .filter(function (m) {
        return m.t > to && m.t <= c.t;
      })
      .reverse();
  }

  // ---------------------------------------------------------------- items that change rest times (spec GC decisions)
  /** An item's Rest effect, normalised, or null: { short?, long?, day?, when, who } with each time one of REST_STEPS. */
  function restEffect(item) {
    var r = item && item.rest;
    if (!r || typeof r !== 'object') return null;
    var out = {
      when: REST_WHEN.indexOf(r.when) >= 0 ? r.when : 'carried',
      who: REST_WHO.indexOf(r.who) >= 0 ? r.who : 'owner',
    };
    var any = false;
    Object.keys(REST_STEPS).forEach(function (k) {
      if (REST_STEPS[k].indexOf(r[k]) >= 0 && r[k] !== REST[k]) {
        out[k] = r[k];
        any = true;
      }
    });
    return any ? out : null;
  }
  function working(e, fx) {
    // Equipped: in a body slot (not in the pack, not on the Hotlist)
    return fx.when === 'carried' || (e.at !== 'pack' && e.at !== 'hot');
  }
  /**
   * How long this crawler's rest of `kind` takes: { secs, normal, item } where item names the item that made it
   * shorter (null when none). Its own items count, and other crawlers' items whose effect is for the whole party.
   * The shortest time wins. The heal is always the normal rest's heal.
   */
  function restLength(crawlers, cid, kind) {
    var best = { secs: REST[kind], normal: REST[kind], item: null };
    (crawlers || []).forEach(function (c) {
      var rec = c.rec || c,
        mine = rec.id === cid,
        items = rec.kit && Array.isArray(rec.kit.items) ? rec.kit.items : [];
      items.forEach(function (e) {
        var fx = e && restEffect(e.item);
        if (!fx || fx[kind] === undefined || !working(e, fx) || (!mine && fx.who !== 'party')) return;
        if (fx[kind] < best.secs) {
          best.secs = fx[kind];
          best.item = e.item.name;
        }
      });
    });
    return best;
  }

  // ---------------------------------------------------------------- applying the ops
  function note(c, text, t) {
    c.log = [{ t: t === undefined ? c.t : t, text: text }].concat(c.log).slice(0, LOG);
  }
  function mark(c, m) {
    c.marks = c.marks.concat([m]).slice(-MARKS);
  }
  function crawlerAt(x, cid) {
    return x.s.crawlers.filter(function (c) {
      return c.rec.id === cid;
    })[0];
  }
  function moveText(d) {
    return (d < 0 ? MINUS : '+') + span(Math.abs(d));
  }

  // A 2-hour mark at T (doc 02 §8): every crawler under level 99 and not dead gains a level, and is reminded of the
  // skill checks for skills ranked 4 or lower. The levels are the server's (no player undo), like levelUp's.
  function payCheck(x, c, T, h) {
    var cids = [];
    x.s.crawlers.slice().forEach(function (cr) {
      var st = cr.rec.state;
      if (st.level >= 99 || st.dead) return;
      var y = h.open(x, cr.rec.id),
        from = y.r.state.level;
      y.r.state.level = from + 1;
      y.r.state.unspent = Math.min(98, (y.r.state.unspent || 0) + 1);
      y.label = 'Level ' + from + ' → ' + (from + 1) + ' (hours played)';
      y.dice = true;
      h.addEntry(
        y,
        h.entry(y.r.identity.name, y.label, 'level', {
          reason: 'hours',
          terms: '2 hours played at ' + stamp(T) + ': roll skill checks for skills ranked 4 or lower',
        }),
      );
      h.close(y);
      cids.push(cr.rec.id);
    });
    c.hw = T;
    if (cids.length) mark(c, { t: T, kind: 'level', cids: cids, text: '+1 level each (2 hours played)' });
    return cids.length ? 1 : 0;
  }
  // A rest ends at T: the crawler gets the rest (DCCActions' own rest, so injuries and The Taint work as before).
  // An away rest starts again.
  function endRest(x, c, r, T, h) {
    c.rests = c.rests.filter(function (o) {
      return o !== r;
    });
    var cr = crawlerAt(x, r.cid);
    if (!cr) return 0;
    var y = h.open(x, r.cid),
      prev = clone(y.r.state);
    h.rest(y, r.kind);
    var what = REST_NAMES[r.kind] + ' finished';
    y.label = what + ' (clock)';
    h.addEntry(y, h.entry(y.r.identity.name, what, 'clock', { reason: 'rest', terms: 'At ' + stamp(T) }));
    h.close(y);
    mark(c, {
      t: T,
      kind: 'rest',
      cid: r.cid,
      rest: r.kind,
      start: r.start,
      away: !!r.away,
      prev: prev,
      after: clone(y.r.state),
      text: y.r.identity.name + ': ' + what.toLowerCase(),
    });
    if (r.away) {
      var len = restLength(x.s.crawlers, r.cid, 'long').secs || REST.long;
      c.rests = c.rests.concat([{ cid: r.cid, kind: 'long', start: T, end: T + len, away: true }]);
    }
    return 1;
  }
  // The clock runs forward to `to`: rests ending and 2-hour marks, in time order. In a flashback nothing happens.
  function forward(x, c, to, h) {
    var n = 0;
    if (c.now !== null) {
      c.t = to;
      return 0;
    }
    for (var guard = 0; guard < MAX_EVENTS; guard++) {
      var next = (Math.floor(c.hw / CHECK) + 1) * CHECK;
      var due = c.rests
        .filter(function (r) {
          return r.end <= to;
        })
        .sort(function (a, b) {
          return a.end - b.end;
        })[0];
      if (due && due.end <= next) {
        c.t = Math.max(c.t, due.end);
        n += endRest(x, c, due, due.end, h);
      } else if (next <= to) {
        c.t = next;
        n += payCheck(x, c, next, h);
      } else break;
    }
    c.t = to;
    return n;
  }
  // Undo what a mark did, as far as it can (the DM chose "Fix a mistake"): a level each comes off again (and an
  // unspent level with it); a rest's heal is taken back only when the crawler has not changed since, and the rest runs
  // again from where it was.
  function undoMark(x, c, m, h) {
    var said = 0;
    if (m.kind === 'level') {
      m.cids.forEach(function (cid) {
        if (!crawlerAt(x, cid)) return;
        var y = h.open(x, cid),
          st = y.r.state;
        if (st.level <= 1) return;
        st.level--;
        st.unspent = Math.max(0, (st.unspent || 0) - 1);
        y.label = 'Level ' + (st.level + 1) + ' → ' + st.level + ' (clock moved back)';
        y.dice = true;
        h.addEntry(y, h.entry(y.r.identity.name, y.label, 'level', { reason: 'hours', terms: 'Clock moved back' }));
        h.close(y);
        said++;
      });
      return said;
    }
    var cr = crawlerAt(x, m.cid);
    if (!cr) return 0;
    // An away rest's next round, started when this one ended, goes; this one runs again
    c.rests = c.rests.filter(function (r) {
      return !(r.cid === m.cid && r.start === m.t);
    });
    // Changed since (anything but what newer marks did, already undone): the heal stays and the rest is not run again
    if (JSON.stringify(cr.rec.state) !== JSON.stringify(m.after)) return 0;
    var y = h.open(x, m.cid);
    y.r.state = clone(m.prev);
    y.label = REST_NAMES[m.rest] + ' undone (clock moved back)';
    h.addEntry(y, h.entry(y.r.identity.name, y.label, 'clock', { reason: 'rest', terms: 'Clock moved back' }));
    h.close(y);
    if (!restOf(c, m.cid))
      c.rests = c.rests.concat([{ cid: m.cid, kind: m.rest, start: m.start, end: m.t, away: m.away }]);
    return 1;
  }

  function gmOnly(x) {
    if (x.actor.role !== 'gm') fail('forbidden');
  }
  function clockOf(x) {
    if (!x.s.clock) fail('invalid'); // this-device mode has no clock
    return clone(x.s.clock);
  }

  // clockMove { by | to, why?, how? } (GM): forward runs the clock (rests end, 2-hour marks pay out); back asks `how`
  // when it would pass over something the clock did: undo it (a mistake), keep it (move the clock only), or treat
  // it as a flashback.
  function clockMove(x, op, h) {
    gmOnly(x);
    var c = clockOf(x);
    check((op.by === undefined) !== (op.to === undefined));
    check(op.by === undefined || isInt(op.by, -DAY, DAY));
    check(op.to === undefined || isInt(op.to, 0, MAX_DAYS * DAY));
    var why = op.why === undefined ? (op.to === undefined ? 'time' : 'set') : op.why;
    check(WHYS.indexOf(why) >= 0);
    check(op.how === undefined || HOWS.indexOf(op.how) >= 0);
    var hi = c.now !== null ? c.now : total(c);
    var to = Math.max(0, Math.min(hi, op.to === undefined ? c.t + op.by : op.to));
    var from = c.t,
      d = to - from,
      n = 0,
      text =
        why === 'set' ? 'Set to ' + stamp(to) : REST[why] ? 'Skipped a ' + REST_NAMES[why].toLowerCase() : moveText(d);
    if (why !== 'set' && REST[why]) text += ' (' + moveText(d) + ')';
    if (d === 0) {
      x.result = { t: c.t, events: 0 };
      return;
    }
    if (d > 0) n = forward(x, c, to, h);
    else if (c.now !== null) c.t = to;
    else {
      var over = crossed(c, to);
      if (over.length && op.how === undefined) fail('crossing');
      var how = op.how || 'keep';
      if (how === 'flash') {
        c.now = from;
        text = 'Flashback to ' + stamp(to);
      } else if (how === 'undo') {
        over.forEach(function (m) {
          n += undoMark(x, c, m, h);
        });
        c.marks = c.marks.filter(function (m) {
          return over.indexOf(m) < 0;
        });
        c.hw = Math.min(c.hw, to);
        if (over.length) text += ', ' + over.length + (over.length === 1 ? ' change' : ' changes') + ' undone';
      } else if (over.length) text += ', changes kept';
      c.t = to;
    }
    if (c.now !== null && how !== 'flash') text += ' in flashback';
    note(c, text);
    x.s.clock = c;
    x.result = { t: c.t, events: n };
  }
  // clockFlash { on } (GM): a flashback starts now (moves then change nothing on the crawlers), or ends: back to now
  function clockFlash(x, op) {
    gmOnly(x);
    var c = clockOf(x);
    check(typeof op.on === 'boolean');
    if (op.on) {
      check(c.now === null);
      c.now = c.t;
      note(c, 'Flashback starts');
    } else {
      check(c.now !== null);
      c.t = c.now;
      c.now = null;
      note(c, 'Back to now');
    }
    x.s.clock = c;
    x.result = { t: c.t };
  }
  // clockDays { days } (GM): how long this floor lasts (doc 01 §7: the DM can change it), never before now
  function clockDays(x, op) {
    gmOnly(x);
    var c = clockOf(x);
    check(isInt(op.days, 1, MAX_DAYS) && op.days * DAY >= Math.max(c.t, c.now || 0));
    c.days = op.days;
    note(c, 'Floor ' + c.floor + ' lasts ' + op.days + (op.days === 1 ? ' day' : ' days'));
    x.s.clock = c;
    x.result = { days: c.days };
  }
  // restStart { cid, base, kind, away? } (the crawler's owner or the DM): the crawler starts resting. It ends when
  // the DM's clock passes its end; an item can make it shorter, and an instant rest heals now. away: the player is
  // leaving the game, so the crawler rests (long rests, one after another) until they are back.
  function restStart(x, op, h) {
    var c = clockOf(x);
    check(
      Object.prototype.hasOwnProperty.call(REST, op.kind) && Object.prototype.hasOwnProperty.call(REST_NAMES, op.kind),
    );
    check(op.away === undefined || (op.away === true && op.kind === 'long'));
    if (restOf(c, x.cid)) fail('resting');
    if (x.r.state.dead) fail('dead');
    var len = restLength(x.s.crawlers, x.cid, op.kind);
    var name = REST_NAMES[op.kind];
    if (len.secs === 0 && !op.away) {
      h.rest(x, op.kind);
      x.label = name + ' (instant' + (len.item ? ', ' + len.item : '') + ')';
      h.addEntry(x, h.entry(x.r.identity.name, x.label, 'clock', { reason: 'rest', terms: 'At ' + stamp(c.t) }));
      x.result = { instant: true, secs: 0 };
      return;
    }
    var secs = len.secs || REST.long;
    c.rests = c.rests.concat([{ cid: x.cid, kind: op.kind, start: c.t, end: c.t + secs, away: !!op.away }]);
    var what = op.away ? 'Away: resting until back' : name + ' started';
    h.addEntry(
      x,
      h.entry(x.r.identity.name, what, 'clock', {
        reason: 'rest',
        terms: span(secs) + (len.item ? ' (' + len.item + ')' : '') + ', ends ' + stamp(c.t + secs),
      }),
    );
    x.s.clock = c;
    x.result = { instant: false, secs: secs, end: c.t + secs };
  }
  // restStop { cid, base } (owner or DM; op has nothing more): stop resting (nothing heals), or back from being away
  function restStop(x, op, h) {
    var c = clockOf(x),
      r = restOf(c, x.cid);
    if (!r) fail('not_resting');
    c.rests = c.rests.filter(function (o) {
      return o !== r;
    });
    var what = r.away ? 'Back in the game' : REST_NAMES[r.kind] + ' stopped';
    h.addEntry(x, h.entry(x.r.identity.name, what, 'clock', { reason: 'rest', terms: 'At ' + stamp(c.t) }));
    x.s.clock = c;
    x.result = {};
  }

  var APPLY = {
    clockMove: clockMove,
    clockFlash: clockFlash,
    clockDays: clockDays,
    restStart: restStart,
    restStop: restStop,
  };
  /** The clock ops: x is DCCActions' working object (crawler ops: opened on op.cid), h its helpers. */
  function apply(x, op, h) {
    APPLY[op.type](x, op, h);
  }

  /**
   * After a fight op (spec GC decisions): each new round moves the clock 10 seconds, and runs it as a move forward
   * would. A round taken back (fightUndo) moves it back without asking. The end of a fight goes in the clock's log.
   */
  function fightClock(x, before, after, h) {
    if (!x.s.clock) return;
    var c = clone(x.s.clock);
    var changed = false;
    if (after) {
      var d = after.id === c.fid ? after.round - c.fround : after.round;
      if (after.id !== c.fid || after.round !== c.fround) changed = true;
      c.fid = after.id;
      c.fround = after.round;
      var hi = c.now !== null ? c.now : total(c);
      if (d > 0) forward(x, c, Math.min(hi, c.t + d * ROUND), h);
      else if (d < 0) c.t = Math.max(0, c.t + d * ROUND);
    } else if (before) {
      note(
        c,
        'Fight, ' +
          before.round +
          (before.round === 1 ? ' round' : ' rounds') +
          ' (' +
          span(before.round * ROUND) +
          ')',
      );
      changed = true;
    }
    if (changed) x.s.clock = c;
  }

  /** The party moved to another floor (floorSet): a fresh clock for it; away rests go on, other rests stop. */
  function newFloor(old, floor) {
    var c = fresh(floor);
    c.rests = (old ? old.rests : [])
      .filter(function (r) {
        return r.away;
      })
      .map(function (r) {
        return { cid: r.cid, kind: 'long', start: 0, end: r.end - r.start, away: true };
      });
    note(c, 'Floor ' + floor + ' starts', 0);
    return c;
  }

  /** The clock for a role: the same for everyone, without the saved crawler states kept for undo. */
  function viewOf(c) {
    if (!c) return null;
    var out = clone(c);
    out.marks = out.marks.map(function (m) {
      var o = { t: m.t, kind: m.kind, text: m.text };
      if (m.cid) o.cid = m.cid;
      if (m.cids) o.cids = m.cids;
      return o;
    });
    return out;
  }

  /** Is this op a clock op (party or crawler)? */
  function isOp(t) {
    return OPS.indexOf(t) >= 0;
  }

  return {
    HOUR: HOUR,
    DAY: DAY,
    ROUND: ROUND,
    CHECK: CHECK,
    REST: REST,
    REST_NAMES: REST_NAMES,
    REST_STEPS: REST_STEPS,
    REST_WHEN: REST_WHEN,
    REST_WHO: REST_WHO,
    FLOOR_DAYS: FLOOR_DAYS,
    MAX_DAYS: MAX_DAYS,
    OPS: OPS,
    PARTY_OPS: PARTY_OPS,
    daysFor: daysFor,
    fresh: fresh,
    read: read,
    total: total,
    left: left,
    stamp: stamp,
    span: span,
    dayOf: dayOf,
    nextCheck: nextCheck,
    restOf: restOf,
    crossed: crossed,
    restEffect: restEffect,
    restLength: restLength,
    apply: apply,
    fightClock: fightClock,
    newFloor: newFloor,
    viewOf: viewOf,
    isOp: isOp,
  };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCClock;
