'use strict';
/* global DCCCombat, DCCEffects, DCCKit, DCCLibrary, DCCPlay, DCCPanels, document, module, window */
/* The GM's combat board (spec M3, mockup "DM board in combat"): DCCCombatBoard.mount(container, ctx) -> unmount().
   ctx = { role, getState(), subscribe(cb) -> unsubscribe, send(op) -> Promise<result>, dom: DCCDom,
           library: store | null, openEvade?(cid, { hit, amount, type, letter, name }) }
   getState() gives { fight, crawlers: [{ rec, ver }], logs: { cid: [entry, oldest first] }, you }.
   - No fight: "Start a fight" from the library's saved encounters or one monster (DCCLibraryStores shape).
   - In a fight: round and the five steps, the mob table, the selected mob's card, the hit panel (mobDamage), the
     declare panel (mobDeclare, mobRoll) and each declaration's Evade / damage for its target crawler.
   - M4: mob debuffs (mobEffectAdd / mobEffectRemove, DCCEffects), the Difficulty they take off a mob's attacks, and
     the Boss level-up panel (fight.bossPending: levelUp with reason 'boss', then bossDone). A pending encounter from
     the Library arrives as ctx.preselect = { encounterId } and is selected in the start form (nothing starts).
   - R2: the fight at a glance. A sticky scoreboard (fight-head: round, step segments, Next, Undo, End, fight-summary),
     then three regions in this order: mob tiles (fight-mobs; standing first, down last), the selected mob's detail
     (fight-detail: card, hit, declare, debuffs) and the crawlers, read-only (fight-crawlers). board.css lays them out
     from the board's own width (container queries on .cb), never the viewport's.
   - ZF2: fight-say tells the DM what the step needs; the detail region leads with the card the step uses (hit first in
     the crawlers' step, else declare) and folds the mob's own card away (mob-more). Under 600 px of window width Undo
     and Next sit in fight-foot, a bar at the bottom of the window; from 600 px they are in fight-head. One place at a
     time, chosen when drawing, so there is never a second copy of either button.
   Markup only through ctx.dom.html with every typed value escaped (esc); nothing here sets a style attribute.
   Every op goes through ctx.send; a refusal shows in combat-error (role alert), never silently. */
var DCCCombatBoard = (function () {
  var MINUS = '−';
  var LIBRARY_URL = '/library/';
  var MODES = [
    ['auto', 'Auto (from the mob’s lists)'],
    ['normal', 'Normal'],
    ['resist', 'Resist (½)'],
    ['vuln', 'Vulnerable (×2)'],
    ['immune', 'Immune (0)'],
  ];
  var KIND_NAMES = { mob: 'Mob', elite: 'Elite', boss: 'Boss', rival: 'Rival crawler', npc: 'NPC' };
  var ERRORS = {
    invalid: 'The board refused that: it does not fit the fight as it is now.',
    not_found: 'That mob or damage entry is no longer there.',
    forbidden: 'Only the DM can run the fight.',
    offline: 'Not connected: wait for Live, then try again.',
    closed: 'Not connected: wait for Live, then try again.',
    stale: 'That crawler changed on another device first. Nothing was overwritten: check it and try again.',
    conflict: 'That crawler was changed in another tab. Reload to see the latest.',
    rate: 'Too many changes at once. Wait a moment, then try again.',
    dying: 'A Dying crawler can’t do that.',
    cap: 'That is over the limit.',
    storage: 'The library on this device can’t be read.',
    network: 'The library can’t be reached right now.',
    server: 'The library server had a problem.',
  };
  var HAS = Object.prototype.hasOwnProperty;

  // ---------------------------------------------------------------- small helpers (also used by the strip)
  function esc(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function tid(id) {
    return 'data-testid="' + id + '"';
  }
  function sg(n) {
    return n < 0 ? MINUS + -n : '+' + n;
  }
  function plural(n, one, many) {
    return n + ' ' + (n === 1 ? one : many || one + 's');
  }
  function own(o, k) {
    return o && typeof o === 'object' && HAS.call(o, k) ? o[k] : undefined;
  }
  function toInt(v, d) {
    var n = typeof v === 'number' ? v : parseInt(String(v).trim(), 10);
    return Number.isFinite(n) ? Math.trunc(n) : d;
  }
  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }
  function nameOf(rec) {
    var n = rec && rec.identity ? String(rec.identity.name || '') : '';
    return n.replace(/ \(sample\)$/, '') || 'Crawler';
  }
  /** The crawlers of the state: [{ id, name, ver, floor }] in party order. */
  function crawlersOf(st) {
    var all = st && Array.isArray(st.crawlers) ? st.crawlers : [];
    var recList = all.map(function (c) {
      return c.rec;
    });
    return all.map(function (c) {
      return {
        id: c.rec.id,
        name: nameOf(c.rec),
        ver: c.ver,
        // spec ZC3-AC2: who has a player, and who is a sample (ZC4-AC1: the server's flag, via DCCPanels.isSample)
        owned: !!c.claimed || (typeof c.player === 'string' && c.player !== ''),
        sample:
          typeof DCCPanels !== 'undefined' && DCCPanels.isSample
            ? DCCPanels.isSample(c.rec, recList)
            : c.rec.sample === true,
        floor: c.rec.state && Number.isInteger(c.rec.state.floor) ? c.rec.state.floor : 1,
      };
    });
  }
  function namesOf(ids, crawlers) {
    return (ids || []).map(function (id) {
      var c = crawlers.filter(function (x) {
        return x.id === id;
      })[0];
      return c ? c.name : 'a crawler who left';
    });
  }
  /** One declared action as a line: "Breath · Evade vs 14 · Acid · cone". */
  function declText(d) {
    var parts = [d.name || 'Other'];
    if (d.hit !== null && d.hit !== undefined) parts.push('Evade vs ' + d.hit);
    if (d.type) parts.push(d.type);
    if (d.shape && d.shape !== 'single') parts.push(d.shape);
    return parts.join(' · ');
  }
  function stepName(n) {
    var s = DCCCombat.STEPS[n - 1];
    return s ? s.name : '';
  }
  function errText(e) {
    var code = e && e.message ? e.message : '';
    return own(ERRORS, code) || 'That can’t be done right now.';
  }

  /** One debuff on a mob as text: "Poisoned ×2", "Woozy · 2 rounds" (spec M4-AC3). */
  function debuffLabel(e) {
    var c = DCCEffects.find(e.id);
    return (
      (c ? c.name : String(e.text)) +
      (e.stacks > 1 ? ' ×' + e.stacks : '') +
      (e.rounds ? ' · ' + plural(e.rounds, 'round') : '')
    );
  }
  /** The catalogue debuffs a mob can be given: every entry that is not a stage 1 reminder. */
  function mobCatalogue() {
    return DCCEffects.CATALOGUE.filter(function (c) {
      return !c.reminder;
    });
  }

  // ---------------------------------------------------------------- the board
  function mount(container, ctx) {
    var dom = ctx.dom;
    var lib = { state: ctx.library ? 'loading' : 'none', monsters: [], encounters: [], err: '' };
    var ui = {
      sel: null,
      start: { enc: '', mon: null, count: '1', floor: null, surprise: 'none' },
      reinforce: false,
      rmon: null,
      rcount: '1',
      hit: { src: '', amount: '', type: '', mode: 'auto' },
      decl: { letter: null, attack: null, targets: [] },
      dtarget: {},
      fx: { id: mobCatalogue()[0].id, text: '', rounds: '' },
      boss: { letter: null, tier: '1', cids: null },
      error: '',
      note: '',
      busy: false,
      endAsk: false, // spec ZA4-AC4: End combat asks first, inline
      more: false, // spec ZF2-AC3: the "Stats, debuffs and loot" fold is open (kept across redraws and mobs)
      spoils: null, // spec ZA7-AC1: { rows: [{ letter, name, loot, who, given, msg }] } after End combat; page only
    };
    var live = true;
    // An encounter handed over from the Library's "Start fight" (spec M4-AC5): selected once the library is loaded
    var pre = ctx.preselect && typeof ctx.preselect.encounterId === 'string' ? ctx.preselect.encounterId : null;
    var root = document.createElement('div');
    root.className = 'cb';
    container.appendChild(root);
    // Spec ZF2-AC6, AC7: a phone, by the window's width (the bar belongs to the window, not to the board's cell)
    var phone = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 599px)') : null;
    function isPhone() {
      return !!(phone && phone.matches);
    }

    function state() {
      var st = ctx.getState() || {};
      return {
        fight: st.fight || null,
        crawlers: Array.isArray(st.crawlers) ? st.crawlers : [],
        logs: st.logs || {},
        you: st.you || null,
      };
    }

    // ------------------------------------------------------------ library
    function listAll(kind) {
      var out = [];
      function page(cursor, n) {
        var opts = { limit: 100 };
        if (cursor) opts.cursor = cursor;
        return ctx.library[kind].list(opts).then(function (r) {
          if (!r || !r.ok) throw new Error((r && r.code) || 'server');
          out = out.concat(r.value.items || []);
          return r.value.cursor && n < 20 ? page(r.value.cursor, n + 1) : out;
        });
      }
      return page(null, 0);
    }
    function loadLibrary() {
      if (!ctx.library) return;
      lib.state = 'loading';
      Promise.all([listAll('monsters'), listAll('encounters')]).then(
        function (r) {
          lib.monsters = r[0];
          lib.encounters = r[1];
          lib.state = 'ready';
          if (pre && encounterById(pre)) {
            ui.start.enc = pre;
            ui.start.mon = '';
          }
          pre = null;
          render();
        },
        function (e) {
          lib.state = 'error';
          lib.err = errText(e);
          render();
        },
      );
    }
    function monsterById(id) {
      return (
        lib.monsters.filter(function (m) {
          return m.id === id;
        })[0] || null
      );
    }
    function encounterById(id) {
      return (
        lib.encounters.filter(function (m) {
          return m.id === id;
        })[0] || null
      );
    }

    // ------------------------------------------------------------ sending ops
    // opts.keep leaves the note up; opts.fail(e) takes a refusal instead of combat-error (the spoils card, ZA7-AC1)
    function run(op, after, opts) {
      opts = opts || {};
      ui.error = '';
      if (!opts.keep) ui.note = '';
      ui.busy = true;
      var p;
      try {
        p = Promise.resolve(ctx.send(op));
      } catch (e) {
        p = Promise.reject(e);
      }
      render();
      return p.then(
        function (result) {
          ui.busy = false;
          if (after) after(result || {});
          if (live) render();
        },
        function (e) {
          ui.busy = false;
          if (opts.fail) opts.fail(e);
          else ui.error = errText(e);
          if (live) render();
        },
      );
    }

    // ------------------------------------------------------------ no fight: start one
    function partyFloor(st) {
      var cs = crawlersOf(st);
      return cs.length ? clamp(cs[0].floor, 1, 99) : 1;
    }
    function monsterOptions(sel) {
      return lib.monsters
        .map(function (m) {
          var v = m.value;
          return (
            '<option value="' +
            esc(m.id) +
            '"' +
            (m.id === sel ? ' selected' : '') +
            '>' +
            esc(v.name) +
            ' · ' +
            esc(KIND_NAMES[v.kind] || v.kind) +
            ' · Level ' +
            v.level +
            '</option>'
          );
        })
        .join('');
    }
    function emptyHtml() {
      return (
        '<div class="cb-card cb-empty" ' +
        tid('combat-empty') +
        '><p><b>Create your first monster in the DM library</b></p><p class="cb-mut">The bestiary starts empty: the board fights only the monsters and encounters you make there.</p><a class="cb-btn cb-gold" href="' +
        esc(LIBRARY_URL) +
        '">Open the DM library</a></div>'
      );
    }
    function startHtml(st) {
      var h = '<div class="cb-card cb-start"><h3>Start a fight</h3>';
      if (lib.state === 'none') return h + '<p class="cb-mut">No library on this page.</p></div>';
      if (lib.state === 'loading') return h + '<p class="cb-mut" role="status">Loading the library…</p></div>';
      if (lib.state === 'error')
        return (
          h +
          '<p class="cb-err" role="alert">' +
          esc(lib.err) +
          '</p><button type="button" class="cb-btn" data-cb="lib-reload">Try again</button></div>'
        );
      if (!lib.monsters.length && !lib.encounters.length) return h + '</div>' + emptyHtml();
      var s = ui.start;
      if (s.mon === null) s.mon = s.enc ? '' : lib.monsters.length ? lib.monsters[0].id : '';
      if (s.floor === null) s.floor = String(partyFloor(st));
      h += '<form class="cb-form" ' + tid('combat-start') + ' data-cb-form="start" novalidate>';
      if (lib.encounters.length) {
        h +=
          '<div class="cb-fld"><label for="cb-enc">Saved encounter</label><select id="cb-enc" class="cb-inp" data-cb-in="start.enc" ' +
          tid('combat-encounter') +
          '><option value="">None: one monster (below)</option>' +
          lib.encounters
            .map(function (e) {
              var n = (e.value.entries || []).reduce(function (t, x) {
                return t + x.count;
              }, 0);
              return (
                '<option value="' +
                esc(e.id) +
                '"' +
                (e.id === s.enc ? ' selected' : '') +
                '>' +
                esc(e.value.name) +
                ' · ' +
                plural(n, 'mob') +
                ' · Floor ' +
                e.value.floor +
                '</option>'
              );
            })
            .join('') +
          '</select></div>';
      }
      if (lib.monsters.length) {
        // Spec ZB4-AC6: while an encounter is chosen the one-monster fields are hidden (and disabled)
        h +=
          '<div class="cb-g2 cb-one"' +
          (s.enc ? ' hidden' : '') +
          '><div class="cb-fld"><label for="cb-mon">Monster</label><select id="cb-mon" class="cb-inp" data-cb-in="start.mon" ' +
          tid('combat-monster') +
          (s.enc ? ' disabled' : '') +
          '>' +
          monsterOptions(s.mon) +
          '</select></div><div class="cb-fld"><label for="cb-count">How many</label><input id="cb-count" class="cb-inp" type="number" min="1" max="20" inputmode="numeric" data-cb-in="start.count" ' +
          tid('combat-count') +
          ' value="' +
          esc(s.count) +
          '"' +
          (s.enc ? ' disabled' : '') +
          '></div></div>';
      }
      h +=
        '<div class="cb-g2"><div class="cb-fld"><label for="cb-floor">Floor</label><input id="cb-floor" class="cb-inp" type="number" min="1" max="99" inputmode="numeric" data-cb-in="start.floor" ' +
        tid('combat-floor') +
        ' value="' +
        esc(s.floor) +
        '"></div><div class="cb-fld"><label for="cb-surprise">Surprise</label><select id="cb-surprise" class="cb-inp" data-cb-in="start.surprise" ' +
        tid('combat-surprise') +
        '>' +
        [
          ['none', 'None'],
          ['mobs', 'The mobs surprise the crawlers'],
          ['crawlers', 'The crawlers surprise the mobs'],
        ]
          .map(function (o) {
            return '<option value="' + o[0] + '"' + (s.surprise === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
          })
          .join('') +
        '</select></div></div>';
      var why = startProblem();
      h +=
        '<button type="submit" class="cb-btn cb-red" ' +
        tid('combat-start-btn') +
        (why || ui.busy ? ' disabled' : '') +
        '>Start fight</button>' +
        (why ? '<p class="cb-mut cb-sm">' + esc(why) + '</p>' : '') +
        '<p class="cb-mut cb-sm">Starting turns combat on for every crawler. Every +F number gets the fight’s Floor.</p></form></div>';
      return h;
    }
    function startProblem() {
      var s = ui.start;
      if (s.enc) {
        var e = encounterById(s.enc);
        if (!e) return 'Pick an encounter.';
        var missing = (e.value.entries || []).filter(function (x) {
          return !monsterById(x.monsterId);
        });
        if (missing.length) return 'This encounter names a monster that is no longer in the library.';
      } else if (!monsterById(s.mon)) return 'Pick a monster or an encounter.';
      else {
        var c = toInt(s.count, NaN);
        if (!(c >= 1 && c <= 20)) return 'How many: 1 to 20.';
      }
      var f = toInt(s.floor, NaN);
      if (!(f >= 1 && f <= 99)) return 'Floor: 1 to 99.';
      return '';
    }
    function startFight() {
      if (startProblem()) return;
      var s = ui.start;
      var op = { type: 'fightStart', floor: toInt(s.floor, 1), surprise: s.surprise };
      if (s.enc) {
        var e = encounterById(s.enc);
        op.name = String(e.value.name).slice(0, 60);
        op.encounterId = e.id;
        op.entries = e.value.entries.map(function (x) {
          return { monster: monsterById(x.monsterId).value, count: x.count };
        });
      } else {
        var m = monsterById(s.mon);
        op.name = String(m.value.name).slice(0, 60);
        op.entries = [{ monster: m.value, count: toInt(s.count, 1) }];
      }
      var total = op.entries.reduce(function (t, x) {
        return t + x.count;
      }, 0);
      if (total > DCCCombat.LIMITS.mobs) {
        ui.error = 'A fight holds at most ' + DCCCombat.LIMITS.mobs + ' mobs.';
        render();
        return;
      }
      run(op, function () {
        ui.sel = null;
        ui.hit = { src: '', amount: '', type: '', mode: 'auto' };
      });
    }

    // ------------------------------------------------------------ in a fight
    function mobBy(f, letter) {
      return (
        f.mobs.filter(function (m) {
          return m.letter === letter;
        })[0] || null
      );
    }
    function selected(f) {
      var m = ui.sel ? mobBy(f, ui.sel) : null;
      if (!m) {
        m =
          f.mobs.filter(function (x) {
            return !x.down;
          })[0] ||
          f.mobs[0] ||
          null;
        ui.sel = m ? m.letter : null;
      }
      return m;
    }
    function healthText(m) {
      if (m.down)
        return 'Defeated' + (m.downRound !== null && m.downRound !== undefined ? ' round ' + m.downRound : '');
      var left = Math.max(0, m.slots - m.slotsLost);
      return left + '/' + m.slots + ' slots · ' + Math.round((left / m.slots) * 100) + '%';
    }
    function declaredText(m, crawlers) {
      if (!m.declared.length) return '—';
      return m.declared
        .map(function (d) {
          var who = namesOf(d.targets, crawlers);
          return (
            d.name +
            (who.length ? ' → ' + who.join(', ') : '') +
            (d.rolled ? ' · ' + d.rolled.total + ' dmg' : d.hit !== null ? ' · Evade vs ' + d.hit : '')
          );
        })
        .join('; ');
    }
    // A mob's health as a band, the crawlers' colours (spec R2-AC3): green ≥ 70%, yellow 40–69%, red below; dead at 0
    function mobBand(m) {
      var left = Math.max(0, m.slots - m.slotsLost);
      if (m.down || left <= 0) return 'dead';
      var pct = Math.round((left / m.slots) * 100);
      return pct >= 70 ? 'green' : pct >= 40 ? 'yellow' : 'red';
    }
    // The mob's slots as a bar: one segment a slot (at most 20; a bigger mob shows its share in 20)
    function mobBarHtml(m) {
      var left = Math.max(0, m.down ? 0 : m.slots - m.slotsLost);
      var n = Math.min(m.slots, 20);
      var on = n === m.slots ? left : left > 0 ? Math.max(1, Math.round((left / m.slots) * n)) : 0;
      var segs = '';
      for (var i = 0; i < n; i++) segs += '<span class="' + (i < on ? 'on' : 'off') + '"></span>';
      return (
        '<div class="cb-bar ' +
        mobBand(m) +
        '" role="img" aria-label="Health ' +
        left +
        ' of ' +
        m.slots +
        ' slots" ' +
        tid('mob-bar') +
        '>' +
        segs +
        '</div>'
      );
    }
    function isDying(rec) {
      return !!(rec && rec.state && rec.state.dying !== null && rec.state.dying !== undefined && !rec.state.dead);
    }
    function declaredCount(f) {
      return f.mobs.reduce(function (t, m) {
        return t + m.declared.length;
      }, 0);
    }
    // What the step needs from the DM, in one sentence (spec ZF2-AC1)
    function sayText(f) {
      if (f.round === 0) return 'Surprise: each crawler gets one free action.';
      if (f.step === 1) {
        var todo = f.mobs
          .filter(function (m) {
            return !m.down && m.actionsLeft > 0 && !m.declared.length;
          })
          .sort(function (a, b) {
            return a.letter.length - b.letter.length || (a.letter < b.letter ? -1 : 1);
          });
        if (!todo.length) return 'Every mob has declared. Go on to reactions.';
        var name = todo[0].name;
        var twins = f.mobs.filter(function (m) {
          return m.name === name;
        }).length;
        return (
          'Mobs declare: choose what ' +
          name +
          (twins > 1 ? ' ' + todo[0].letter : '') +
          ' does. ' +
          plural(todo.length, 'mob') +
          ' still to declare.'
        );
      }
      return {
        2: 'Reactions: crawlers can Evade or Interrupt now.',
        3: 'Mobs resolve: roll each attack’s damage and apply it.',
        4: 'Crawlers act: apply their hits here.',
        5: 'Clean Up is done: timers and debuffs have run.',
      }[f.step];
    }
    // combat-next says where it goes (spec ZF2-AC2)
    function nextText(f) {
      if (f.round === 0) return 'Start round 1';
      return (
        { 1: 'Next: Reactions', 2: 'Next: Mobs resolve', 3: 'Next: Crawlers act', 4: 'Go to Clean Up' }[f.step] ||
        'Start round ' + (f.round + 1)
      );
    }
    function undoBtn(f) {
      return (
        '<button type="button" class="cb-btn" data-cb="undo" ' +
        tid('combat-undo') +
        (f.undo && f.undo.length && !ui.busy ? '' : ' disabled') +
        '>Undo</button>'
      );
    }
    function nextBtn(f) {
      return (
        '<button type="button" class="cb-btn cb-gold cb-next" data-cb="next" ' +
        tid('combat-next') +
        (ui.busy ? ' disabled' : '') +
        '>' +
        nextText(f) +
        '</button>'
      );
    }
    // What the last op did, or why it was refused. In a fight on a phone it stands in fight-foot, by the buttons.
    function msgHtml() {
      return (
        (ui.error ? '<p class="cb-err" role="alert" ' + tid('combat-error') + '>' + esc(ui.error) + '</p>' : '') +
        (ui.note ? '<p class="cb-note" role="status" ' + tid('combat-note') + '>' + esc(ui.note) + '</p>' : '')
      );
    }
    // The bar at the bottom of a phone's window (spec ZF2-AC6)
    function footHtml(f) {
      return '<div class="cb-foot" ' + tid('fight-foot') + '>' + msgHtml() + undoBtn(f) + nextBtn(f) + '</div>';
    }
    // The scoreboard (spec R2-AC2, ZF2): round, what the step needs, the counts, Undo, End and Next, the five steps
    function headHtml(st) {
      var f = st.fight;
      var standing = f.mobs.filter(function (m) {
        return !m.down;
      }).length;
      var dying = st.crawlers.filter(function (c) {
        return isDying(c.rec);
      }).length;
      var h =
        '<div class="cb-head" ' +
        tid('fight-head') +
        '><div class="cb-hrow"><p class="cb-round" ' +
        tid('combat-round') +
        '><span class="cb-rl">Round</span> <span class="cb-rn">' +
        f.round +
        '</span></p><div class="cb-hinfo"><p class="cb-say" ' +
        tid('fight-say') +
        '>' +
        esc(sayText(f)) +
        '</p><div class="cb-hmeta"><p class="cb-fname">' +
        esc(f.name) +
        ' · Floor ' +
        f.floor +
        '</p><p class="cb-summary" ' +
        tid('fight-summary') +
        '><span class="cb-pill"><b class="cb-n">' +
        standing +
        '</b> of <b class="cb-n">' +
        f.mobs.length +
        '</b> mobs standing</span><span class="cb-vh">;</span> <span class="cb-pill"><b class="cb-n">' +
        declaredCount(f) +
        '</b> declared</span>' +
        (dying
          ? '<span class="cb-vh">;</span> <span class="cb-pill cb-pdy"><b class="cb-n">' + dying + '</b> Dying</span>'
          : '') +
        '</p></div></div><div class="cb-row cb-hbtns">' +
        (isPhone() ? '' : undoBtn(f)) +
        (ui.endAsk
          ? '<span class="cb-endask" role="group" aria-label="End this fight?"><button type="button" class="cb-btn cb-endb cb-endyes" data-cb="end-confirm" ' +
            tid('fight-end-confirm') +
            (ui.busy ? ' disabled' : '') +
            '>End the fight</button><button type="button" class="cb-btn" data-cb="end-cancel" ' +
            tid('fight-end-cancel') +
            '>Keep fighting</button></span>'
          : '<button type="button" class="cb-btn cb-ghost cb-endb" data-cb="end" ' +
            tid('combat-end') +
            (ui.busy ? ' disabled' : '') +
            '>End combat</button>') +
        (isPhone() ? '' : nextBtn(f)) +
        '</div></div>';
      h += '<ol class="cb-steps" aria-label="The round">';
      DCCCombat.STEPS.forEach(function (s) {
        var on = s.n === f.step;
        h +=
          '<li class="cb-step' +
          (on ? ' on' : s.n < f.step ? ' done' : '') +
          '" ' +
          tid('combat-step') +
          ' data-step="' +
          s.n +
          '"' +
          (on ? ' aria-current="step"' : '') +
          '><b class="cb-num">' +
          s.n +
          '</b> <span class="cb-sn">' +
          esc(s.name) +
          '</span>' +
          (on ? '<span class="cb-vh"> (now)</span>' : '') +
          '</li>';
      });
      return h + '</ol></div>';
    }
    // The mobs as tiles (spec R2-AC3): standing first, then the down ones, each in letter order
    function mobsHtml(f, crawlers) {
      var standing = f.mobs.filter(function (m) {
        return !m.down;
      });
      var down = f.mobs.filter(function (m) {
        return m.down;
      });
      var h =
        '<div class="cb-region cb-mobs" ' +
        tid('fight-mobs') +
        '><h3 class="cb-rh">Mobs <span class="cb-rc cb-n">' +
        standing.length +
        ' standing</span></h3><ul class="cb-tiles">';
      standing.concat(down).forEach(function (m) {
        h += tileHtml(m, crawlers);
      });
      h +=
        '</ul><div class="cb-row"><button type="button" class="cb-btn cb-ghost" data-cb="reinforce" aria-expanded="' +
        ui.reinforce +
        '" ' +
        tid('combat-reinforce') +
        '>+ Reinforcements from the bestiary</button></div>';
      if (ui.reinforce) h += '<div class="cb-card">' + reinforceHtml() + '</div>';
      return h + '</div>';
    }
    function tileHtml(m, crawlers) {
      var on = m.letter === ui.sel;
      var kind = KIND_NAMES[m.kind] || m.kind;
      var decl = m.declared.length
        ? '<ul class="cb-tdecl">' +
          m.declared
            .map(function (d) {
              return '<li>' + esc(declaredText({ declared: [d] }, crawlers)) + '</li>';
            })
            .join('') +
          '</ul>'
        : '<span class="cb-mut">Nothing declared</span>';
      return (
        '<li class="cb-tile' +
        (m.down ? ' down' : '') +
        (on ? ' on' : '') +
        '" ' +
        tid('mob-row') +
        ' data-letter="' +
        esc(m.letter) +
        '" data-band="' +
        DCCCombat.band(m) +
        '"><button type="button" class="cb-tsel" data-cb="select" data-letter="' +
        esc(m.letter) +
        '" aria-pressed="' +
        on +
        '" ' +
        tid('mob-select') +
        '><b class="cb-letter">' +
        esc(m.letter) +
        '</b><span class="cb-tname"><span class="cb-tn" ' +
        tid('mob-name') +
        '>' +
        esc(m.name) +
        '</span><span class="cb-tk">' +
        esc(kind) +
        ' · ' +
        esc(m.sizeName) +
        '</span></span>' +
        (on ? '<span class="cb-tsel-on" aria-hidden="true">Selected</span>' : '') +
        '</button><div class="cb-tbody">' +
        mobBarHtml(m) +
        '<p class="cb-thp cb-n" ' +
        tid('mob-health') +
        '>' +
        esc(healthText(m)) +
        '</p><dl class="cb-tstats"><div><dt>Evade</dt><dd class="cb-n" ' +
        tid('mob-evade') +
        '>' +
        m.evade +
        '</dd></div><div><dt>DR</dt><dd class="cb-n" ' +
        tid('mob-dr') +
        '>' +
        m.dr +
        '</dd></div><div><dt>Actions</dt><dd class="cb-n" ' +
        tid('mob-actions') +
        '>' +
        (m.down ? 0 : m.actionsLeft) +
        ' left</dd></div></dl><span class="cb-chips cb-rdebuffs" ' +
        tid('mob-debuffs') +
        '>' +
        m.debuffs
          .map(function (e) {
            return (
              '<span class="cb-chip cb-debuff" ' +
              tid('mob-debuff') +
              ' data-id="' +
              esc(e.id) +
              '">' +
              esc(debuffLabel(e)) +
              '</span>'
            );
          })
          .join('') +
        '</span><div class="cb-tdeclw" ' +
        tid('mob-declared') +
        '>' +
        decl +
        '</div></div></li>'
      );
    }
    function reinforceHtml() {
      if (lib.state === 'loading') return '<p class="cb-mut" role="status">Loading the library…</p>';
      if (lib.state !== 'ready') return '<p class="cb-err">' + esc(lib.err || 'No library on this page.') + '</p>';
      if (!lib.monsters.length) return emptyHtml();
      if (ui.rmon === null || !monsterById(ui.rmon)) ui.rmon = lib.monsters[0].id;
      var c = toInt(ui.rcount, NaN);
      var ok = c >= 1 && c <= 20;
      return (
        '<div class="cb-g2 cb-reinf"><div class="cb-fld"><label for="cb-rmon">Monster</label><select id="cb-rmon" class="cb-inp" data-cb-in="rmon" ' +
        tid('combat-monster') +
        '>' +
        monsterOptions(ui.rmon) +
        '</select></div><div class="cb-fld"><label for="cb-rcount">How many</label><input id="cb-rcount" class="cb-inp" type="number" min="1" max="20" inputmode="numeric" data-cb-in="rcount" ' +
        tid('combat-count') +
        ' value="' +
        esc(ui.rcount) +
        '"></div></div><button type="button" class="cb-btn cb-gold" data-cb="reinforce-go" ' +
        tid('combat-reinforce-btn') +
        (ok && !ui.busy ? '' : ' disabled') +
        '>Add to the fight</button>'
      );
    }
    function cardHtml(f, m) {
      var kind = KIND_NAMES[m.kind] || m.kind;
      var acts =
        m.actions === 1
          ? '1 Move and 1 action a round'
          : '1 Move and ' + m.actions + ' actions a round (one per crawler)';
      var rule =
        m.kind === 'rival'
          ? 'Rival crawler: ' + acts + '. Down at 0%: the DM decides what happens next.'
          : (m.kind === 'elite' || m.kind === 'boss' ? kind : 'Ordinary ' + kind.toLowerCase()) +
            ': ' +
            acts +
            '. Dies at 0%.';
      var mods = ['STR', 'INT', 'CON', 'DEX', 'CHA']
        .map(function (k) {
          return '<span class="cb-chip">' + k + ' ' + sg(m.mods[k]) + '</span>';
        })
        .join('');
      var move = m.move.ft + ' ft' + (m.move.step ? ' · step' : '') + (m.move.note ? ' · ' + esc(m.move.note) : '');
      var h =
        '<div class="cb-card cb-mobcard" ' +
        tid('mob-card') +
        ' data-letter="' +
        esc(m.letter) +
        '"><div class="cb-cardhead"><b class="cb-letter big">' +
        esc(m.letter) +
        '</b><div><h3>' +
        esc(m.name) +
        '</h3><p class="cb-sm">' +
        esc(m.sizeName) +
        (m.type ? ' · ' + esc(m.type) : '') +
        ' · ' +
        esc(kind) +
        ' · Level ' +
        m.level +
        '</p></div></div>' +
        '<dl class="cb-stats"><div><dt>Health</dt><dd class="cb-n">' +
        esc(healthText(m)) +
        '<small>' +
        plural(m.slots, 'slot') +
        ' of ' +
        m.slotValue +
        ' (' +
        m.slots * m.slotValue +
        ')</small></dd></div><div><dt>Surprise</dt><dd class="cb-n">' +
        m.surprise +
        '</dd></div><div><dt>Evade</dt><dd class="cb-n">' +
        m.evade +
        '</dd></div><div><dt>Move</dt><dd class="cb-n">' +
        move +
        '</dd></div><div><dt>DR</dt><dd class="cb-n">' +
        m.dr +
        '</dd></div><div><dt>Actions</dt><dd class="cb-n">' +
        m.actionsLeft +
        ' of ' +
        m.actions +
        ' left</dd></div></dl><div class="cb-chips" aria-label="Stat mods">' +
        mods +
        '</div>';
      if (m.attacks.length) {
        h +=
          '<h4>Attacks</h4><ul class="cb-list">' +
          m.attacks
            .map(function (a) {
              var parts = [esc(a.name), 'Evade vs ' + a.hit];
              parts.push(esc(((a.damage || '') + ' ' + (a.type || '')).trim()) || 'no damage');
              if (a.shape && a.shape !== 'single') parts.push(esc(a.shape) + (a.splash ? ' (splash)' : ''));
              if (a.range) parts.push(esc(a.range));
              if (a.debuff) parts.push(esc(a.debuff));
              return '<li>' + parts.join(' · ') + '</li>';
            })
            .join('') +
          '</ul>';
      }
      [
        ['Resists', m.resist],
        ['Vulnerable to', m.vuln],
        ['Immune to', m.immune],
      ].forEach(function (x) {
        if (x[1] && x[1].length) h += '<p class="cb-sm"><b>' + x[0] + ':</b> ' + esc(x[1].join(', ')) + '</p>';
      });
      if (m.special.length) {
        h +=
          '<h4>Special rules</h4><ul class="cb-list">' +
          m.special
            .map(function (s) {
              return '<li><b>' + esc(s.name) + '.</b> ' + esc(s.text) + '</li>';
            })
            .join('') +
          '</ul>';
      }
      if (m.loot) h += '<p class="cb-sm"><b>Loot:</b> ' + esc(m.loot) + '</p>';
      // Q2-AC2: the GM's own description (GM-only: playerView never carries it)
      // X4-AC4: the player-facing "System AI says" text, for the GM to read out
      if (m.aiText) {
        h +=
          '<p class="cb-sm cb-ai" ' +
          tid('mob-aitext') +
          '><b>Read aloud:</b> <span class="cb-desc">' +
          esc(m.aiText) +
          '</span></p>';
      }
      if (m.description) h += '<p class="cb-sm cb-desc" ' + tid('mob-description') + '>' + esc(m.description) + '</p>';
      if (m.note) h += '<p class="cb-sm"><b>Note:</b> ' + esc(m.note) + '</p>';
      h += debuffsHtml(m);
      h +=
        '<p class="cb-sm cb-mut">Floor ' +
        f.floor +
        ' already added (+F)</p><p class="cb-sm cb-rule">' +
        esc(rule) +
        '</p></div>';
      return h;
    }
    // The selected mob's debuffs (spec M4-AC3): each with its text and a remove button, what they take off the mob's
    // attacks, and "+ Debuff" (catalogue entries that are not reminders, or Custom… with text) with optional rounds
    function debuffsHtml(m) {
      var h = '<div class="cb-fx"><h4>Debuffs</h4>';
      var pen = DCCEffects.mobPenalty(m.debuffs);
      var lines = [];
      if (pen.dis) lines.push('Disadvantage: Difficulty ' + MINUS + '5');
      if (pen.minus) lines.push('Penalty ' + MINUS + pen.minus);
      if (lines.length)
        h +=
          '<p class="cb-pen cb-sm" ' +
          tid('mob-penalty') +
          '>' +
          lines
            .map(function (l) {
              return '<span>' + esc(l) + '</span>';
            })
            .join(' · ') +
          '</p><p class="cb-mut cb-sm">Lowers the Evade target of attacks declared from now on.</p>';
      if (m.debuffs.length) {
        h +=
          '<ul class="cb-list cb-fxlist">' +
          m.debuffs
            .map(function (e, i) {
              var c = DCCEffects.find(e.id);
              return (
                '<li><b>' +
                esc(debuffLabel(e)) +
                '</b>' +
                (c ? ' · ' + esc(c.text) : '') +
                ' <button type="button" class="cb-btn cb-ghost cb-x" data-cb="fx-remove" data-letter="' +
                esc(m.letter) +
                '" data-i="' +
                i +
                '" data-id="' +
                esc(e.id) +
                '" ' +
                tid('mob-effect-remove') +
                (ui.busy ? ' disabled' : '') +
                '>Remove<span class="cb-vh"> ' +
                esc(debuffLabel(e)) +
                '</span></button></li>'
              );
            })
            .join('') +
          '</ul>';
      } else h += '<p class="cb-mut cb-sm">None.</p>';
      if (m.down) return h + '</div>';
      var f = ui.fx;
      h +=
        '<div class="cb-g3"><div class="cb-fld"><label for="cb-fx">Debuff</label><select id="cb-fx" class="cb-inp" data-cb-in="fx.id" ' +
        tid('mob-effect-select') +
        '>' +
        mobCatalogue()
          .map(function (c) {
            return (
              '<option value="' + esc(c.id) + '"' + (f.id === c.id ? ' selected' : '') + '>' + esc(c.name) + '</option>'
            );
          })
          .join('') +
        '<option value="custom"' +
        (f.id === 'custom' ? ' selected' : '') +
        '>Custom…</option></select></div><div class="cb-fld"><label for="cb-fxt">Custom text</label><input id="cb-fxt" class="cb-inp" maxlength="40" autocomplete="off" data-cb-in="fx.text" ' +
        tid('mob-effect-text') +
        ' value="' +
        esc(f.text) +
        '"' +
        (f.id === 'custom' ? '' : ' placeholder="Custom… only"') +
        '></div><div class="cb-fld"><label for="cb-fxr">Rounds (optional)</label><input id="cb-fxr" class="cb-inp" type="number" min="1" max="99" inputmode="numeric" data-cb-in="fx.rounds" ' +
        tid('mob-effect-rounds') +
        ' value="' +
        esc(f.rounds) +
        '"></div></div><button type="button" class="cb-btn cb-gold" data-cb="fx-add" ' +
        tid('mob-effect-add') +
        (ui.busy ? ' disabled' : '') +
        '>+ Debuff</button>';
      return h + '</div>';
    }
    function addDebuff(m) {
      var f = ui.fx;
      var op = { type: 'mobEffectAdd', letter: m.letter, effect: f.id };
      var rounds = String(f.rounds).trim();
      if (rounds) {
        var r = toInt(rounds, NaN);
        if (!(r >= 1 && r <= 99) || String(r) !== rounds) {
          ui.error = 'Rounds: 1 to 99, or leave it empty.';
          return render();
        }
        op.rounds = r;
      }
      var text = f.text.trim();
      if (f.id === 'custom') {
        if (!text || text.length > 40) {
          ui.error = 'Custom debuff: type its text (1 to 40 characters).';
          return render();
        }
        op.text = text;
      }
      var c = DCCEffects.find(f.id);
      run(op, function () {
        ui.note = m.letter + ': ' + (c ? c.name : text) + ' added';
        ui.fx.text = '';
        ui.fx.rounds = '';
      });
    }
    // The Boss level-up (spec M4-AC4): shown while fight.bossPending names a Boss, until sent or dismissed
    function bossHtml(st) {
      var f = st.fight;
      var pending = Array.isArray(f.bossPending) ? f.bossPending : [];
      var m = null;
      for (var j = 0; j < pending.length && !m; j++) m = mobBy(f, pending[j]);
      if (!m) return '';
      var crawlers = crawlersOf(st);
      var b = ui.boss;
      if (b.letter !== m.letter) {
        ui.boss = b = { letter: m.letter, tier: '1', cids: null };
      }
      if (b.cids === null)
        b.cids = st.crawlers
          .filter(function (c) {
            return !(c.rec.state && c.rec.state.dying !== null && c.rec.state.dying !== undefined);
          })
          .map(function (c) {
            return c.rec.id;
          });
      var h =
        '<section class="cb-card cb-boss" role="region" aria-labelledby="cb-boss-h" ' +
        tid('boss-levelup') +
        ' data-letter="' +
        esc(m.letter) +
        '"><h3 id="cb-boss-h">Boss down: ' +
        esc(m.letter) +
        ' · ' +
        esc(m.name) +
        '</h3><p class="cb-sm">Level up the crawlers who took part. Nothing changes until you press Level up.</p>' +
        '<div class="cb-fld"><label for="cb-tier">Boss tier</label><select id="cb-tier" class="cb-inp" data-cb-in="boss.tier" ' +
        tid('boss-tier') +
        '>' +
        DCCKit.BOSS_TIERS.map(function (t) {
          return (
            '<option value="' +
            t.n +
            '"' +
            (String(t.n) === b.tier ? ' selected' : '') +
            '>' +
            esc(t.name) +
            ' (+' +
            plural(t.n, 'level') +
            ')</option>'
          );
        }).join('') +
        '</select></div><fieldset class="cb-targets"><legend>Crawlers</legend>';
      h += crawlers.length
        ? crawlers
            .map(function (c) {
              return (
                '<label class="cb-check"><input type="checkbox" value="' +
                esc(c.id) +
                '" data-cb-in="boss.cid" ' +
                tid('boss-crawler') +
                (b.cids.indexOf(c.id) >= 0 ? ' checked' : '') +
                '><span>' +
                esc(c.name) +
                '</span></label>'
              );
            })
            .join('')
        : '<p class="cb-mut cb-sm">No crawlers in the party.</p>';
      h +=
        '</fieldset><div class="cb-row"><button type="button" class="cb-btn cb-gold" data-cb="boss-go" ' +
        tid('boss-levelup-btn') +
        (b.cids.length && !ui.busy ? '' : ' disabled') +
        '>Level up</button><button type="button" class="cb-btn cb-ghost" data-cb="boss-dismiss" ' +
        tid('boss-levelup-dismiss') +
        (ui.busy ? ' disabled' : '') +
        '>Dismiss</button></div></section>';
      return h;
    }
    function bossLevelUp(st) {
      var b = ui.boss;
      var ids = st.crawlers.map(function (c) {
        return c.rec.id;
      });
      var cids = (b.cids || []).filter(function (id) {
        return ids.indexOf(id) >= 0;
      });
      if (!b.letter || !cids.length) return;
      var letter = b.letter;
      run({ type: 'levelUp', cids: cids, reason: 'boss', n: clamp(toInt(b.tier, 1), 1, 6) }, function (r) {
        var lv = r.level || {};
        var note = crawlersOf(state())
          .filter(function (c) {
            return HAS.call(lv, c.id);
          })
          .map(function (c) {
            return c.name + ': level ' + lv[c.id];
          })
          .join(', ');
        ui.note = note;
        // The level-up is done: the panel closes (the note stays, also if closing it is refused)
        run({ type: 'bossDone', letter: letter }, function () {
          ui.note = note;
        }).then(function () {
          if (!ui.note) ui.note = note;
          if (live) render();
        });
      });
    }
    // Damage entries not yet applied, newest first: [{ cid, id, label, total, who }]
    function hitSources(st) {
      var applied = st.fight.applied || [];
      var out = [];
      st.crawlers.forEach(function (c) {
        var l = own(st.logs, c.rec.id);
        (Array.isArray(l) ? l : []).forEach(function (e) {
          if (!e || e.kind !== 'damage' || applied.indexOf(e.id) >= 0) return;
          out.push({
            cid: c.rec.id,
            id: e.id,
            t: e.t || '',
            total: e.total,
            who: String(e.who || nameOf(c.rec)).replace(/ \(sample\)$/, ''),
            what: String(e.what || 'damage'),
          });
        });
      });
      out.sort(function (a, b) {
        return a.t < b.t ? 1 : a.t > b.t ? -1 : 0;
      });
      return out.slice(0, 30);
    }
    // The hit as it would apply: { amount, working, who } or { why }
    function hitPreview(st, m) {
      var srcs = hitSources(st);
      var src = null;
      if (ui.hit.src) {
        src =
          srcs.filter(function (s) {
            return s.cid + '|' + s.id === ui.hit.src;
          })[0] || null;
        if (!src) ui.hit.src = '';
      }
      var amount = src ? src.total : toInt(ui.hit.amount, NaN);
      if (!(amount >= 0 && amount <= 9999)) return { srcs: srcs, why: 'Type the damage (0 to 9999), or pick a hit.' };
      var type = ui.hit.type.trim().slice(0, 40);
      var r =
        ui.hit.mode === 'auto'
          ? DCCLibrary.damageMob(m, amount, type)
          : DCCPlay.applyDamage({ amount: amount, dr: m.dr, slotValue: m.slotValue, mode: ui.hit.mode });
      return { srcs: srcs, src: src, amount: amount, type: type, working: r.working, slots: r.slots };
    }
    // A card's heading with the mob's letter beside it: two mobs can share a name
    function titleHtml(m, text, id) {
      return (
        '<div class="cb-ctitle"><b class="cb-letter">' +
        esc(m.letter) +
        '</b><h3' +
        (id ? ' id="' + id + '"' : '') +
        '>' +
        esc(text) +
        '</h3></div>'
      );
    }
    // Spec ZF2-AC4: "Declare Zap at Juno"; over two names, how many
    function declareText(m, crawlers) {
      var a = m.attacks[ui.decl.attack];
      var who = crawlers.filter(function (c) {
        return ui.decl.targets.indexOf(c.id) >= 0;
      });
      return (
        'Declare ' +
        (a ? a.name : 'other action') +
        (!who.length
          ? ''
          : ' at ' +
            (who.length > 2
              ? plural(who.length, 'crawler')
              : who
                  .map(function (c) {
                    return c.name;
                  })
                  .join(' and ')))
      );
    }
    function hitHtml(st, m) {
      var p = hitPreview(st, m);
      // Spec ZF2-AC5: amount, type and Apply on one row; where the hit comes from and how it is resisted follow
      return (
        '<div class="cb-card cb-hit">' +
        titleHtml(m, 'Hit ' + m.name, 'cb-hit-h') +
        '<div class="cb-hitrow"><div class="cb-fld"><label for="cb-amt">Amount</label><input id="cb-amt" class="cb-inp" type="number" min="0" max="9999" inputmode="numeric" data-cb-in="hit.amount" ' +
        tid('hit-amount') +
        ' value="' +
        esc(p.src ? String(p.src.total) : ui.hit.amount) +
        '"' +
        (p.src ? ' disabled' : '') +
        '></div><div class="cb-fld"><label for="cb-type">Damage type</label><input id="cb-type" class="cb-inp" maxlength="40" autocomplete="off" data-cb-in="hit.type" ' +
        tid('hit-type') +
        ' value="' +
        esc(ui.hit.type) +
        '" placeholder="e.g. Fire"></div><button type="button" class="cb-btn cb-red" data-cb="hit-apply" ' +
        tid('hit-apply') +
        (m.down || p.why || ui.busy ? ' disabled' : '') +
        '>Apply' +
        (p.why || m.down ? '' : ' ' + plural(p.slots, 'slot')) +
        '</button></div><p class="cb-working cb-n' +
        (p.why && !ui.hit.touched ? ' cb-hint cb-mut' : '') +
        '" aria-live="polite" ' +
        tid('hit-working') +
        '>' +
        esc(m.down ? healthText(m) : p.why || p.working) +
        '</p><div class="cb-hitmore"><div class="cb-fld"><label for="cb-src">Hit</label><select id="cb-src" class="cb-inp" data-cb-in="hit.src" ' +
        tid('hit-source') +
        '><option value="">Typed amount</option>' +
        p.srcs
          .map(function (s) {
            var v = s.cid + '|' + s.id;
            return (
              '<option value="' +
              esc(v) +
              '"' +
              (v === ui.hit.src ? ' selected' : '') +
              '>' +
              esc(s.who + ' · ' + s.what + ' · ' + s.total) +
              '</option>'
            );
          })
          .join('') +
        '</select></div><div class="cb-fld"><label for="cb-mode">Resist / Immune…</label><select id="cb-mode" class="cb-inp" data-cb-in="hit.mode" ' +
        tid('hit-mode') +
        '>' +
        MODES.map(function (o) {
          return '<option value="' + o[0] + '"' + (ui.hit.mode === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
        }).join('') +
        '</select></div></div></div>'
      );
    }
    function applyHit(st, m) {
      var p = hitPreview(st, m);
      if (p.why || m.down) return;
      var op = { type: 'mobDamage', letter: m.letter };
      if (p.src) {
        op.cid = p.src.cid;
        op.logId = p.src.id;
      } else op.amount = p.amount;
      if (p.type) op.damageType = p.type;
      if (ui.hit.mode !== 'auto') op.mode = ui.hit.mode;
      run(op, function (r) {
        ui.note =
          m.letter +
          ': ' +
          (r.working || '') +
          (r.down ? ' · ' + m.name + ' is defeated' : '') +
          (r.bossDown ? ' · Boss down' : '');
        ui.hit = { src: '', amount: '', type: '', mode: 'auto' };
      });
    }
    function declHtml(st, m, crawlers) {
      // Each fight's first mob is A, so the fight counts too: a new fight never keeps the last one's choices
      if (ui.decl.letter !== m.letter || ui.decl.fight !== st.fight.id) {
        ui.decl = { fight: st.fight.id, letter: m.letter, attack: m.attacks.length ? 0 : -1, targets: [] };
      }
      var d = ui.decl;
      var h =
        '<div class="cb-card cb-decl">' +
        titleHtml(m, m.name + ' declares') +
        '<p class="cb-sm">' +
        plural(m.actionsLeft, 'action') +
        ' left of ' +
        m.actions +
        ' this round.</p>';
      var why = m.down ? 'A defeated mob can’t act.' : m.actionsLeft < 1 ? 'No actions left this round.' : '';
      h +=
        '<div class="cb-fld"><label for="cb-att">Action</label><select id="cb-att" class="cb-inp" data-cb-in="decl.attack" ' +
        tid('declare-attack') +
        '>' +
        m.attacks
          .map(function (a, i) {
            return (
              '<option value="' +
              i +
              '"' +
              (d.attack === i ? ' selected' : '') +
              '>' +
              esc(a.name) +
              ' · Evade vs ' +
              a.hit +
              (a.damage ? ' · ' + esc(a.damage) : '') +
              '</option>'
            );
          })
          .join('') +
        '<option value="-1"' +
        (d.attack === -1 ? ' selected' : '') +
        '>Other action</option></select></div>';
      h += '<fieldset class="cb-targets"><legend>Targets</legend>';
      h += crawlers.length
        ? crawlers
            .map(function (c) {
              return (
                '<label class="cb-pick"><input type="checkbox" value="' +
                esc(c.id) +
                '" data-cb-in="decl.target" ' +
                tid('declare-target') +
                (d.targets.indexOf(c.id) >= 0 ? ' checked' : '') +
                '><span>' +
                esc(c.name) +
                '</span></label>'
              );
            })
            .join('')
        : '<p class="cb-mut cb-sm">No crawlers in the party.</p>';
      h +=
        '</fieldset><button type="button" class="cb-btn cb-gold" data-cb="declare" ' +
        tid('declare-btn') +
        (why || ui.busy ? ' disabled' : '') +
        '>' +
        esc(declareText(m, crawlers)) +
        '</button>' +
        (why ? '<p class="cb-mut cb-sm">' + esc(why) + '</p>' : '');
      if (m.declared.length) {
        h += '<h4>This round</h4><ul class="cb-decls">';
        m.declared.forEach(function (x, i) {
          h += declRowHtml(m, x, i, crawlers);
        });
        h += '</ul>';
      }
      return h + '</div>';
    }
    function declRowHtml(m, x, i, crawlers) {
      var key = m.letter + '|' + i;
      var pool = x.targets.length
        ? crawlers.filter(function (c) {
            return x.targets.indexOf(c.id) >= 0;
          })
        : crawlers;
      var cur = own(ui.dtarget, key);
      if (
        !pool.some(function (c) {
          return c.id === cur;
        })
      ) {
        cur = pool.length ? pool[0].id : '';
        ui.dtarget[key] = cur;
      }
      var target = pool.filter(function (c) {
        return c.id === cur;
      })[0];
      var who = namesOf(x.targets, crawlers);
      var canRoll = x.attack >= 0 && x.damage;
      var h =
        '<li class="cb-dr" ' +
        tid('decl-row') +
        ' data-letter="' +
        esc(m.letter) +
        '" data-i="' +
        i +
        '"><p><b>' +
        esc(declText(x)) +
        '</b>' +
        (x.damage ? ' · ' + esc(x.damage) : '') +
        (who.length ? ' → ' + esc(who.join(', ')) : '') +
        (x.note ? ' · ' + esc(x.note) : '') +
        '</p>';
      if (x.rolled)
        h +=
          '<p class="cb-n">Damage <span class="cb-dice">[' +
          x.rolled.dice.join(', ') +
          ']' +
          (x.rolled.bonus ? ' ' + (x.rolled.bonus > 0 ? '+ ' + x.rolled.bonus : MINUS + ' ' + -x.rolled.bonus) : '') +
          ' =</span> <b class="cb-total" ' +
          tid('decl-total') +
          '>' +
          x.rolled.total +
          '</b></p>';
      h += '<div class="cb-row">';
      if (canRoll)
        h +=
          '<button type="button" class="cb-btn" data-cb="roll" data-letter="' +
          esc(m.letter) +
          '" data-i="' +
          i +
          '" ' +
          tid('decl-roll') +
          (ui.busy ? ' disabled' : '') +
          '>' +
          (x.rolled ? 'Roll again' : 'Roll damage') +
          '</button>';
      if (pool.length) {
        h +=
          '<label class="cb-vh" for="cb-dt-' +
          esc(key) +
          '">Apply to</label><select id="cb-dt-' +
          esc(key) +
          '" class="cb-inp" data-cb-in="dtarget" data-key="' +
          esc(key) +
          '" ' +
          tid('decl-target') +
          '>' +
          pool
            .map(function (c) {
              return (
                '<option value="' +
                esc(c.id) +
                '"' +
                (c.id === cur ? ' selected' : '') +
                '>' +
                esc(c.name) +
                '</option>'
              );
            })
            .join('') +
          '</select>';
        if (x.hit !== null && x.hit !== undefined)
          h +=
            '<button type="button" class="cb-btn" data-cb="decl-evade" data-letter="' +
            esc(m.letter) +
            '" data-i="' +
            i +
            '" ' +
            tid('decl-evade') +
            (target && !ui.busy ? '' : ' disabled') +
            '>' +
            esc((target ? target.name : 'Crawler') + ' Evades vs ' + x.hit) +
            '</button>';
        if (canRoll)
          h +=
            '<button type="button" class="cb-btn cb-red" data-cb="decl-hit" data-letter="' +
            esc(m.letter) +
            '" data-i="' +
            i +
            '" ' +
            tid('decl-hit') +
            (x.rolled && target && !ui.busy ? '' : ' disabled') +
            '>' +
            esc(
              x.rolled
                ? 'Apply ' + x.rolled.total + ' to ' + (target ? target.name : 'the crawler')
                : 'Roll first, then apply',
            ) +
            '</button>';
      }
      return h + '</div></li>';
    }
    function declare(st, m) {
      var d = ui.decl;
      var ids = st.crawlers.map(function (c) {
        return c.rec.id;
      });
      var op = {
        type: 'mobDeclare',
        letter: m.letter,
        attack: d.attack,
        targets: d.targets.filter(function (t) {
          return ids.indexOf(t) >= 0;
        }),
      };
      run(op, function () {
        ui.decl.targets = [];
      });
    }
    function declOf(f, ds) {
      var m = mobBy(f, ds.letter);
      var i = toInt(ds.i, -1);
      return m && m.declared[i] ? { m: m, x: m.declared[i], i: i, key: m.letter + '|' + i } : null;
    }
    function crawlerBy(st, cid) {
      return (
        crawlersOf(st).filter(function (c) {
          return c.id === cid;
        })[0] || null
      );
    }
    function declEvade(st, d) {
      var cid = own(ui.dtarget, d.key);
      var c = crawlerBy(st, cid);
      if (!c || d.x.hit === null) return;
      var info = {
        hit: d.x.hit,
        amount: d.x.rolled ? d.x.rolled.total : null,
        type: d.x.type || '',
        letter: d.m.letter,
        name: d.x.name,
      };
      if (typeof ctx.openEvade === 'function') {
        ui.error = '';
        ui.note = c.name + ' Evades ' + d.m.letter + '’s ' + d.x.name + ': target ' + d.x.hit + '.';
        ctx.openEvade(c.id, info);
        if (live) render();
        return;
      }
      run(
        {
          type: 'roll',
          cid: c.id,
          base: c.ver,
          kind: 'evade',
          name: 'Evade',
          untrained: false,
          adv: false,
          dis: false,
          mod: 0,
          target: clamp(d.x.hit, 0, 99),
        },
        function () {
          ui.note = c.name + ' rolled Evade against ' + d.x.hit + ': see the roll log.';
        },
      );
    }
    function declHit(st, d) {
      var c = crawlerBy(st, own(ui.dtarget, d.key));
      if (!c || !d.x.rolled) return;
      var amount = d.x.rolled.total;
      run({ type: 'damage', cid: c.id, base: c.ver, amount: amount, mode: 'normal' }, function (r) {
        ui.note =
          c.name + ' takes ' + amount + ' from ' + d.m.letter + ': ' + (r.working || plural(r.slots || 0, 'slot'));
      });
    }
    // The crawlers, read-only (spec R2-AC4): health, mana, Dying, debuffs and the mob actions aimed at each
    function targetedOf(f, cid) {
      var out = [];
      f.mobs.forEach(function (m) {
        m.declared.forEach(function (d) {
          if ((d.targets || []).indexOf(cid) < 0) return;
          out.push(
            m.letter +
              ' ' +
              (d.name || 'Other') +
              (d.hit !== null && d.hit !== undefined ? ' · Evade vs ' + d.hit : '') +
              (d.rolled ? ' · ' + d.rolled.total + ' dmg' : ''),
          );
        });
      });
      return out;
    }
    function crawlersHtml(st) {
      var f = st.fight;
      var h =
        '<div class="cb-region cb-crawlers" ' +
        tid('fight-crawlers') +
        '><h3 class="cb-rh">Crawlers <span class="cb-rc cb-n">' +
        st.crawlers.length +
        '</span></h3>';
      if (!st.crawlers.length) return h + '<p class="cb-mut cb-sm">No crawlers in the party.</p></div>';
      h += '<ul class="cb-crlist">';
      st.crawlers.forEach(function (c) {
        var r = c.rec;
        var s = r.state || {};
        var d = DCCPlay.derive(r);
        var dying = isDying(r);
        var segs = '';
        for (var i = 0; i < 10; i++) segs += '<span class="' + (i < d.slotsNow ? 'on' : 'off') + '"></span>';
        var fx = (Array.isArray(s.effects) ? s.effects : []).map(debuffLabel);
        var aimed = targetedOf(f, r.id);
        h +=
          '<li class="cb-cr' +
          (s.dead ? ' cb-dead' : dying ? ' cb-dying' : '') +
          (aimed.length ? ' cb-aimed' : '') +
          '" ' +
          tid('fight-crawler') +
          ' data-cid="' +
          esc(r.id) +
          '"><div class="cb-crtop"><b class="cb-crname">' +
          esc(nameOf(r)) +
          '</b><span class="cb-crpct cb-n">' +
          d.pct +
          '%</span><span class="cb-crmana cb-n" ' +
          tid('fight-crawler-mana') +
          '>' +
          s.mana +
          '/' +
          d.maxMana +
          ' mana</span>' +
          (s.dead || dying
            ? '<span class="cb-crdy" ' +
              tid('fight-crawler-dying') +
              '>' +
              (s.dead ? 'Dead' : 'Dying ' + esc(s.dying)) +
              '</span>'
            : '') +
          '</div><div class="cb-hb ' +
          d.band +
          '" data-band="' +
          d.band +
          '" role="img" aria-label="Health ' +
          d.slotsNow +
          ' of 10 slots, ' +
          d.pct +
          ' percent" ' +
          tid('fight-crawler-health') +
          '>' +
          segs +
          '</div><p class="cb-crfx"><span class="cb-lab">Debuffs</span> <span ' +
          tid('fight-crawler-effects') +
          '>' +
          (fx.length
            ? fx
                .map(function (x) {
                  return '<span class="cb-chip cb-debuff">' + esc(x) + '</span>';
                })
                .join(' ')
            : '<span class="cb-mut">None</span>') +
          '</span></p><div class="cb-craim"><span class="cb-lab">Aimed at</span> <div ' +
          tid('fight-crawler-targeted') +
          '>' +
          (aimed.length
            ? '<ul class="cb-tdecl">' +
              aimed
                .map(function (x) {
                  return '<li>' + esc(x) + '</li>';
                })
                .join('') +
              '</ul>'
            : '<span class="cb-mut">Not targeted</span>') +
          '</div></div></li>';
      });
      return h + '</ul></div>';
    }
    // The fight (spec R2-AC1): the scoreboard, then three regions in this order: mobs, the selected mob's detail,
    // crawlers. board.css places them from the board's own width (container queries): stacked, two or three columns.
    function fightHtml(st) {
      var f = st.fight;
      var crawlers = crawlersOf(st);
      var m = selected(f);
      var hitFirst = f.round > 0 && f.step === 4; // spec ZF2-AC3: the crawlers' step
      var h = headHtml(st) + bossHtml(st);
      h += '<div class="cb-fight">' + mobsHtml(f, crawlers);
      if (m)
        h +=
          '<div class="cb-region cb-detail" ' +
          tid('fight-detail') +
          '>' +
          (hitFirst ? hitHtml(st, m) + declHtml(st, m, crawlers) : declHtml(st, m, crawlers) + hitHtml(st, m)) +
          '<details class="cb-more" ' +
          tid('mob-more') +
          (ui.more ? ' open' : '') +
          '><summary ' +
          tid('mob-more-toggle') +
          '>Stats, debuffs and loot</summary>' +
          cardHtml(f, m) +
          '</details></div>';
      return h + crawlersHtml(st) + '</div>' + (isPhone() ? footHtml(f) : '');
    }

    // ------------------------------------------------------------ spoils after a fight (spec ZA7-AC1)
    var ITEM_NAME_MAX = (DCCLibrary.LIMITS && DCCLibrary.LIMITS.name) || 60;
    // Spec ZC3-AC2: first the first crawler a player has claimed or been given, then the first non-sample, then the first
    function defaultWho(crawlers) {
      var pick =
        crawlers.filter(function (c) {
          return c.owned;
        })[0] ||
        crawlers.filter(function (c) {
          return !c.sample;
        })[0] ||
        crawlers[0];
      return pick ? pick.id : '';
    }
    // Samples are listed last, with their "(sample)" suffix
    function spoilOptions(crawlers) {
      return crawlers
        .filter(function (c) {
          return !c.sample;
        })
        .concat(
          crawlers.filter(function (c) {
            return c.sample;
          }),
        );
    }
    function spoilsOf(fightId, defeated, crawlers) {
      return {
        fightId: fightId,
        rows: (Array.isArray(defeated) ? defeated : []).map(function (x) {
          return {
            letter: String(x.letter || ''),
            name: String(x.name || ''),
            loot: typeof x.loot === 'string' ? x.loot.trim() : '',
            who: defaultWho(crawlers),
            given: null,
            msg: '',
          };
        }),
      };
    }
    function spoilRowHtml(row, i, crawlers) {
      var h =
        '<li class="cb-spoil" ' +
        tid('spoil-row') +
        ' data-i="' +
        i +
        '"><div class="cb-spoilname"><b>' +
        esc(row.letter + ' ' + row.name) +
        '</b><span class="cb-mut cb-sm">' +
        (row.loot ? esc(row.loot) : 'No loot') +
        '</span></div>';
      if (row.loot && row.given !== null) h += '<p class="cb-given" role="status">Given to ' + esc(row.given) + '</p>';
      else if (row.loot && crawlers.length) {
        h +=
          '<div class="cb-spoilgo"><select class="cb-inp" aria-label="Give ' +
          esc(row.letter) +
          '’s loot to" data-cb-in="spoil.who" data-i="' +
          i +
          '" ' +
          tid('spoil-who') +
          '>' +
          spoilOptions(crawlers)
            .map(function (c) {
              return (
                '<option value="' +
                esc(c.id) +
                '"' +
                (c.id === row.who ? ' selected' : '') +
                '>' +
                esc(c.name + (c.sample ? ' (sample)' : '')) +
                '</option>'
              );
            })
            .join('') +
          '</select><button type="button" class="cb-btn cb-gold" data-cb="spoil-give" data-i="' +
          i +
          '" ' +
          tid('spoil-give') +
          (ui.busy ? ' disabled' : '') +
          '>Give</button></div>';
      } else if (row.loot) h += '<p class="cb-mut cb-sm">No crawlers in the party to give it to.</p>';
      if (row.msg) h += '<p class="cb-err cb-sm" role="alert" ' + tid('spoil-msg') + '>' + esc(row.msg) + '</p>';
      return h + '</li>';
    }
    function spoilsHtml(st) {
      var s = ui.spoils;
      if (!s) return '';
      var crawlers = crawlersOf(st);
      return (
        '<section class="cb-card cb-spoils" ' +
        tid('fight-spoils') +
        ' aria-labelledby="cb-spoils-h"><h3 id="cb-spoils-h">Spoils</h3>' +
        (s.rows.length
          ? '<ul class="cb-spoillist">' +
            s.rows
              .map(function (row, i) {
                return spoilRowHtml(row, i, crawlers);
              })
              .join('') +
            '</ul>'
          : '<p class="cb-mut">No mobs were defeated.</p>') +
        '<div class="cb-row"><button type="button" class="cb-btn" data-cb="spoils-done" ' +
        tid('spoils-done') +
        '>Done</button></div></section>'
      );
    }
    function spoilGive(st, i) {
      var row = ui.spoils && ui.spoils.rows[i];
      if (!row || !row.loot || row.given !== null || ui.busy) return;
      var c = crawlersOf(st).filter(function (x) {
        return x.id === row.who;
      })[0];
      if (!c) return;
      var spoils = ui.spoils;
      row.msg = '';
      run(
        {
          type: 'itemAdd',
          cid: c.id,
          base: c.ver,
          item: { name: row.loot.slice(0, ITEM_NAME_MAX).trim(), kind: 'gear', tier: 'bronze' },
        },
        function () {
          row.given = c.name;
          if (ui.spoils === spoils) focusSpoils();
        },
        {
          keep: true,
          fail: function (e) {
            row.msg = errText(e);
          },
        },
      );
    }
    // After a Give the row's button is gone: focus the next Give, else Done (after the redraw)
    function focusSpoils() {
      Promise.resolve().then(function () {
        var a = document.activeElement;
        if (!live || (a && a !== document.body && root.contains(a))) return;
        var el = root.querySelector('[data-testid="spoil-give"]') || root.querySelector('[data-testid="spoils-done"]');
        if (el) el.focus();
      });
    }

    // ------------------------------------------------------------ render
    function focusKey() {
      var a = document.activeElement;
      if (!a || !root.contains(a) || !a.dataset) return null;
      var k = {
        tid: a.dataset.testid || null,
        letter: a.dataset.letter || null,
        i: a.dataset.i || null,
        value: a.type === 'checkbox' ? a.value : null,
        s: null,
        e: null,
      };
      try {
        k.s = a.selectionStart;
        k.e = a.selectionEnd;
      } catch (x) {}
      return k.tid ? k : null;
    }
    function restoreFocus(k) {
      if (!k) return;
      var els = root.querySelectorAll('[data-testid="' + k.tid + '"]');
      for (var j = 0; j < els.length; j++) {
        var el = els[j];
        if (k.letter && el.dataset.letter !== k.letter) continue;
        if (k.i && el.dataset.i !== k.i) continue;
        if (k.value !== null && el.value !== k.value) continue;
        try {
          el.focus({ preventScroll: true });
          if (k.s !== null && k.s !== undefined && el.setSelectionRange) el.setSelectionRange(k.s, k.e);
        } catch (x) {}
        return;
      }
    }
    function render() {
      if (!live) return;
      var st = state();
      var k = focusKey();
      var fold = root.querySelector('[data-testid="mob-more"]');
      if (fold) ui.more = fold.open;
      var h = '';
      var inFoot = false;
      if (ctx.role !== 'gm') h = '<p class="cb-mut">Only the DM runs the fight.</p>';
      else if (!st.fight || !Array.isArray(st.fight.mobs)) {
        ui.endAsk = false;
        h = spoilsHtml(st) + startHtml(st);
      } else {
        // A new fight replaces the last one's spoils (ZA7-AC1); the ended fight, still in a stale state, does not
        if (ui.spoils && st.fight.id !== ui.spoils.fightId) ui.spoils = null;
        h = fightHtml(st);
        inFoot = isPhone();
      }
      dom.html(root, (inFoot ? '' : msgHtml()) + h);
      restoreFocus(k);
    }

    function focusTestid(id) {
      var el = root.querySelector('[data-testid="' + id + '"]');
      if (el) el.focus();
    }
    // ------------------------------------------------------------ events
    function onClick(e) {
      var el = e.target.closest ? e.target.closest('[data-cb]') : null;
      if (!el || !root.contains(el) || el.disabled) return;
      var st = state();
      var f = st.fight;
      var a = el.dataset.cb;
      var d;
      if (a === 'lib-reload') {
        loadLibrary();
        render();
      } else if (a === 'reinforce') {
        ui.reinforce = !ui.reinforce;
        render();
      } else if (a === 'spoil-give') spoilGive(st, toInt(el.dataset.i, -1));
      else if (a === 'spoils-done') {
        ui.spoils = null;
        render();
        var first = root.querySelector('button, select, input, a[href]');
        if (first) first.focus();
      } else if (!f) return;
      else if (a === 'next') run({ type: 'fightStep', to: 'next' });
      else if (a === 'undo') run({ type: 'fightUndo' });
      else if (a === 'end') {
        ui.endAsk = true;
        render();
        focusTestid('fight-end-cancel');
      } else if (a === 'end-cancel') {
        ui.endAsk = false;
        render();
        focusTestid('combat-end');
      } else if (a === 'end-confirm')
        run({ type: 'fightEnd' }, function (r) {
          var endedId = f.id;
          ui.endAsk = false;
          var gone = (r.defeated || []).map(function (x) {
            return x.letter + ' (' + x.name + ')';
          });
          ui.note =
            'Fight over after ' +
            plural(r.rounds || 0, 'round') +
            '. Defeated: ' +
            (gone.length ? gone.join(', ') : 'none') +
            '.';
          ui.spoils = spoilsOf(endedId, r.defeated, crawlersOf(state()));
          ui.sel = null;
          ui.reinforce = false;
          ui.dtarget = {};
          loadLibrary();
        });
      else if (a === 'select') {
        ui.sel = el.dataset.letter;
        ui.hit = { src: '', amount: '', type: '', mode: 'auto' };
        render();
        // Spec ZF2-AC7: on a phone the detail is below the tiles; the focus stays on the tile
        var detail = isPhone() ? root.querySelector('[data-testid="fight-detail"]') : null;
        if (detail) detail.scrollIntoView({ block: 'start' });
      } else if (a === 'reinforce-go') {
        var mon = monsterById(ui.rmon);
        var c = toInt(ui.rcount, NaN);
        if (!mon || !(c >= 1 && c <= 20)) return;
        run({ type: 'mobAdd', monster: mon.value, count: c }, function (r) {
          ui.reinforce = false;
          ui.note = 'Reinforcements: ' + (r.letters || []).join(', ');
        });
      } else if (a === 'hit-apply') {
        var m = mobBy(f, ui.sel);
        if (m) applyHit(st, m);
      } else if (a === 'declare') {
        var dm = mobBy(f, ui.sel);
        if (dm) declare(st, dm);
      } else if (a === 'roll' && (d = declOf(f, el.dataset))) run({ type: 'mobRoll', letter: d.m.letter, index: d.i });
      else if (a === 'decl-evade' && (d = declOf(f, el.dataset))) declEvade(st, d);
      else if (a === 'decl-hit' && (d = declOf(f, el.dataset))) declHit(st, d);
      else if (a === 'fx-add') {
        var fm = mobBy(f, ui.sel);
        if (fm) addDebuff(fm);
      } else if (a === 'fx-remove')
        run({ type: 'mobEffectRemove', letter: el.dataset.letter, index: toInt(el.dataset.i, -1) });
      else if (a === 'boss-go') bossLevelUp(st);
      else if (a === 'boss-dismiss' && ui.boss.letter) run({ type: 'bossDone', letter: ui.boss.letter });
    }
    function onSubmit(e) {
      if (!e.target.dataset || e.target.dataset.cbForm !== 'start') return;
      e.preventDefault();
      startFight();
    }
    // Typing updates the model and the readouts that depend on it, without a full redraw (focus stays)
    function onInput(e) {
      var el = e.target;
      var k = el.dataset && el.dataset.cbIn;
      if (!k) return;
      if (k === 'hit.amount' || k === 'hit.type') {
        ui.hit[k.slice(4)] = el.value;
        if (k === 'hit.amount') ui.hit.touched = true; // spec ZC3-AC3: the hint turns to an error once the DM typed
        var st = state();
        var m = st.fight && Array.isArray(st.fight.mobs) ? mobBy(st.fight, ui.sel) : null;
        if (!m) return;
        var p = hitPreview(st, m);
        var w = root.querySelector('[data-testid="hit-working"]');
        var b = root.querySelector('[data-testid="hit-apply"]');
        if (w) {
          w.textContent = m.down ? healthText(m) : p.why || p.working;
          w.classList.toggle('cb-hint', !!p.why && !ui.hit.touched);
          w.classList.toggle('cb-mut', !!p.why && !ui.hit.touched);
        }
        if (b) {
          b.disabled = !!(m.down || p.why || ui.busy);
          b.textContent = 'Apply' + (p.why || m.down ? '' : ' ' + plural(p.slots, 'slot'));
        }
      } else if (k === 'fx.text' || k === 'fx.rounds') {
        ui.fx[k.slice(3)] = el.value;
      } else if (k === 'start.count' || k === 'start.floor' || k === 'rcount') {
        if (k === 'rcount') ui.rcount = el.value;
        else ui.start[k.slice(6)] = el.value;
        var btn = root.querySelector(
          k === 'rcount' ? '[data-testid="combat-reinforce-btn"]' : '[data-testid="combat-start-btn"]',
        );
        if (btn) {
          var c = toInt(el.value, NaN);
          btn.disabled = ui.busy || (k === 'rcount' ? !(c >= 1 && c <= 20) : !!startProblem());
        }
      }
    }
    function onChange(e) {
      var el = e.target;
      var k = el.dataset && el.dataset.cbIn;
      if (!k) return;
      if (k === 'start.enc') {
        ui.start.enc = el.value;
        if (!el.value && !ui.start.mon && lib.monsters.length) ui.start.mon = lib.monsters[0].id;
      } else if (k === 'start.mon') {
        ui.start.mon = el.value;
        ui.start.enc = '';
      } else if (k === 'start.surprise') ui.start.surprise = el.value;
      else if (k === 'rmon') ui.rmon = el.value;
      else if (k === 'spoil.who') {
        var sr = ui.spoils && ui.spoils.rows[toInt(el.dataset.i, -1)];
        if (sr) sr.who = el.value;
      } else if (k === 'hit.src') ui.hit.src = el.value;
      else if (k === 'hit.mode') ui.hit.mode = el.value;
      else if (k === 'fx.id') ui.fx.id = el.value;
      else if (k === 'boss.tier') ui.boss.tier = el.value;
      else if (k === 'boss.cid') {
        var bc = (ui.boss.cids || []).filter(function (x) {
          return x !== el.value;
        });
        if (el.checked) bc.push(el.value);
        ui.boss.cids = bc;
      }
      // Typed fields were taken on input; no redraw here, so a click that blurs one lands on its button
      else if (el.tagName === 'INPUT' && el.type !== 'checkbox') return;
      else if (k === 'decl.attack') ui.decl.attack = toInt(el.value, -1);
      else if (k === 'decl.target') {
        var t = ui.decl.targets.filter(function (x) {
          return x !== el.value;
        });
        if (el.checked) t.push(el.value);
        ui.decl.targets = t;
      } else if (k === 'dtarget') ui.dtarget[el.dataset.key] = el.value;
      render();
    }
    root.addEventListener('click', onClick);
    root.addEventListener('submit', onSubmit);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    if (phone) phone.addEventListener('change', render);
    var unsub = ctx.subscribe(function () {
      render();
    });
    loadLibrary();
    render();

    return function unmount() {
      if (!live) return;
      live = false;
      if (typeof unsub === 'function') unsub();
      root.removeEventListener('click', onClick);
      root.removeEventListener('submit', onSubmit);
      root.removeEventListener('input', onInput);
      root.removeEventListener('change', onChange);
      if (phone) phone.removeEventListener('change', render);
      if (root.parentNode) root.parentNode.removeChild(root);
    };
  }

  return { mount: mount, esc: esc, declText: declText, stepName: stepName, nameOf: nameOf };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCCombatBoard;
