'use strict';
/* global LocalStore, PartyStore, PartyApi, DCCLogout, DCCConfirm, DCCActions, DCCEffects, DCCFeedView, DCCPanels, DCCKit, DCCLibrary, DCCKitPanel, DCCCombatBoard, DCCMobStrip, DCCCombat, DCCClockUI */
// ---------------------------------------------------------------- basics
const R = DCCRules,
  P = DCCPlay,
  FX = DCCEffects,
  html = DCCDom.html;
window.DCCRules = R;
window.DCCPlay = P;
const $ = (id) => document.getElementById(id);
// The table's front page (spec ZA1-AC3, ZA3-AC6): a plain "/" link, kept in a constant so the single-file test page
// build (which refuses root-relative URLs written into the page) leaves it alone
const FRONT = '/';
const esc = (v) =>
  String(v === null || v === undefined ? '' : v).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const M = '−';
const sg = (n) => (n < 0 ? M + -n : '+' + n); // +3 / −2
const sgs = (n) => (n < 0 ? M + ' ' + -n : '+ ' + n); // + 3 / − 2
const tid = (id) => `data-testid="${id}"`;
const clone = (o) => JSON.parse(JSON.stringify(o));
// A record over the size cap has no export code (spec K review decision 1): say why instead of throwing
const TOO_BIG = 'Too big to export: drop some items first';
const exportOf = (rec) => {
  try {
    return P.exportCode(rec);
  } catch {
    return '';
  }
};
const toInt = (v, d) => {
  const n = parseInt(String(v).replace('−', '-'), 10);
  return Number.isFinite(n) ? n : d;
};
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
let rng = Math.random;
// Party mode (spec F4): the page at /p/<partyId> runs on the party server's state; anything else is this-device mode.
// "Start a live party" switches this page to party mode in place (review-F4 decision 6), so `pm` can be set later.
const PARTY_PATH = /^\/p\/([0-9a-f]{64})$/.exec(location.pathname);
function wantedCrawler() {
  const v = new URLSearchParams(location.search).get('crawler');
  return v && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null;
}
// ?tab=sheet (with crawler=mine) opens the own crawler on the Sheet tab, and ?character=<id> brings a saved character
// into this party (spec U5-AC6); each is acted on once
function wantedTab() {
  return new URLSearchParams(location.search).get('tab') === 'sheet';
}
// ?delete=1 with crawler=mine (spec Z2-AC5, from /play/'s placed row): the delete pop-up for the own crawler, once
function wantedDelete() {
  const q = new URLSearchParams(location.search);
  return q.get('delete') === '1' && q.get('crawler') === 'mine';
}
function dropDeleteParam() {
  const q = new URLSearchParams(location.search);
  if (!q.has('delete')) return;
  q.delete('delete');
  const s = q.toString();
  history.replaceState(null, '', location.pathname + (s ? '?' + s : '') + location.hash);
}
function wantedChar() {
  const v = new URLSearchParams(location.search).get('character');
  return v && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null;
}
const newPm = (id) => ({
  id,
  store: null,
  gmLink: null, // known only just after creating the party or opening the GM link; never stored
  invite: null,
  stale: null,
  rate: false,
  gmNote: false, // this GM opened the party's invite link: it was not traded (review-F4 decision 5)
  linkMsg: null,
  deleteAsk: false,
  busyLinks: false,
  final: null, // signed-out | missing | busy | error, once a full-page notice shows
  why: '',
  table: false, // a 404 was answered on the table (GET /api/me answers): the notice says signed-out
  wantSheet: wantedTab(),
  wantDelete: wantedDelete(), // ?delete=1: ask to delete the own crawler once it is open (spec Z2-AC5)
  char: wantedChar(), // ?character=<id>: a saved character to bring in, once (spec U5-AC6)
  charMsg: '',
  want: wantedCrawler(), // ?crawler=<cid>: the crawler to open on first (spec H4-AC6)
  joinText: '', // the join screen's import box (spec H5): page memory only, never stored
  joinMsg: null, // { kind: 'error', html } under the join box
  mine: null, // the player's own crawler id at the last sync (to follow a GM's assign on the table, H5-AC4)
  landed: false, // the first snapshot has been shown
  bring: null, // the table's join screen: { state, list: [{ id, name }], busy } of the caller's unplaced characters
});
let pm = PARTY_PATH ? newPm(PARTY_PATH[1]) : null;
const INVITE_KEY = 'dccParty.v1.invite.';

// ---------------------------------------------------------------- storage (try/catch everywhere; a failed write shows the banner)
const KEY = 'dccTracker.v1.',
  PROBE = KEY + 'probe';
let saveFailed = false,
  loadProblems = 0,
  loadNotes = [],
  storageBlocked = false,
  conflict = null;
const failed = new Set(); // keys whose last write failed (review R-B2): the banner stays until that same key saves
const known = Object.create(null); // id -> updated.at of the stored version this tab knows (review R-B3)
const own = (o, k) => P.own(o, k);
function lsGet(k) {
  try {
    return localStorage.getItem(k);
  } catch (e) {
    return null;
  }
}
// F4-AC2: the party's invite link (the one meant for players) is the only link kept on this device, so the GM can
// share it again later. The GM link is never stored. The invite secret is a player-level credential the GM hands
// out openly; keeping it in this browser's own storage is the spec's intent (review-F4, GM to approve this suppression).
function storeInvite(partyId, link) {
  try {
    // codeql[js/clear-text-storage-of-sensitive-data]
    localStorage.setItem(INVITE_KEY + partyId, link);
    return true;
  } catch (e) {
    return false;
  }
}
function lsSet(k, v) {
  try {
    localStorage.setItem(k, v);
    return true;
  } catch (e) {
    return false;
  }
}
function lsDel(k) {
  try {
    localStorage.removeItem(k);
    return true;
  } catch (e) {
    return false;
  }
}
function lsKeys() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) out.push(localStorage.key(i));
  } catch (e) {}
  return out;
}
function settle() {
  saveFailed = failed.size > 0;
}
function probe() {
  const ok = lsSet(PROBE, '1');
  if (ok) {
    lsDel(PROBE);
    failed.delete(PROBE);
  } else failed.add(PROBE);
  storageBlocked = !ok;
  settle();
  return ok;
}
function write(k, v) {
  const ok = lsSet(k, v);
  if (ok) {
    failed.delete(k);
    if (failed.has(PROBE)) probe();
  } else failed.add(k);
  settle();
  return ok;
}
function storedAt(id) {
  const raw = lsGet(KEY + 'crawler.' + id);
  if (raw === null) return null;
  try {
    const o = JSON.parse(raw);
    return o && o.updated && typeof o.updated.at === 'string' ? o.updated.at : '';
  } catch (e) {
    return '';
  }
}
// Another tab changed (or removed) this crawler since this tab last read or wrote it
function stale(id) {
  if (storageBlocked || !Object.prototype.hasOwnProperty.call(known, id)) return false;
  const at = storedAt(id);
  return at === null || at > known[id];
}
function saveRec(r) {
  if (stale(r.id)) {
    conflict = { id: r.id, name: r.identity.name };
    return false;
  }
  const ok = write(KEY + 'crawler.' + r.id, JSON.stringify(r));
  if (ok) known[r.id] = r.updated.at;
  return ok;
}
function saveLog(id) {
  return write(KEY + 'log.' + id, JSON.stringify(logs[id] || []));
}
// The fight on this device (spec M3): one key, removed when the fight ends
function saveFight(f) {
  if (f) return write(KEY + 'fight', JSON.stringify(f));
  lsDel(KEY + 'fight');
  failed.delete(KEY + 'fight');
  settle();
  return true;
}
function readFight() {
  try {
    const f = JSON.parse(lsGet(KEY + 'fight') || 'null');
    const ok = f && f.v === 1 && Array.isArray(f.mobs) && Array.isArray(f.log) && Array.isArray(f.undo);
    return ok && Array.isArray(f.applied) && Number.isInteger(f.round) && Number.isInteger(f.step) ? f : null;
  } catch (e) {
    return null;
  }
}
function saveUi() {
  if (pm) return true; // party mode keeps nothing on the device
  return write(KEY + 'ui', JSON.stringify({ cur: ui.cur, tab: ui.tab, order: recs.map((r) => r.id) }));
}
const KIT_LOG = ['use', 'give', 'advance', 'loot', 'level', 'clock'];
// Roll log entries from storage: checked field by field, bad ones dropped (review R-B8)
function cleanEntry(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
  const d20s = (v) => Array.isArray(v) && v.length >= 1 && v.length <= 2 && v.every((x) => int(x, 1, 20));
  const kitKind = KIT_LOG.indexOf(e.kind) >= 0; // gear, advancement, loot and level entries (spec K) have no total
  if (['d20', 'damage', 'effect', 'pop'].indexOf(e.kind) < 0 && !kitKind) return null;
  const total = typeof e.total === 'number' && isFinite(e.total) ? e.total : null;
  if (typeof e.t !== 'number' || !isFinite(e.t) || (total === null && !kitKind)) return null;
  const who = str(e.who, 40),
    what = str(e.what, 160),
    terms = str(e.terms === undefined ? '' : e.terms, 300);
  if (who === null || what === null || terms === null) return null;
  const out = {
    id: str(e.id, 40) || 'l' + e.t,
    t: e.t,
    cid: str(e.cid, 40) || '',
    who,
    what,
    kind: e.kind,
    mode: '',
    dice: [],
    kept: null,
    first: null,
    firstKept: null,
    terms,
    total,
    // Degrees are stored by id (F2); a stage 1 log stored the label
    degree: (P.DEGREES.find((d) => d.id === e.degree || d.label === e.degree) || { id: '' }).id,
    typed: e.typed === true,
    reroll: e.reroll === true,
    mod: int(e.mod, -999, 999) ? e.mod : 0,
    by: str(e.by, 40) || '',
  };
  // What DCCActions needs to call a degree or reroll on this entry later (F2): the roll's subject and target
  const ro = e.roll;
  if (
    ro &&
    typeof ro === 'object' &&
    ['skill', 'attack', 'spell', 'stat', 'evade'].indexOf(ro.kind) >= 0 &&
    str(ro.name, 60)
  )
    out.roll = {
      kind: ro.kind,
      name: str(ro.name, 60),
      untrained: ro.untrained === true,
      attack: ro.attack === true,
      target: int(ro.target, 0, 99) ? ro.target : null,
    };
  const dice = (v) => Array.isArray(v) && v.length <= 8 && v.every((x) => int(x, 1, 100));
  if (kitKind) {
    const strs = (v) =>
      Array.isArray(v)
        ? v
            .slice(0, 20)
            .filter((x) => typeof x === 'string')
            .map((x) => x.slice(0, 300))
        : [];
    out.notes = strs(e.notes);
    if (dice(e.dice)) out.dice = e.dice.slice();
    if (Array.isArray(e.rolls))
      out.rolls = e.rolls
        .slice(0, 100)
        .filter((o) => o && str(o.n, 60) && int(o.rk, 0, 15) && int(o.roll, 1, 20))
        .map((o) => ({ n: o.n.slice(0, 60), rk: o.rk, roll: o.roll, up: o.up === true, typed: o.typed === true }));
    if (str(e.learned, 60)) out.learned = e.learned.slice(0, 60);
    if (str(e.reason, 20)) out.reason = e.reason.slice(0, 20);
  }
  if (e.kind === 'damage' && str(e.of, 40) && e.rolls && dice(e.rolls.base) && dice(e.rolls.rank)) {
    out.of = e.of;
    out.rolls = { base: e.rolls.base.slice(), rank: e.rolls.rank.slice() };
  }
  // Workstream P fields: debuffs that forced Disadvantage, a show check and its Popularity change, Clean Up damage
  // (dice, slots lost, type, the brink check) and a Popularity entry's change and note
  const names = (v) => Array.isArray(v) && v.length <= 30 && v.every((x) => str(x, 40) === x);
  if (e.kind === 'd20' && names(e.fx) && e.fx.length) out.fx = e.fx.slice();
  if (out.roll && ro.show === true) out.roll.show = true;
  const pp = e.pop;
  if (out.roll && out.roll.show && pp && typeof pp === 'object' && int(pp.delta, -2, 2) && str(pp.note, 80))
    out.pop = { delta: pp.delta, party: pp.party === true, note: pp.note };
  if (e.kind === 'effect') {
    out.dice = Array.isArray(e.dice) && e.dice.length <= 20 && e.dice.every((x) => int(x, 1, 20)) ? e.dice.slice() : [];
    out.slots = int(e.slots, 0, 10) ? e.slots : 0;
    if (str(e.type, 20)) out.type = e.type;
    const b = e.brink;
    if (b && typeof b === 'object' && d20s(b.dice) && int(b.total, -99, 99) && int(b.target, 0, 199))
      out.brink = { dice: b.dice.slice(), total: b.total, target: b.target, saved: b.saved === true };
  }
  if (e.kind === 'pop') {
    out.delta = int(e.delta, -5, 5) ? e.delta : 0;
    if (str(e.note, 60)) out.note = e.note;
  }
  if (e.kind === 'd20') {
    if (['normal', 'adv', 'dis'].indexOf(e.mode) < 0 || !d20s(e.dice)) return null;
    out.mode = e.mode;
    out.dice = e.dice.slice();
    out.kept = int(e.kept, 1, 20) ? e.kept : e.dice[0];
    if (e.first !== null && e.first !== undefined) {
      if (!d20s(e.first)) return null;
      out.first = e.first.slice();
      out.firstKept = int(e.firstKept, 1, 20) ? e.firstKept : e.first[0];
    }
  }
  return out;
}
function readLog(id) {
  const raw = lsGet(KEY + 'log.' + id);
  if (raw === null) return null;
  try {
    const l = JSON.parse(raw);
    return Array.isArray(l) ? l.slice(0, 50).map(cleanEntry).filter(Boolean) : [];
  } catch (e) {
    return [];
  }
}

// ---------------------------------------------------------------- state
let recs = [],
  logs = Object.create(null),
  undos = Object.create(null);
// This-device store (spec F2-AC6): every crawler change is a DCCActions op, applied by LocalStore with this page's dice.
// recs, logs (newest first, as stage 1 keeps them) and undos are read-only views of its state, rebuilt by sync().
const store = LocalStore.create({
  rng: () => rng(),
  now: () => Date.now(),
  actor: { role: 'gm', seat: 'device', label: 'this device' },
});
function sync() {
  if (pm) return syncParty();
  const st = store.state();
  recs = st.crawlers.map((c) => c.rec);
  logs = Object.create(null);
  undos = Object.create(null);
  recs.forEach((r) => {
    logs[r.id] = (own(st.logs, r.id) || []).slice().reverse();
    undos[r.id] = own(st.undo, r.id) || [];
  });
}
const ui = {
  tab: 'party',
  cur: null,
  logFilter: 'all',
  importText: '',
  removeAsk: false,
  removeMsg: '',
  healMsg: '',
  exportMsg: '',
  codeMsg: '',
  codeOpen: null,
  hdMenu: false, // the phone header's menu is open (spec ZF AC-S2), page memory
  folds: {}, // the player's Sheet folds the player opened or closed (spec ZF7): { background, skills, add }
  headCopied: 0, // V2-AC5: when the header's crawler code button last copied (this page only)
  headBlocked: false, // V2-AC5: copying was blocked, so the code shows selected in a banner under the header
  addSkill: { name: '', stat: '?', rank: '1', msg: '' },
  rem: { kind: 'Minor Injury', text: '' },
  fx: { kind: FX.CATALOGUE[0].id, text: '', rounds: '' },
  show: Object.create(null), // crawler id -> true while the Show check toggle is on (this page only, not stored)
  injAsk: null,
  revive: null,
};
let importMsg = null,
  queue = [],
  prompt = null,
  sheet = null,
  res = null;
const rs = {
  kind: 'attack',
  name: null,
  untr: '',
  adv: false,
  dis: false,
  mod: '0',
  target: '',
  opp: '0',
  typed: false,
  t1: '',
  t2: '',
  r1: '',
  r2: '',
  err: '',
  rerr: '',
  note: '',
};

function load() {
  probe(); // review R-B7: say at once when this device can't save
  let u = {};
  try {
    u = JSON.parse(lsGet(KEY + 'ui') || '{}') || {};
  } catch (e) {
    u = {};
  }
  const found = [];
  lsKeys()
    .filter((k) => k && k.indexOf(KEY + 'crawler.') === 0)
    .forEach((k) => {
      let raw;
      try {
        raw = JSON.parse(lsGet(k));
      } catch (e) {
        loadProblems++;
        return;
      }
      try {
        // This device's own records are never discarded for breaking a limit: trimmed with a notice (review R-B1)
        const L = P.loadStored(raw);
        found.push(L.rec);
        known[L.rec.id] = L.rec.updated.at;
        if (L.notes.length) {
          loadNotes.push(L.rec.identity.name + ': ' + L.notes.join('; '));
          saveRec(L.rec);
        }
      } catch (e) {
        loadProblems++;
      }
    });
  const order = Array.isArray(u.order) ? u.order : [];
  found.sort((a, b) => {
    const ia = order.indexOf(a.id),
      ib = order.indexOf(b.id);
    return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
  });
  const stored = Object.create(null);
  found.forEach((r) => {
    stored[r.id] = (readLog(r.id) || []).slice().reverse();
  });
  store.load(found, stored);
  store.setFight(readFight());
  sync();
  ui.cur = recs.some((r) => r.id === u.cur) ? u.cur : recs[0] ? recs[0].id : null;
  ui.tab =
    ['party', 'status', 'roll', 'kit', 'log', 'edit'].indexOf(u.tab) >= 0 &&
    (ui.cur || u.tab === 'party' || u.tab === 'log')
      ? u.tab
      : ui.cur
        ? 'status'
        : 'party';
}
const cur = () => recs.find((r) => r.id === ui.cur) || null;

// Every change to a crawler is an op through the store (F2-AC6, B11-AC1, B3-AC5, B15-AC3), saved straight away.
// A crawler changed in another tab is never overwritten (review R-B3): the change is refused and the conflict banner offers Reload.
const LOG_OPS = [
  'roll',
  'degree',
  'reroll',
  'damageTyped',
  'evadeResult',
  'itemUse',
  'itemGive',
  'advance',
  'lootRoll',
];
const REFUSED = {
  mana: 'Not enough mana.',
  dying: "A Dying crawler can't do that.",
  cap: 'That is over the limit.',
  forbidden: "That isn't allowed here.",
  undo_late: 'Too late to undo: the fight or a target changed since.',
};
// `then(out)` runs once the op has applied (at once in this-device mode; after the server's answer in party mode),
// `fail(err)` when it was refused. In this-device mode doOp returns the outcome (null when refused); in party mode
// it returns true once the op is queued (null when this device can't send it now).
// `quiet`: the caller shows the refusal itself (the gear, advance and loot screens' own message lines), so no toast;
// `fail` then gets the refusal code (null for a tab conflict in this-device mode).
let lastRefusal = null;
function doOp(op, then, fail, quiet) {
  const after = (out) => {
    const n0 = toastN;
    if (then) then(out);
    fxNotes(op, out, toastN !== n0);
  };
  if (pm) return partyOp(op, after, fail, quiet);
  lastRefusal = null;
  const out = localOp(op, quiet);
  if (out) after(out);
  if (!out && fail) fail(lastRefusal);
  return out;
}
// Debuffs an op ended (a roll, a rest, combat off, a slot lost or healed) and The Taint's note join the op's own toast
// (P1-AC5); Clean Up says its own
function fxNotes(op, out, joined) {
  const r = (out && out.result) || {};
  if (op.type === 'cleanUp') return;
  const add = [];
  if (r.ended && r.ended.length) add.push('Ended: ' + r.ended.join(', '));
  if (r.note && /Taint/.test(r.note) && op.type !== 'roll') add.push(r.note);
  if (!add.length) return;
  const prev = joined ? $('toast').textContent : '';
  toast((prev ? prev + ' · ' : '') + add.join(' · '));
}
function localOp(op, quiet) {
  try {
    return localApply(op);
  } catch (e) {
    if (e.message === 'conflict') return null;
    lastRefusal = (e && e.message) || 'invalid';
    if (!quiet) toast(own(REFUSED, e && e.message) || "That can't be done right now.");
    return null;
  }
}
// Applies and saves one op; throws Error(code), or Error('conflict') when another tab changed the crawler first
function localApply(op) {
  const id = op.cid !== undefined ? op.cid : op.replace;
  if (id !== undefined && stale(id)) {
    const r = recs.find((x) => x.id === id);
    conflict = { id, name: r ? r.identity.name : '' };
    throw new Error('conflict');
  }
  if (id !== undefined && LOG_OPS.indexOf(op.type) >= 0) freshLog(id);
  const fightWas = store.state().fight;
  const out = store.applyNow(op);
  if (out.state.fight !== fightWas) saveFight(out.state.fight);
  sync();
  out.changed.forEach((cid) => {
    const r = recs.find((x) => x.id === cid);
    if (r) saveRec(r);
  });
  const touched = new Set(out.log.map((e) => e.cid));
  if (out.result.dropped && id !== undefined) touched.add(id);
  touched.forEach((cid) => saveLog(cid));
  (out.result.removed || []).forEach((cid) => {
    lsDel(KEY + 'crawler.' + cid);
    lsDel(KEY + 'log.' + cid);
    delete known[cid];
  });
  return out;
}
function undo() {
  const c = cur();
  if (!c) return;
  const st = pm ? [{ label: 'last change' }] : undos[c.id];
  if (!st || !st.length) return;
  const label = st[st.length - 1].label;
  doOp({ type: 'undo', cid: c.id }, (out) => {
    res = null;
    toast('Undone: ' + ((out.result && out.result.undone) || label));
  });
}
// Another tab may have added to this crawler's log: read it again before an op that writes the log
function freshLog(cid) {
  if (storageBlocked) return;
  const l = readLog(cid);
  if (l) store.setLog(cid, l.slice().reverse());
}
// Two tabs (review R-B3): another tab's change refreshes this one
window.addEventListener('storage', (e) => {
  if (pm || !e.key || e.key.indexOf(KEY) !== 0) return;
  if (e.key === KEY + 'fight') {
    store.setFight(readFight());
    combatNotify();
    return;
  }
  if (e.key.indexOf(KEY + 'crawler.') === 0) {
    const id = e.key.slice((KEY + 'crawler.').length),
      i = recs.findIndex((r) => r.id === id);
    if (e.newValue === null) {
      if (i >= 0) {
        store.dropRecord(id);
        sync();
        delete known[id];
        if (ui.cur === id) {
          ui.cur = recs[0] ? recs[0].id : null;
          res = null;
          sheet = null;
        }
      }
    } else {
      try {
        const L = P.loadStored(JSON.parse(e.newValue));
        store.setRecord(L.rec);
        if (i < 0) store.setLog(id, (readLog(id) || []).slice().reverse());
        sync();
        known[id] = L.rec.updated.at;
      } catch (x) {
        return;
      }
    }
    if (conflict && conflict.id === id) conflict = null;
    toast('Updated from another tab');
    render();
  } else if (e.key.indexOf(KEY + 'log.') === 0) {
    const id = e.key.slice((KEY + 'log.').length);
    if (recs.some((r) => r.id === id)) {
      store.setLog(id, (readLog(id) || []).slice().reverse());
      sync();
      if (ui.tab === 'log') render();
    }
  }
});

// Toast: replaced by the next one, gone after a few seconds or when switching crawler
let toastT = 0,
  toastN = 0;
function toast(t) {
  toastN++;
  const el = $('toast');
  el.textContent = t;
  el.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(clearToast, 2600);
}
function clearToast() {
  clearTimeout(toastT);
  const el = $('toast');
  el.classList.remove('on');
  el.textContent = '';
}

// ---------------------------------------------------------------- rules helpers for the page
// The shown name: a sample keeps "(sample)" in its record (the party server seeds the samples' codes unchanged, F3-AC1)
// but is shown as the builder exports it, without the suffix. The Edit tab shows the record's name.
const sname = (c) => String(c.identity.name).replace(/ \(sample\)$/, '');
const dname = (c) => 'Crawler ' + sname(c);
const dying = (c) => c.state.dying !== null && c.state.dying !== undefined;
const cantAct = (c) => dying(c) || c.state.dead;
function statModOf(c, st) {
  return R.STATS.indexOf(st) >= 0 ? R.modOf(c.stats[st].enh) : 0;
}
function chipsFor(c, sk) {
  const out = [],
    info = P.attackInfo(c, sk);
  if (sk.n === 'Heal') return [{ t: 'Interrupt' }, { t: 'Self only', rm: 1 }];
  if (!info) return out;
  String(info.range || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .forEach((p, i) => {
      const l = p.toLowerCase();
      if (l === 'two hands') out.push({ t: 'Two hands', rm: 1 });
      else if (l === 'once per round') out.push({ t: 'Once per round', rm: 1 });
      else out.push({ t: p[0].toUpperCase() + p.slice(1) });
    });
  const n = (own(R.NOTES, sk.n) || [''])[0] || '';
  if (/Needs ammunition/.test(n)) out.push({ t: 'Needs ammo', rm: 1 });
  if (/Once per round/.test(n) && !out.some((x) => x.t === 'Once per round')) out.push({ t: 'Once per round', rm: 1 });
  if (/Reload after a Major Fail/.test(n)) out.push({ t: 'Reload after a Major Fail', rm: 1 });
  if (sk.n === "Wrasslin'") out.push({ t: 'Target Held on a hit', rm: 1 });
  if (sk.n === 'Noggin Nocker') out.push({ t: 'Lose 1 slot on a hit', rm: 1 });
  if (info.kind === 'weapon' && !info.dmgStat) out.push({ t: 'No damage stat' });
  if (info.kind === 'custom')
    out.push({ t: info.unset ? 'Damage not set: see Edit' : 'DM-set damage', rm: info.unset ? 1 : 0 });
  return out;
}
function chipHtml(c, sk, withAi) {
  const info = P.attackInfo(c, sk);
  return (
    chipsFor(c, sk)
      .map((x) => `<span class="ch${x.rm ? ' rm' : ''}" ${tid('attack-chip')}>${esc(x.t)}</span>`)
      .join('') +
    (withAi !== false && info && info.aiText
      ? `<span class="ch ai" ${tid('attack-ai')}>${esc(info.aiText)}</span>`
      : '')
  );
}
// To hit = d20 + rank + stat mod [02 §6]; damage = base die + rank die + damage stat mod (B5-AC2)
function attackText(c, sk) {
  if (sk.n === 'Heal') return '1 mana · +2 slots · self only';
  const info = P.attackInfo(c, sk);
  if (!info) return '';
  const hit = sk.rk + statModOf(c, sk.kind === 'Spell' ? 'INT' : sk.st);
  if (info.kind === 'custom' && info.unset) return `d20 ${sg(hit)} · damage not set yet`;
  const dm = info.dmgStat ? statModOf(c, info.dmgStat) : null;
  const rd = DCCActions.rankDieOf(sk);
  const dmg = `${info.baseDie}${rd ? ' + ' + rd : ''}${dm !== null ? ' + ' + dm : ''}${info.dmgType ? ' ' + info.dmgType : ''}`;
  return `d20 ${sg(hit)} · ${info.kind === 'spell' ? info.mana + ' mana · ' : ''}${dmg}`;
}

// ---------------------------------------------------------------- render
// Spec ZC5-AC1: on the table the tab title is the game's name with "Character sheets" (the DM), or the crawler's name
// and the game's (a player with a crawler); the demo keeps its own title
function tableTitle() {
  if (!tableMeta()) return;
  if (!pm) {
    if (document.title !== 'Character sheets') document.title = 'Character sheets';
    return;
  }
  if (pm.final) {
    if (notInGame() && document.title !== "You're not in this game") document.title = "You're not in this game";
    return;
  }
  const ps = pm.store ? pm.store.state() : null;
  const game = (ps && ps.party && ps.party.name) || 'Live game';
  const mine = claimedPlayer() ? recs.find((r) => r.id === myCrawler()) : null;
  const t = mine ? `${sname(mine)} · ${game}` : `${game} · Character sheets`;
  if (document.title !== t) document.title = t;
}
function render() {
  const fk = focusKey();
  tableTitle();
  combatPending();
  if (pm && pm.final) {
    combatSync();
    html($('hdr'), headerHtml(null));
    DCCLogout.place($('hdr'));
    html($('banner'), '');
    html($('tabs'), '');
    html($('main'), noticeHtml());
    html($('sheet'), '');
    return;
  }
  const c = cur();
  if (ui.tab !== 'party' && ui.tab !== 'log' && !c) ui.tab = 'party';
  if (claimedPlayer() && (ui.tab === 'party' || ui.tab === 'log') && c) ui.tab = 'status';
  html($('hdr'), headerHtml(c));
  DCCLogout.place($('hdr'));
  html($('banner'), bannerHtml(c));
  html($('tabs'), tabsHtml(c));
  html(
    $('main'),
    `${pm && ui.tab === 'party' ? inviteStripHtml() : ''}${pm ? charMsgHtml() : ''}<div class="view" ${tid('view-' + ui.tab)} id="view">${{ party: partyHtml, status: claimedPlayer() ? fightHtml : statusHtml, roll: rollHtml, kit: kitHtml, log: logHtml, edit: editHtml }[ui.tab](c)}</div>`,
  );
  html(
    $('sheet'),
    sheet && c
      ? sheetHtml(c)
      : fui.item && c && ui.tab === 'status' && claimedPlayer()
        ? fightItemSheetHtml(c)
        : kui.preview && c && ui.tab === 'kit'
          ? kitPreviewHtml(c)
          : kui.pos && c && ui.tab === 'kit'
            ? kitPosHtml(c)
            : '',
  );
  hostPanels();
  lockControls();
  combatSync();
  restoreFocus(fk);
  kitMenuFocus();
  fightFocus();
  fightScroll();
}
// Spec ZF5-AC8: once an act came back (or its result line goes away), keyboard focus lands on the result line, or on the
// attack that was used, never on the page body
function fightFocus() {
  const f = fui.focus;
  if (!f) return;
  fui.focus = null;
  if (ui.tab !== 'status' || !claimedPlayer()) return;
  // A sheet opened, or a field being typed in, while the answer was on its way keeps the focus
  const at = document.activeElement;
  if (sheet || (at && at.matches('input, select, textarea'))) return;
  const find = {
    result: () => document.querySelector('[data-testid="fight-result"]'),
    back: () =>
      document.querySelector('[data-testid="fight-item-close"]') ||
      [...document.querySelectorAll('button[data-testid="fight-action"]:not([disabled])')].find(
        (x) => x.dataset.k === fui.lastKey,
      ) ||
      document.querySelector('[data-testid="tab-status"]'),
  };
  const el = find[f]();
  if (el) el.focus({ preventScroll: true });
}
// Spec ZB5-AC1: after an attack or spell is chosen on the Fight tab, the first target list it needs comes into view
// (the enemies; the party for a spell on yourself)
function fightScroll() {
  if (!fui.scroll) return;
  fui.scroll = false;
  if (!fui.sel || ui.tab !== 'status' || !claimedPlayer()) return;
  const el = fui.sel.heal
    ? document.querySelector('[data-testid="party-strip"]')
    : document.querySelector('[data-testid="fight-enemies"]');
  const box = el && (el.closest('.ft-card') || el);
  if (!box || !box.scrollIntoView) return;
  const tall = box.getBoundingClientRect().height > window.innerHeight * 0.6;
  box.scrollIntoView({ block: tall ? 'start' : 'center', behavior: 'auto' });
}
// After the ⋯ button opens a menu, its first action that can apply takes focus; after Escape, the ⋯ button again
function kitMenuFocus() {
  const f = kui.menuFocus;
  kui.menuFocus = null;
  if (!f || ui.tab !== 'kit') return;
  const el =
    f === 'acts'
      ? document.querySelector('[data-testid="kit-item-acts"] button:not([disabled])')
      : [...document.querySelectorAll('[data-testid="kit-item-menu"]')].find((x) => x.dataset.id === f);
  if (el) el.focus({ preventScroll: true });
}
// Which of several controls with one testid had focus: a panel control's own key, else its row's name
const nameKey = (x) => x.dataset.k || x.dataset.name || x.closest('[data-name]')?.dataset.name || null;
function focusKey() {
  const a = document.activeElement;
  if (!a || !a.dataset || !a.dataset.testid) return null;
  let s = null,
    e = null;
  try {
    s = a.selectionStart;
    e = a.selectionEnd;
  } catch (x) {}
  return { id: a.dataset.testid, name: nameKey(a), s, e };
}
function restoreFocus(k) {
  if (!k) return;
  const els = [...document.querySelectorAll(`[data-testid="${k.id}"]`)];
  const el = els.find((x) => !k.name || nameKey(x) === k.name) || els[0];
  if (!el) return;
  try {
    el.focus({ preventScroll: true });
    if (k.s !== null && el.setSelectionRange) el.setSelectionRange(k.s, k.e);
  } catch (x) {}
}

// Spec ZC1-AC4: a signed-in email that is not in the game sees a notice and the bare header (no pill, count or save state)
// Spec ZC2-AC2: on the table, a player in the game who has not claimed (or been given) a crawler yet
const pickingCrawler = () => !!pm && !pm.final && !!pm.landed && !isGm() && !myCrawler() && !!(pm.table || tableMeta());
const notInGame = () => !!pm && pm.final === 'signed-out' && !!(pm.table || tableMeta());
function headerHtml(c) {
  if (notInGame()) return `<div class="in"><div class="r1"><h1 ${tid('app-title')}>Party</h1></div></div>`;
  // Spec ZC2-AC2: a player who has not picked a crawler on the table has no selected crawler to show
  const picking = pickingCrawler();
  if (picking) c = null;
  // Spec ZD16: a claimed player's header always names their own crawler, whichever crawler the view shows
  else if (claimedPlayer()) c = recs.find((r) => r.id === myCrawler()) || c;
  const bad = pm ? !partyLive() : saveFailed || conflict;
  const chip = pm ? (partyLive() ? 'Live ✓' : 'Offline') : saveFailed || conflict ? 'Not saved!' : 'Saved ✓';
  // Spec ZB3-AC4: in a game the heading is the game's name, except for a player who has claimed a crawler (theirs)
  const ps = pm && !pm.final && pm.store ? pm.store.state() : null;
  const gameHead = !!pm && !pm.final && !claimedPlayer();
  const title = gameHead ? (ps && ps.party && ps.party.name) || 'Live game' : c ? dname(c) : 'Party';
  // Spec ZE1: the DM's party page names itself above the game's name, as the DM board does
  const kicker =
    pm && !pm.final && isGm() ? `<small class="dm-kicker hd-more" ${tid('party-kicker')}>Character sheets</small>` : '';
  // Spec ZF AC-S2, ZF4: in a game the phone header is one row (name, menu) and the clock line; the rest is .hd-more
  const game = !!pm && !pm.final;
  const sub =
    game && !gameHead && c
      ? `<small class="hd-sub" ${tid('header-sub')}>Level ${c.state.level} · ${esc((ps && ps.party && ps.party.name) || 'Live game')}</small>`
      : '';
  const menu = game ? menuButtonHtml() : '';
  const acct = game && !isGm() ? '<div class="hd-more hd-acct" data-acct-slot></div>' : '';
  return `<div class="in${game ? ' tkh' : ''}"${game && ui.hdMenu ? ' data-menu="open"' : ''}>${kicker}<div class="r1"><div class="hd-id"><h1 ${tid('app-title')}>${esc(title)}</h1>${sub}</div><span class="hb"><span class="sv${bad ? ' bad' : game ? ' hd-more' : ''}" ${tid('save-state')}>${chip}</span>${c ? crawlerCodeHeadHtml(c) : ''}${combatButtonHtml()}</span>${menu}</div>${dmBarHtml()}
  ${c ? `<div class="r1${game ? ' hd-more' : ''}" ${tid('app-sub')}><small>${gameHead ? `<b ${tid('app-sub-name')}>${esc(dname(c))}</b> · ` : ''}#${esc(c.identity.no || '—')} · ${esc(c.identity.species || '—')} · ${esc(c.identity.size || '')}</small><small><b><span ${tid('status-level')}>Level ${c.state.level}</span> · <span ${tid('status-floor')}>Floor ${c.state.floor}</span></b></small></div>` : `<small ${picking ? tid('app-sub') : ''}>${picking && recs.length ? 'Pick your crawler below' : `${recs.length} crawler${recs.length === 1 ? '' : 's'} ${pm ? 'in this party' : 'on this device'}`}</small>`}${pm && !pm.final ? partyBarHtml() + clockHeadHtml() : ''}${acct}</div>`;
}
// Spec ZF AC-S2: opens and closes the phone header's other parts; its state is page memory (ui.hdMenu)
function menuButtonHtml() {
  return `<button class="btn hd-menu" data-act="header-menu" aria-expanded="${!!ui.hdMenu}" ${tid('header-menu')}>Menu</button>`;
}
function bannerHtml(c) {
  if (pm) return partyBannerHtml();
  let h = '';
  // Spec ZA3-AC6: /tracker/ on the table is reachable only by its address; it points home
  if (tableMeta())
    h += `<div class="ban" role="status" ${tid('tracker-old')}><p>This is the old device tracker. Your games and characters are on the front page.</p><div class="row"><a class="btn" href="${FRONT}" ${tid('tracker-old-home')}>Back to the front page</a></div></div>`;
  if (saveFailed) {
    h += `<div class="ban" role="alert" ${tid('save-banner')}><b>This device can't save</b><p class="sm">${storageBlocked ? "Storage is blocked here, so crawlers from earlier visits can't be read either. " : ''}Changes last only until this page closes.${c ? ` Copy ${esc(sname(c))}'s export code now and paste it back in Party next time.` : ''}</p>
    ${c ? `<label class="vh" for="sbc">Export code</label><textarea id="sbc" readonly ${tid('save-banner-code')}>${esc(exportOf(c))}</textarea><div class="row"><button class="btn pri" data-act="banner-copy" ${tid('save-banner-copy')}>Copy export code</button></div>` : ''}</div>`;
  }
  if (conflict)
    h += `<div class="ban" role="alert" ${tid('conflict-banner')}><b>Changed in another tab</b><p class="sm">${esc(conflict.name)} was changed or removed in another tab or window on this device. This tab's last change was not saved, so nothing was overwritten. Reload to see the latest.</p><div class="row"><button class="btn pri" data-act="conflict-reload" ${tid('conflict-reload')}>Reload</button></div></div>`;
  if (loadNotes.length)
    h += `<div class="ban" role="status" ${tid('load-notice')}><b>Some saved data was trimmed to fit</b><p class="sm">${loadNotes.map(esc).join('<br>')}</p><div class="row"><button class="btn" data-act="notice-ok" ${tid('load-notice-ok')}>OK</button></div></div>`;
  if (c && ui.headBlocked && exportOf(c))
    h += `<div class="ban" role="status" ${tid('crawler-code-blocked')}><b>Copying was blocked here</b><p class="sm">The character code is selected: copy it yourself.</p><label class="vh" for="cct">Character code</label><textarea class="inp" id="cct" readonly rows="3" ${tid('crawler-code-top')}>${esc(exportOf(c))}</textarea><div class="row"><button class="btn" data-act="code-head-ok" ${tid('crawler-code-blocked-ok')}>OK</button></div></div>`;
  if (loadProblems)
    h += `<div class="ban" role="alert" ${tid('load-problem')}><b>${loadProblems} saved crawler${loadProblems === 1 ? '' : 's'} couldn't be read</b><p class="sm">They were left untouched on this device.</p></div>`;
  return h;
}
function tabsHtml(c) {
  const T = claimedPlayer()
    ? [
        ['status', '⚔', 'Fight'],
        ['roll', '⬢', 'Roll'],
        ['kit', '', 'Gear'],
        ['edit', '✎', 'Sheet'],
      ]
    : [
        ['party', '☰', 'Party'],
        ['status', '♥', 'Status'],
        ['roll', '⬢', 'Roll'],
        ['kit', '', 'Gear'],
        ['log', '≡', 'Log'],
        ['edit', '✎', 'Sheet'],
      ];
  return T.map(
    ([k, i, l]) =>
      `<button role="tab" aria-selected="${ui.tab === k}" data-act="tab" data-v="${k}" ${tid('tab-' + k)} ${!c && (k === 'status' || k === 'roll' || k === 'kit' || k === 'edit') ? 'disabled' : ''}><i aria-hidden="true"${i ? '' : ' class="ico-' + k + '"'}>${i}</i>${l}</button>`,
  ).join('');
}

// ---------------------------------------------------------------- 1 party and import (B1)
function partyHtml(c) {
  let h = '';
  if (prompt) h += promptHtml();
  const gm = !pm || isGm(),
    canClaim = pm && pm.landed && !gm && !myCrawler();
  h += `<div class="cols"><div class="col"><div class="h4"><h2>Party</h2><span class="sm mut">${recs.length} ${pm ? 'in this party' : 'on this device'}</span></div>`;
  if (!recs.length)
    h += `<p class="msg gm" ${tid('party-empty')}>${pm ? (gm ? `No crawlers in this party yet. ${onTableApp() ? 'Paste a character code.' : 'Paste a code from the Crawler Intake builder.'}` : canClaim ? (pm.table || tableMeta() ? 'No crawlers in this party yet. Wait for the DM to add yours.' : 'No crawlers in this party yet. Bring yours with its code below, or wait for the DM to add them.') : 'No crawlers in this party yet. The DM adds them.') : tableMeta() ? 'No crawlers on this device yet. Paste a character code below.' : 'No crawlers on this device yet. Paste a code from the Crawler Intake builder below.'}</p>`;
  if (canClaim) h += joinHtml();
  h += `<div class="ls" ${tid('party-list')}>${recs
    .map((r) => {
      const d = P.derive(r),
        st = r.state,
        e = pm ? pEntry(r.id) : null,
        mine = pm && myCrawler() === r.id,
        claimed = e && e.claimed;
      const row = `<button class="li" data-act="sel" data-id="${esc(r.id)}" ${pickingCrawler() ? '' : `aria-current="${r.id === ui.cur}"`} ${tid('party-row')}><div><b ${tid('party-row-name')}>${esc(dname(r))}</b><span class="sm mut" ${tid('party-row-meta')}><span class="nw">#${esc(r.identity.no || '—')}</span> · ${esc(r.identity.species)} · <span class="nw">Level ${st.level}</span> · <span class="nw">Floor ${st.floor}</span></span>${claimed || (pm && isSample(r)) ? `<span class="li-tags">${claimed ? `<span class="ch${mine ? ' ai' : ''}" ${tid('party-row-claimed')}>${mine ? 'You' : 'Claimed'}</span>` : ''}${pm ? sampleChip(r) : ''}</span>` : ''}</div>
    <div class="r"><span class="band ${d.band}" ${tid('party-row-band')}>${d.pct}%${st.dead ? ' · Dead' : dying(r) ? ' · Dying' : ''}</span><div class="sm num" ${tid('party-row-health')}>${d.slotsNow}/10 slots · ${st.mana}/${d.maxMana} mana</div></div></button>`;
      if (!pm) return row;
      const extra =
        canClaim && !claimed && !pickingCrawler() && !(isSample(r) && hasOwnToBring())
          ? `<button class="btn gold" data-act="claim" data-id="${esc(r.id)}" ${tid('claim')}>This is me</button>`
          : gm && claimed
            ? `<button class="btn" data-act="party-release" data-id="${esc(r.id)}" aria-label="Release ${esc(sname(r))} for another player" ${tid('party-release')}>Release</button>`
            : '';
      return `<div class="pitem" ${tid('party-item')} data-id="${esc(r.id)}">${row}${extra}</div>`;
    })
    .join('')}</div>${recs.some((r) => r.state.floor >= 2) ? '<div id="pop-host"></div>' : ''}</div>`;
  if (pm && !gm) return h + '</div>';
  h += `<div class="col">${pm ? linksHtml() : ''}<div id="kit-slot"></div><div class="h4"><h2>Add crawlers</h2></div>
  <div class="fld"><label for="imp">${onTableApp() ? 'Paste character codes' : 'Paste DCC5 or DCT1 codes'}</label><textarea class="inp${importMsg && importMsg.kind === 'error' ? ' err' : ''}" id="imp" data-live="importText" ${tid('import-code')} placeholder="DCC5.…" spellcheck="false" autocomplete="off">${esc(ui.importText)}</textarea><small class="mut sm">One or several, any order. ${pm ? 'They join this game for everyone.' : 'Codes stay on this device.'}</small></div>
  ${importMsg ? `<div class="msg${importMsg.kind === 'ok' ? ' okm' : ''}" data-kind="${importMsg.kind}" ${tid('import-msg')} role="status">${importMsg.html}</div>` : ''}
  ${importMsg && importMsg.warn ? `<div class="msg gm" ${tid('import-warn')}><b>Unfinished in the builder</b>, added anyway: ${importMsg.warn.map(esc).join('<br>')}</div>` : ''}
  <div class="row"><button class="btn pri grow" data-act="imp-add" ${tid('import-add')} ${prompt ? 'disabled' : ''}>Add to party</button><button class="btn" data-act="imp-clear" ${tid('import-clear')}>Clear box</button></div>
  <p class="sm mut">${onTableApp() ? "Once added, the crawler's ranks, level and gear change on its Sheet, not in the builder." : 'After import the tracker owns the crawler: ranks, level and gear change in Sheet, not the builder.'}</p>${pm || tableMeta() ? '' : startHtml()}</div></div>`;
  return h;
}
function promptHtml() {
  if (prompt.type === 'wait') return `<p class="msg gm" role="status">Adding to the party…</p>`;
  const q = prompt.q;
  if (prompt.type === 'dup') {
    const e = prompt.existing,
      d = P.derive(e);
    return `<div class="card gold" ${tid('dup-prompt')} role="group" aria-label="Duplicate crawler"><div class="h4"><h3>${esc(sname(e))} is already here</h3></div>
    <p>This code is <b>${esc(dname(e))} #${esc(e.identity.no)}</b>, who is already on this device at ${d.slotsNow}/10 slots and ${e.state.mana}/${d.maxMana} mana.</p>
    <ul class="u-list sm"><li><b>Replace</b>: start fresh from the code. Current health, mana, marks and edits here are lost (Undo can bring them back).</li><li><b>Keep</b>: ignore this code; the crawler stays as it is.</li></ul>
    <div class="g2"><button class="btn" data-act="dup-replace" ${tid('dup-replace')}>Replace</button><button class="btn pri" data-act="dup-keep" ${tid('dup-keep')}>Keep existing</button></div></div>`;
  }
  const w = prompt.weapon,
    sk = q.rec.skills.find((s) => s.n === w),
    cw = prompt.cw;
  const dieB = P.DICE_CHOICES.map(
    (d) =>
      `<button aria-pressed="${cw.die === d}" data-act="cw-die" data-v="${d}" ${tid('cw-die-' + d)}>${d.slice(1)}</button>`,
  ).join('');
  const stB = [
    ['STR', 'STR'],
    ['DEX', 'DEX'],
    ['CON', 'CON'],
    ['INT', 'INT'],
    ['CHA', 'CHA'],
    ['none', 'None'],
  ]
    .map(
      ([v, l]) =>
        `<button aria-pressed="${cw.stat === v}" data-act="cw-stat" data-v="${v}" ${tid('cw-stat-' + v)}>${l}</button>`,
    )
    .join('');
  const rgB = [
    ['Melee', 'melee'],
    ['Ranged', 'ranged'],
  ]
    .map(
      ([v, k]) =>
        `<button aria-pressed="${cw.range === v}" data-act="cw-range" data-v="${v}" ${tid('cw-range-' + k)}>${v}</button>`,
    )
    .join('');
  return `<div class="card" ${tid('cw-prompt')} role="group" aria-label="Custom weapon damage"><div class="h4"><h3>${esc(sname(q.rec))}'s weapon needs damage</h3></div>
  <p class="sm">The builder said <b>${esc(w)}</b>: "DM sets the damage". Ask your DM once; you can change it later in Sheet.</p>
  <div class="fld"><span class="lbl">Damage die</span><div class="u-seg6 seg" ${tid('cw-die')}>${dieB}</div></div>
  <div class="fld"><span class="lbl">Damage stat</span><div class="u-seg3 seg">${stB}</div></div>
  <div class="fld"><span class="lbl">Melee or ranged</span><div class="seg">${rgB}</div></div>
  <div class="work" ${tid('cw-preview')}>${esc(w)}: d20 + ${sk ? sk.rk : 3} + ${esc(sk && R.STATS.indexOf(sk.st) >= 0 ? sk.st : 'STR')} mod to hit · <b>${esc(cw.die)} + ${esc(R.rankDie(sk ? sk.rk : 3))}${cw.stat !== 'none' ? ' + ' + esc(cw.stat) + ' mod' : ''}</b></div>
  <button class="btn pri" data-act="cw-confirm" ${tid('cw-confirm')}>Add ${esc(dname(q.rec))}</button></div>`;
}
function splitCodes(t) {
  return String(t || '')
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}
const MAX_PASTE = 200000;
const maxFor = (code) => (code.indexOf('DCT1.') === 0 ? P.MAX_DCT1 : P.MAX_DCC5);
const oversizeMsg = () => ({
  kind: 'error',
  html: `<b>Not added.</b> That paste is too long to be character codes (over ${MAX_PASTE.toLocaleString('en')} characters). The box was cleared. Nothing else changed.`,
});
// One code, decoded for the preview (the record itself comes from the import op): { rec, n, warn, code } or { why }
function readCode(code, i) {
  try {
    let rec;
    if (code.indexOf('DCC5.') !== 0 && code.indexOf('DCT1.') !== 0)
      throw new Error(/^DC[CT]\d+\./.test(code) ? 'old' : 'unknown');
    if (code.indexOf('DCT1.') === 0) {
      rec = P.importExport(code);
      rec.id = P.newId();
    } else rec = P.fromCode(code, { id: P.newId() });
    let warn = null;
    // An unfinished crawler still imports, with the builder's own problem list as a warning (review R-B14)
    if (code.indexOf('DCC5.') === 0) {
      try {
        const pr = R.problems(R.decode(code));
        if (pr.length) warn = rec.identity.name + ': ' + pr.join(' ');
      } catch (x) {}
    }
    return { rec, n: i + 1, warn, code };
  } catch (e) {
    const m = /^([A-Z]{2,4}\d+)\./.exec(code);
    const why =
      e.message === 'old'
        ? `is an old ${m ? esc(m[1]) : ''} code. Ask its owner to open the builder and copy a fresh code (it starts DCC5.)`
        : e.message === 'schema'
          ? "comes from a newer tracker and can't be read here"
          : e.message === 'unknown'
            ? 'is not a character code (they start DCC5. or DCT1.)'
            : 'is damaged (part of it is missing, changed or out of range). Copy it again';
    return { why };
  }
}
function doImport() {
  // Size limits first, before any decoding (lead fix round 1: a 2 MB paste froze the page)
  if (ui.importText.length > MAX_PASTE || (ui.oversize && !ui.importText)) {
    importMsg = oversizeMsg();
    ui.importText = '';
    return;
  }
  const codes = splitCodes(ui.importText);
  const big = codes.map((x, i) => (x.length > maxFor(x) ? i + 1 : 0)).filter(Boolean);
  if (big.length) {
    importMsg = {
      kind: 'error',
      html: `<b>Not added.</b> ${big.map((n) => `Code ${n} is too long to be a character code (over ${maxFor(codes[n - 1]).toLocaleString('en')} characters).`).join(' ')} Nothing else changed.`,
    };
    return;
  }
  if (!codes.length) {
    importMsg = { kind: 'error', html: 'Paste at least one code first. Nothing changed.' };
    return;
  }
  const ok = [],
    bad = [];
  codes.forEach((code, i) => {
    const r = readCode(code, i);
    if (r.why) bad.push(`Code ${i + 1} ${r.why}.`);
    else ok.push(r);
  });
  if (bad.length) {
    importMsg = { kind: 'error', html: `<b>Not added.</b> ${bad.join(' ')} Nothing else changed.` };
    return;
  }
  queue = ok;
  ui.done = { added: 0, replaced: 0, kept: 0 };
  next();
}
function next() {
  while (queue.length) {
    const q = queue[0];
    if (!q.dupDone) {
      const ex = recs.find((r) => P.sameCrawler(r, q.rec));
      if (ex) {
        prompt = { type: 'dup', q, existing: ex };
        return;
      }
      q.dupDone = true;
    }
    const w = Object.keys(q.rec.attacks || {}).find((k) => !q.rec.attacks[k].die);
    if (w) {
      prompt = { type: 'cw', q, weapon: w, cw: { die: '1d6', stat: 'STR', range: 'Melee' } };
      return;
    }
    // The record itself comes from the import op (F2-AC6); the one decoded here was the preview for the prompts
    const op = { type: 'import', codes: [q.code] };
    if (q.replace) op.replace = q.replace;
    // A GM bringing in a saved character of their own (spec U8-AC5): `own` makes it the GM's crawler, not an unowned one
    if (q.charId && isGm()) op.own = true;
    queue.shift();
    // In party mode the answer comes later: the next code waits for it (`waiting`), then next() goes on
    let waiting = false;
    const go = () => {
      if (!waiting) return;
      next();
      render();
    };
    const sent = doOp(
      op,
      (out) => {
        const id = out.result.ids[0];
        (q.cws || []).forEach((w) => doOp(Object.assign({ type: 'customWeapon', cid: id }, w)));
        if (q.replace) ui.done.replaced++;
        else ui.done.added++;
        ui.cur = id;
        res = null;
        if (q.warn) ui.done.warn = (ui.done.warn || []).concat(q.warn);
        // The join screen's import (H5-AC2): the crawler is now this player's own; like a join-screen claim, the
        // Party view stays open with its row current (reading J4)
        if (q.join) {
          pm.joinText = '';
          pm.joinMsg = null;
          ui.tab = 'status';
          toast(`You are ${sname(recs.find((r) => r.id === id) || q.rec)}`);
          if (q.charId) {
            dropCharParam();
            const gone = (r) => r && (r.status === 204 || r.status === 200 || r.status === 404);
            const del = () => PartyApi.call('DELETE', '/api/characters/' + q.charId).catch(() => null);
            del()
              .then((r) => (gone(r) ? r : del()))
              .then((r) => {
                if (gone(r)) return;
                pm.charMsg =
                  'The character is in the game, but it is still listed in your characters. Delete it there so it exists in one game only.';
                render();
              });
          }
        }
        go();
      },
      (e) => {
        if (q.join) pm.joinMsg = { kind: 'error', html: joinRefused(e && e.message) };
        if (q.charId) pm.charMsg = "That character couldn't be brought in. Go back to your characters and try again.";
        go();
      },
    );
    if (pm && sent) {
      waiting = true;
      prompt = { type: 'wait' };
      return;
    }
  }
  prompt = null;
  if (ui.done.join) return; // the join screen says its own result (join-msg) and opens the crawler
  const d = ui.done,
    parts = [];
  if (d.added) parts.push(`Added ${d.added} crawler${d.added === 1 ? '' : 's'}`);
  if (d.replaced) parts.push(`replaced ${d.replaced}`);
  if (d.kept) parts.push(`kept ${d.kept} as ${d.kept === 1 ? 'it was' : 'they were'}`);
  importMsg = { kind: 'ok', html: esc(parts.join(', ') || 'Nothing added') + '.', warn: d.warn || null };
  if (d.added || d.replaced) ui.importText = '';
  saveUi();
}

// ---------------------------------------------------------------- 2 status (B2, B3-AC4, B9, B13, B14-AC2, B19, B20)
function healthHtml(c, d) {
  const slots = [];
  for (let i = 1; i <= 10; i++)
    slots.push(
      `<span class="${i <= d.slotsNow ? 'on' : 'off'}" data-on="${i <= d.slotsNow ? 1 : 0}" data-index="${i}" ${tid('health-slot')}><b>${d.slotValue}</b><i>${i * 10}%</i></span>`,
    );
  const bandWord = c.state.dead ? 'dead' : dying(c) ? 'dying' : d.band;
  return `<div class="h4"><h2>Health Bar</h2></div>
  <div class="hbl"><span><span class="big" ${tid('health-now')}>${d.healthNow}/${d.health}</span> <span class="mut sm">health</span></span><span class="num"><span ${tid('health-slots')}>${d.slotsNow} of 10 slots</span> <span class="band ${d.band}" ${tid('health-band')}>${d.pct}% · ${bandWord}</span></span></div>
  <div class="hb ${d.band}" data-band="${d.band}" role="img" aria-label="Health Bar: ${d.slotsNow} of 10 slots, ${d.healthNow} of ${d.health} health, ${d.pct} percent, ${bandWord}" ${tid('health-bar')}>${slots.join('')}</div>
  <div class="legend"><span><i class="u-bggrn"></i>green 100–70%</span><span><i class="u-bgyel"></i>yellow 60–40%</span><span><i class="u-bghred"></i>red 30–0%</span><span>▨ lost</span></div>`;
}
// Spec V2: the crawler's DCT1 export code, in view at the top of Status (a player sees it only for their own crawler)
function crawlerCodeCard(c, fold) {
  if (pm && !mayAct(c)) return '';
  const code = exportOf(c);
  const body = `<p class="sm mut">Paste this into a game's import box to bring this crawler.</p>${
    code
      ? `<label class="vh" for="cct">Character code</label><textarea class="inp" id="cct" readonly rows="3" ${tid('crawler-code-top')}>${esc(code)}</textarea><div class="row"><button class="btn pri" data-act="code-top-copy" ${tid('crawler-code-top-copy')}>Copy code</button>${ui.codeMsg ? `<span class="sm" role="status">${esc(ui.codeMsg)}</span>` : ''}</div>`
      : `<p class="sm" role="status">${esc(TOO_BIG)}</p>`
  }`;
  if (fold)
    return `<details class="card code-fold" ${tid('crawler-code-fold')} data-cid="${esc(c.id)}"${ui.codeOpen === c.id ? ' open' : ''}><summary>Show character code</summary><div ${tid('crawler-code-card')}>${body}</div></details>`;
  return `<div class="card" ${tid('crawler-code-card')}><div class="h4"><b class="lbl">Character code</b></div>${body}</div>`;
}
// Spec V2-AC5 (GM, 13 Dec 2026): on /tracker/ the crawler code sits in the header beside Saved; a click copies it.
// Header buttons hold <small>, never <span>: the header's .hb class shares the health bar's `.hb span` styles.
function crawlerCodeHeadHtml(c) {
  if (pm) return '';
  const code = exportOf(c);
  const done = ui.headCopied && Date.now() - ui.headCopied < 2000;
  const shown = code ? code.slice(0, 11) + '…' : 'Too big';
  return `<button class="btn hcode" data-act="code-head-copy" title="Click to copy this character's code" ${tid('crawler-code-head')}><small class="num" ${tid('crawler-code-head-value')}>${esc(shown)}</small><small class="hcl">${done ? 'Copied' : 'Copy character code'}</small></button>`;
}
function copyHead(c) {
  const code = exportOf(c);
  if (!code) {
    toast(TOO_BIG);
    return;
  }
  copyText(code, null).then((m) => {
    if (m === 'Copied.') {
      ui.headCopied = Date.now();
      ui.headBlocked = false;
      toast('Character code copied.');
      setTimeout(() => {
        if (ui.headCopied && Date.now() - ui.headCopied >= 2000) {
          ui.headCopied = 0;
          render();
        }
      }, 2100);
      render();
      return;
    }
    ui.headBlocked = true;
    render();
    const el = $('cct');
    if (el) {
      el.focus();
      el.select();
    }
  });
}
// Spec W1-AC3: one button per crawler at the top of Fight; the player's own is marked You
// Spec ZD16: on the Sheet tab (plain) the chips are text, not buttons, so a tap never leaves the player's own sheet
function partyStripHtml(c, plain) {
  const mine = myCrawler();
  return `<div class="party-strip${plain ? ' plain' : ''}" role="group" aria-label="Crawlers in the party" ${tid('party-strip')}>${recs
    .map((r) => {
      const d = P.derive(r);
      const inner = `<span class="ps-n">${esc(sname(r))}</span> ${r.id === mine ? '<span class="ps-you">You</span> ' : ''}<span class="band ${d.band}">${d.pct}%${r.state.dead ? ' · Dead' : dying(r) ? ' · Dying' : ''}</span>`;
      return plain
        ? `<span class="ps-item${r.id === mine ? ' mine' : ''}" data-id="${esc(r.id)}" data-name="${esc(r.id)}" aria-current="${r.id === c.id}" ${tid('party-strip-item')}>${inner}</span>`
        : `<button class="ps-item${r.id === mine ? ' mine' : ''}" data-act="sel" data-id="${esc(r.id)}" data-name="${esc(r.id)}" aria-current="${r.id === c.id}" ${tid('party-strip-item')}>${inner}</button>`;
    })
    .join('')}</div>`;
}
function statusHtml(c) {
  const d = P.derive(c),
    st = c.state,
    mx = d.maxMana;
  const manaDots =
    mx <= 20
      ? `<div class="mana" aria-hidden="true">${Array.from({ length: mx }, (_, i) => `<i class="${i < st.mana ? 'f' : ''}"></i>`).join('')}</div>`
      : '';
  const und = pm ? (mayAct(c) ? [{ label: 'last change' }] : []) : undos[c.id] || [],
    last = und[und.length - 1];
  let h = '';
  if (st.dead)
    h += `<div class="dying" role="status" ${tid('dead-banner')}><h2>Countdown over</h2><p>The Dying countdown reached 0: ${esc(sname(c))} is dead. The DM has the final word; Undo still works.</p></div>`;
  else if (dying(c))
    h += `<div class="dying" role="status" ${tid('dying-banner')}><h2>Dying</h2><div class="cd" ${tid('dying-count')}>${st.dying}</div><p>rounds left · countdown started at CON mod (${sg(d.mods.CON)})</p><div class="u-jc row"><button class="btn gold" data-act="dying-tick" ${tid('dying-tick')}>Clean Up tick<small>&nbsp;countdown −1</small></button></div></div>`;
  const cp = claimedPlayer();
  if (cp) h = partyStripHtml(c) + h;
  h += `<div class="cols st-cols"><div class="col">${healthHtml(c, d)}
  <div class="tiles">
    <div class="tile"><small>Mana</small><b ${tid('mana-now')}>${st.mana}/${mx}</b>${manaDots}</div>
    <div class="tile"><small>Evade</small><b ${tid('evade-value')}>d20 ${sg(d.evadeBonus)}</b><em ${tid('evade-detail')}>DEX ${sg(d.dexMod)} · Dodge ${d.dodge} · buffs ${st.evadeBuff}</em></div>
    <div class="tile"><small>DR</small><b ${tid('dr-value')}>${st.dr}</b><em>every type</em></div>
    <div class="tile wide"><div><small>AI Favor</small><div class="mut sm">Spend on a reroll or an extra action.</div></div><div class="mstp"><button aria-label="AI Favor minus 1" data-act="ai" data-d="-1" ${tid('ai-minus')} ${st.aiFavor <= 0 ? 'disabled' : ''}>−</button><b ${tid('ai-value')}>${st.aiFavor}</b><button aria-label="AI Favor plus 1" data-act="ai" data-d="1" ${tid('ai-plus')}>+</button></div></div>
    ${st.floor >= 2 ? `<div class="tile wide" ${tid('pop-row')}><div><small>Popularity</small><div class="mut sm">Floor 2 and up.</div></div><div class="mstp"><button aria-label="Popularity minus 1" data-act="pop" data-d="-1" ${tid('pop-minus')} ${st.popularity <= 0 ? 'disabled' : ''}>−</button><b ${tid('pop-value')}>${st.popularity}</b><button aria-label="Popularity plus 1" data-act="pop" data-d="1" ${tid('pop-plus')}>+</button></div></div>` : ''}
    <div class="tile wide${d.standing ? ' redb' : ''}"><div><small>Standing modifier</small><div class="sm"><b ${tid('standing-value')} class="u-fi">${d.standing ? sg(d.standing) : 'None'}</b> <span ${tid('standing-detail')}>${d.standingParts.map((p) => esc(sg(p.v) + ' ' + p.t)).join(' · ')}</span>${d.standing ? ' · every d20 roll' : ''}</div></div>${st.standing.v ? `<button class="btn" data-act="standing-clear" ${tid('standing-clear')}>Clear</button>` : `<button class="btn" data-act="tab" data-v="edit">Set</button>`}</div>
  </div>
  ${effectsHtml(c)}
  ${remindersHtml(c)}</div><div class="col">
  ${
    ui.injAsk === c.id
      ? `<div class="card gold" ${tid('injury-prompt')} role="group" aria-label="Injuries after combat"><p><b>Combat is over. Start the injury penalties now?</b> ${esc(
          st.reminders
            .filter((x) => x.pen && !x.on)
            .map((x) => x.t + ' ' + sg(x.pen))
            .join(', '),
        )} on every check.</p><div class="g2"><button class="btn red" data-act="inj-start" ${tid('injury-start')}>Yes, start them</button><button class="btn" data-act="inj-skip" ${tid('injury-skip')}>Not now</button></div></div>`
      : ''
  }
  <div class="card"><div class="h4"><h3>Actions this round</h3><button class="tg" aria-pressed="${!!st.inCombat}" data-act="combat" ${tid('combat-toggle')}>In combat</button></div>
    ${
      cantAct(c)
        ? `<div class="pips" aria-label="Actions locked"><span class="u-op35 pip"></span><span class="u-op35 pip"></span><span class="sm mut">actions locked</span></div><span class="vh" ${tid('action-pips')} data-left="${st.actions}"></span><span class="vh" ${tid('actions-left')}>${st.actions} of ${2 + (st.extraBought ? 1 : 0)} left</span>`
        : `<div class="pips" aria-label="${st.actions} actions left" ${tid('action-pips')} data-left="${st.actions}">${Array.from({ length: Math.max(st.actions, 2 + (st.extraBought ? 1 : 0)) }, (_, i) => `<span class="pip${i < st.actions ? ' f' : ''}"></span>`).join('')}<span class="num" ${tid('actions-left')}>${st.actions} of ${2 + (st.extraBought ? 1 : 0)} left</span></div>`
    }
    <p class="sm mut">${st.inCombat ? 'Rolls, Heal and the first Evade each round spend a pip.' : 'Switch on In combat and rolls spend pips for you.'}</p>
    <div class="g2"><button class="btn" data-act="new-round" ${tid('new-round')}>New round</button><button class="btn col" data-act="extra" ${tid('extra-action')} ${st.aiFavor < 1 || st.extraBought || cantAct(c) ? 'disabled' : ''}>+1 action<small>costs 1 AI Favor, no attack</small></button></div></div>
  <div class="qb">
    <button class="btn red" data-act="open-damage" ${tid('open-damage')}>Take damage</button><button class="btn" data-act="open-heal" ${tid('open-heal')}>Heal</button><button class="btn" data-act="open-rest" ${tid('open-rest')}>Rest</button>
    <button class="btn" data-act="open-evade" ${tid('open-evade')} ${cantAct(c) ? 'disabled' : ''}>Evade<small>d20 ${sg(d.evadeBonus)}</small></button><button class="btn col" data-act="undo" ${tid('undo')} ${last ? '' : 'disabled'}>Undo<small ${tid('undo-label')}>${last ? esc(last.label) : 'nothing yet'}</small></button><button class="btn" data-act="open-roll" ${tid('open-roll')} ${cantAct(c) ? 'disabled' : ''}>Roll…</button>
  </div>
  ${cantAct(c) ? `<div class="card warn" ${tid('cant-act')}><div class="h4"><h3>Can't act</h3></div><p class="sm">A Dying crawler can't roll or spend actions. Heal is self only, so ${esc(sname(c))} can't cast it now. Any healing ends Dying: an amount healed here, an ally's healing, or an item the DM hands out.</p></div>` : ''}
  <div class="h4"><h2>Attacks</h2></div>
  <div class="ls">${c.skills
    .filter((s) => s.kind === 'Attack' || s.kind === 'Spell')
    .map((s) => {
      const heal = s.n === 'Heal';
      const healBlock = heal ? healBlockReason(c) : '';
      return `<div class="li" ${tid('attack-row')} data-name="${esc(s.n)}"><div><b>${esc(s.n)} <span class="mut sm">${s.kind === 'Spell' ? 'spell, ' : ''}rank ${s.rk}</span></b><span class="num sm">${esc(attackText(c, s))}</span><div class="chips">${chipHtml(c, s)}</div>${healBlock ? `<span class="sm mut">${esc(healBlock)}</span>` : ''}</div>
    ${heal ? `<button class="btn gold" data-act="cast-heal" ${tid('status-cast-heal')} ${healBlock ? 'disabled' : ''}>Cast</button>` : `<button class="btn gold" data-act="attack-roll" data-name="${esc(s.n)}" ${tid('attack-roll')} ${cantAct(c) ? 'disabled' : ''}>${s.kind === 'Spell' ? 'Cast' : 'Roll'}</button>`}</div>`;
    })
    .join('')}</div>
  <p class="sm mut">Skills and stat checks: Roll tab. ${c.skills.length} skills, ${c.skills.filter((s) => s.tick).length} ticked.</p>
  </div></div>${cp ? (recs.some((r) => r.state.floor >= 2) ? '<div id="pop-host"></div>' : '') : pm ? crawlerCodeCard(c, true) : ''}`;
  return h;
}
// ---------------------------------------------------------------- the claimed player's Fight tab (spec W2-C)
// Mockup design/player-fight-mockup-v2.html (v3 screens). The GM and /tracker/ keep today's Status (statusHtml).
// Mobs are shown as bands only: the player's fight view (DCCMobStrip.viewOf) never carries slots, DR or Evade.
const MOB_BANDS = { full: 'Unhurt', high: 'Over half', low: 'Half or less', down: 'Down' };
const fui = {
  cid: null, // the crawler the selections below belong to
  sel: null, // the selected attack or spell: { key, what: 'attack' | 'cast', name, title, heal, multi }
  picks: [], // targets in the order picked: { kind: 'mob', letter } | { kind: 'crawler', id }
  item: null, // the Hotlist item id whose target sheet is open
  itemPicks: [],
  result: null, // { text, ok } in the confirm bar's place for a few seconds after an act
  resultT: 0,
  open: null, // the small card's open row: 'fx' | 'rem' | 'ai' | 'standing' | 'round'
  junkAsk: false,
  junkName: '',
  drank: Object.create(null), // crawler id -> the round of its last healing or mana drink (memory only, for the reminder)
  busy: false,
  focus: null, // spec ZF5-AC8: what takes focus after the next render: 'result' | 'back'
  lastKey: '', // the attack or spell last sent, which takes focus back when the result line goes
  scroll: false, // spec ZB5-AC1: bring the target list into view after the next render
};
function fightFor(c) {
  if (!c || fui.cid === c.id) return;
  Object.assign(fui, { cid: c.id, sel: null, picks: [], item: null, itemPicks: [], open: null, junkAsk: false });
}
// The fight as this player may see it (or null): round, step and mobs with bands
function fightView() {
  const st = combatState();
  return typeof DCCMobStrip === 'object' && DCCMobStrip ? DCCMobStrip.viewOf(st.fight) : null;
}
const mobUp = (m) => m.band !== 'down';
// Spec W2-A: an item's "When used" effect in one line: "heal 2d4", "1d4 piercing · area", "blind 1 rd"
function useText(u) {
  if (!u || typeof u !== 'object' || !u.effect) return '';
  const e = u.effect;
  let t = '';
  if (e === 'heal' || e === 'mana') t = e + ' ' + (u.dice || '?');
  else if (e === 'damage') t = (u.dice || '?') + (u.damageType ? ' ' + String(u.damageType).toLowerCase() : '');
  else if (e === 'debuff') {
    const d = FX.find(u.debuff);
    t = String(d ? d.name : u.debuff || 'debuff').toLowerCase() + (u.rounds ? ' ' + u.rounds + ' rd' : '');
  } else return '';
  return t + (u.area ? ' · area' : '') + (u.rank ? ' · rank ' + u.rank : '');
}
// The same effect as a sentence, for the item sheet: "Heals 2d4.", "Deals 1d4 piercing to every target picked."
// X4-AC3: an item's "System AI says" text (player-facing), shown as text under its effect; '' when it has none.
// One item sheet is open at a time (the Gear row whose menu is open, or the Fight tab's item sheet).
function aiSayHtml(it) {
  const t = it && typeof it.aiText === 'string' ? it.aiText : '';
  return t
    ? `<p class="sm ai-say" ${tid('item-aitext')}><span class="ai-say-l">System AI says</span>${esc(t)}</p>`
    : '';
}
function useSentence(u) {
  const area = u.area ? ' to every target picked' : '';
  if (u.effect === 'heal') return `Heals ${u.dice}.`;
  if (u.effect === 'mana') return `Restores ${u.dice} mana.`;
  if (u.effect === 'damage')
    return `Deals ${u.dice}${u.damageType ? ' ' + String(u.damageType).toLowerCase() : ''} damage${area}.`;
  const d = FX.find(u.debuff);
  const r = u.rounds ? ` for ${u.rounds} round${u.rounds === 1 ? '' : 's'}` : '';
  return `Puts ${d ? d.name : u.debuff} on${u.area ? ' every target picked' : ' the target'}${r}.`;
}
const USE_TARGETS_DEFAULT = (e) => (e === 'heal' || e === 'mana' ? 'allies' : 'enemies');
// W2-D AC3: an area damage item hits friend or foe, whatever its target group says
const useTargets = (u) =>
  u && u.effect === 'damage' && u.area ? 'any' : (u && u.targets) || USE_TARGETS_DEFAULT(u && u.effect);
// A drink (decision (5)): a consumable that heals or restores mana; drinking more than one every other round brings
// the rules' sickness, which is a reminder only, never a block. (The item word itself is on the content denylist.)
const isDrink = (it) => it.kind === 'consumable' && !!it.use && (it.use.effect === 'heal' || it.use.effect === 'mana');
// To hit = d20 + rank + stat mod + standing (the Roll tab's numbers, decision (2))
function hitOf(c, rank, stat) {
  return rank + statModOf(c, stat) + P.derive(c).standing;
}
function skillNamed(c, n) {
  const l = String(n || '').toLowerCase();
  return c.skills.find((s) => s.n.toLowerCase() === l) || null;
}
// A Hotlist weapon's roll text: d20 +hit · die + rank die + damage stat mod type
function weaponText(c, it) {
  const w = it.weapon,
    sk = skillNamed(c, w.skill),
    rk = sk ? sk.rk : 0,
    rd = sk ? DCCActions.rankDieOf(sk) : '',
    dm = w.dmgStat ? statModOf(c, w.dmgStat) : null;
  return {
    hit: `d20 ${sg(hitOf(c, rk, w.stat || 'STR'))}`,
    dmg: `${w.die || '?'}${rd ? ' + ' + rd : ''}${dm ? (dm < 0 ? ' ' + M + ' ' + -dm : ' + ' + dm) : ''}${w.type ? ' ' + String(w.type).toLowerCase() : ''}`,
  };
}
// A skill's (attack or spell) roll text, in the mockup's short form
function skillText(c, sk) {
  if (sk.n === 'Heal') return { hit: '', dmg: '+2 slots', mana: 1 };
  const info = P.attackInfo(c, sk);
  if (!info) return { hit: '', dmg: '', mana: 0 };
  const hit = `d20 ${sg(hitOf(c, sk.rk, sk.kind === 'Spell' ? 'INT' : sk.st))}`;
  if (info.kind === 'custom' && info.unset) return { hit, dmg: 'damage not set yet', mana: 0 };
  const rd = DCCActions.rankDieOf(sk),
    dm = info.dmgStat ? statModOf(c, info.dmgStat) : null;
  const dmg = `${info.baseDie}${rd ? ' + ' + rd : ''}${dm ? (dm < 0 ? ' ' + M + ' ' + -dm : ' + ' + dm) : ''}${info.dmgType ? ' ' + String(info.dmgType).toLowerCase() : ''}`;
  return { hit, dmg, mana: info.kind === 'spell' ? info.mana : 0 };
}
// Attacks and spells (AC1): each attack skill, each Hotlist weapon's attack, each Hotlist spell (every spell when not
// In combat). Each entry: { key, what, name, title, sub, heal, multi, mana }
function fightActions(c) {
  const k = kitOf(c),
    inC = !!c.state.inCombat,
    out = [];
  c.skills
    .filter((s) => s.kind === 'Attack')
    .forEach((s) => {
      const t = skillText(c, s);
      out.push({
        key: 'a:' + s.n,
        what: 'attack',
        name: s.n,
        title: s.n,
        sub: [t.hit, t.dmg].filter(Boolean).join(' · '),
        t,
      });
    });
  k.items
    .filter((e) => e.at === 'hot' && e.item.weapon)
    .forEach((e) => {
      const t = weaponText(c, e.item),
        sk = skillNamed(c, e.item.weapon.skill);
      out.push({
        key: 'w:' + e.id,
        what: 'attack',
        name: sk ? sk.n : e.item.weapon.skill,
        title: e.item.name,
        sub: `${t.hit} · ${t.dmg} · swaps in free`,
        t,
        itemId: e.id,
      });
    });
  c.skills
    .filter((s) => s.kind === 'Spell' && (!inC || k.spells.indexOf(s.n) >= 0))
    .forEach((s) => {
      const t = skillText(c, s),
        heal = s.n === 'Heal';
      out.push({
        key: 's:' + s.n,
        what: 'cast',
        name: s.n,
        title: s.n,
        sub: heal ? 'spell · 1 mana · +2 slots · self only' : `spell · ${t.mana} mana · ${t.dmg} · area`,
        t,
        heal,
        multi: !heal,
        mana: heal ? 1 : t.mana,
      });
    });
  return out;
}
// Which targets the selected thing may take (decisions (3), (4), (7)): { mob(letter) → bool, crawler(id) → bool, multi }
function targetRules(c, sel) {
  const v = fightView(),
    mobs = v ? v.mobs : [];
  const liveMob = (l) => mobs.some((m) => m.letter === l && mobUp(m));
  if (sel.heal) return { mob: () => false, crawler: (id) => id === c.id, multi: false };
  if (sel.use) {
    const g = useTargets(sel.use);
    return {
      mob: (l) => (g === 'enemies' || g === 'any') && liveMob(l),
      crawler: (id) =>
        (sel.use.effect !== 'damage' || !!sel.use.area) &&
        (g === 'any' || g === 'allies' || (g === 'self' && id === c.id)),
      multi: !!sel.use.area,
    };
  }
  return { mob: liveMob, crawler: () => false, multi: !!sel.multi };
}
function validTargets(c, sel) {
  const r = targetRules(c, sel),
    v = fightView(),
    out = [];
  (v ? v.mobs : []).forEach((m) => {
    if (r.mob(m.letter)) out.push({ kind: 'mob', letter: m.letter });
  });
  recs.forEach((x) => {
    if (r.crawler(x.id)) out.push({ kind: 'crawler', id: x.id });
  });
  return out;
}
const sameT = (a, b) => a.kind === b.kind && (a.kind === 'mob' ? a.letter === b.letter : a.id === b.id);
function pickToggle(list, t, multi) {
  const has = list.some((x) => sameT(x, t));
  // A single pick behaves as a radio: tapping the picked target again keeps it
  if (has) return multi ? list.filter((x) => !sameT(x, t)) : list;
  return multi ? list.concat([t]).slice(0, 12) : [t];
}
function targetName(t) {
  if (t.kind === 'crawler') {
    const r = recs.find((x) => x.id === t.id);
    return r ? sname(r) : 'a crawler';
  }
  const v = fightView(),
    m = v && v.mobs.find((x) => x.letter === t.letter);
  return m ? m.name : t.letter;
}
// The cost line (AC2, AC4): actions only In combat; mana for a spell
function costText(c, parts) {
  return [c.state.inCombat ? '1 action' : ''].concat(parts).filter(Boolean).join(' · ');
}
function confirmText(c, sel, picks) {
  const n = picks.length;
  const on = n === 1 ? targetName(picks[0]) : String(n);
  const label =
    sel.what === 'attack'
      ? n
        ? 'Attack ' + on
        : 'Pick a target'
      : n
        ? `Cast ${sel.name} on ${on}`
        : sel.multi
          ? `Pick the enemies ${sel.name} hits`
          : 'Pick a target';
  const roll = sel.heal
    ? sel.t.dmg
    : sel.t.hit
      ? `d20 ${sel.t.hit.replace(/^d20 /, '')}, then ${sel.t.dmg}`
      : sel.t.dmg;
  return { label, sub: costText(c, [sel.mana ? sel.mana + ' mana' : '', roll]) };
}
// What came back from an act, in words (AC2): hit or miss, the degree, and each target's result and band
function actText(r, fallback) {
  if (!r || typeof r !== 'object') return fallback;
  if (typeof r.text === 'string' && r.text) return r.text;
  const bits = [];
  const deg = r.degree ? P.degreeLabel(r.degree) || String(r.degree) : '';
  if (r.hit === true || r.hit === false) bits.push((r.hit ? 'Hit' : 'Miss') + (deg ? ' · ' + deg : ''));
  else if (deg) bits.push(deg);
  const list = Array.isArray(r.targets) ? r.targets : Array.isArray(r.results) ? r.results : [];
  list.forEach((t) => {
    if (!t || typeof t !== 'object') return;
    const nm = t.name || targetName(t.letter ? { kind: 'mob', letter: t.letter } : { kind: 'crawler', id: t.id });
    const amt =
      t.damage !== undefined
        ? t.damage + ' damage'
        : t.healed !== undefined
          ? '+' + t.healed + ' healed'
          : t.mana !== undefined
            ? '+' + t.mana + ' mana'
            : t.amount !== undefined
              ? String(t.amount)
              : '';
    const band = t.band && own(MOB_BANDS, t.band) ? MOB_BANDS[t.band] : '';
    bits.push([nm, amt, t.debuff ? String(t.debuff) : '', band].filter(Boolean).join(' '));
  });
  return bits.length ? bits.join(' · ') : fallback;
}
const ACT_REFUSED = {
  no_actions: 'No actions left this round.',
  mana: 'Not enough mana.',
  dying: "A Dying crawler can't do that.",
  forbidden: "That isn't yours to do.",
  not_found: 'That target or item is gone.',
  not_hot: 'Put it on the Hotlist first.',
  cap: 'That is over the limit.',
  no_junk: 'No junk left.',
  undo_late: 'Too late to undo: the fight or a target changed since.',
};
function fightResult(text, ok, canUndo) {
  clearTimeout(fui.resultT);
  fui.result = { text, ok, undo: !!canUndo };
  fui.resultT = setTimeout(() => {
    leaveResult();
    fui.result = null;
    if (ui.tab === 'status') render();
  }, 6000);
}
// The result line is going: focus in it moves back to the fight, not to the page body
function leaveResult() {
  const a = document.activeElement;
  if (a && a.closest && a.closest('[data-testid="fight-result"], [data-testid="fight-undo"]')) fui.focus = 'back';
}
// Sends an act (W2-B AC1) through the normal op path; the result shows in the bar's place and in the feed
function sendAct(c, op, label) {
  fui.busy = true;
  doOp(
    op,
    (out) => {
      fui.busy = false;
      fui.sel = null;
      fui.picks = [];
      fui.item = null;
      fui.itemPicks = [];
      fightResult(actText(out && out.result, label + ': done'), true, true);
      fui.focus = 'result';
    },
    (code) => {
      fui.busy = false;
      fightResult(own(ACT_REFUSED, code) || own(REFUSED, code) || "That can't be done right now.", false);
      fui.focus = 'result';
    },
    true,
  );
}
function fightAct(a, ds) {
  const c = cur();
  if (!c || !a.startsWith('fight-')) return false;
  fightFor(c);
  switch (a) {
    case 'fight-action': {
      const x = fightActions(c).find((y) => y.key === ds.k);
      if (!x || (fui.sel && fui.sel.key === x.key)) {
        fui.sel = null;
        fui.picks = [];
        return true;
      }
      fui.sel = x;
      fui.item = null;
      const valid = validTargets(c, x);
      fui.picks = valid.length === 1 ? valid.slice() : [];
      fui.scroll = true; // spec ZB5-AC1: the target list comes into view after the render
      return true;
    }
    case 'fight-target': {
      const t = ds.kind === 'mob' ? { kind: 'mob', letter: ds.letter } : { kind: 'crawler', id: ds.id };
      if (fui.item) {
        const e = kitOf(c).items.find((x) => x.id === fui.item);
        if (e) fui.itemPicks = pickToggle(fui.itemPicks, t, !!(e.item.use && e.item.use.area));
      } else if (fui.sel) fui.picks = pickToggle(fui.picks, t, targetRules(c, fui.sel).multi);
      return true;
    }
    case 'fight-cancel':
      fui.sel = null;
      fui.picks = [];
      return true;
    case 'fight-confirm': {
      const s = fui.sel;
      if (!s || !fui.picks.length || fui.busy) return true;
      fui.lastKey = s.key;
      const op = {
        type: 'act',
        cid: c.id,
        what: s.what,
        name: s.name,
        targets: fui.picks.map((t) => Object.assign({}, t)),
      };
      sendAct(c, op, s.what === 'attack' ? 'Attack' : 'Cast ' + s.name);
      return true;
    }
    case 'fight-hot': {
      const e = kitOf(c).items.find((x) => x.id === ds.id);
      if (!e) return true;
      if (e.item.weapon) return fightAct('fight-action', { k: 'w:' + e.id });
      fui.sel = null;
      fui.picks = [];
      fui.item = e.id;
      const valid = e.item.use ? validTargets(c, { use: e.item.use }) : [];
      fui.itemPicks =
        valid.length === 1
          ? valid.slice()
          : e.item.use && e.item.use.effect !== 'damage' && useTargets(e.item.use) !== 'enemies'
            ? [{ kind: 'crawler', id: c.id }]
            : [];
      return true;
    }
    case 'fight-item-close':
      fui.item = null;
      fui.itemPicks = [];
      return true;
    case 'fight-item-go': {
      const e = kitOf(c).items.find((x) => x.id === fui.item);
      if (!e || fui.busy) return true;
      const v = fightView();
      if (isDrink(e.item)) fui.drank[c.id] = v ? v.round : 0;
      if (!e.item.use) {
        fui.busy = true;
        doOp(
          { type: 'itemUse', cid: c.id, itemId: e.id },
          () => {
            fui.busy = false;
            fui.item = null;
            fightResult('Used ' + e.item.name, true);
            fui.focus = 'result';
          },
          (code) => {
            fui.busy = false;
            fightResult(own(ACT_REFUSED, code) || own(REFUSED, code) || "That can't be done right now.", false);
            fui.focus = 'result';
          },
          true,
        );
        return true;
      }
      if (!fui.itemPicks.length) return true;
      sendAct(
        c,
        { type: 'act', cid: c.id, what: 'item', itemId: e.id, targets: fui.itemPicks.map((t) => Object.assign({}, t)) },
        'Used ' + e.item.name,
      );
      return true;
    }
    case 'fight-more':
      fui.open = fui.open === ds.k ? null : ds.k;
      return true;
    case 'fight-pack-hand': {
      const e = kitOf(c).items.find((x) => x.id === ds.id);
      if (!e) return true;
      const held = kitOf(c)
        .items.filter((x) => HELD.indexOf(x.at) >= 0)
        .map((x) => x.at);
      const slot = HELD.find((h) => held.indexOf(h) < 0) || 'held1';
      fightKit(c, { type: 'equip', cid: c.id, itemId: e.id, slot }, e.item.name + ' in hand');
      return true;
    }
    case 'fight-hot-add': {
      ui.tab = 'kit';
      saveUi();
      window.scrollTo(0, 0);
      const t = document.querySelector('[data-testid="tab-kit"]'); // focus goes along, not to the page body
      if (t) t.focus({ preventScroll: true });
      return true;
    }
    case 'fight-hot-spell':
      fightKit(c, { type: 'hotSpell', cid: c.id, name: ds.name, on: true }, ds.name + ' on the Hotlist');
      return true;
    case 'fight-pack-hot': {
      const e = kitOf(c).items.find((x) => x.id === ds.id);
      if (e) fightKit(c, { type: 'stow', cid: c.id, itemId: e.id, to: 'hot' }, e.item.name + ' on the Hotlist');
      return true;
    }
    case 'fight-undo':
      // GM 12 Dec 2026: a player may undo their own last attack, cast or item use
      clearTimeout(fui.resultT);
      leaveResult();
      fui.result = null;
      undo();
      return true;
    case 'fight-junk-pull':
      fui.junkAsk = !fui.junkAsk;
      return true;
    case 'fight-junk-go': {
      const name = String(fui.junkName || '')
        .trim()
        .slice(0, 60);
      if (!name) {
        fightResult('Type what you pull out first.', false);
        return true;
      }
      fightKit(c, { type: 'junkPull', cid: c.id, name }, 'Pulled out ' + name, () => {
        fui.junkAsk = false;
        fui.junkName = '';
      });
      return true;
    }
  }
  return false;
}
// Inventory ops (equip, stow, junkPull): the outcome in the result line, refusals in words
function fightKit(c, op, done, ok) {
  doOp(
    op,
    () => {
      if (ok) ok();
      fightResult(done, true);
    },
    (code) => fightResult(own(ACT_REFUSED, code) || kitRefusal(op, code, c), false),
    true,
  );
}
// Spec ZF5-AC2: the health number, Mana, Evade and DR beside it, and the 10-slot bar in the band colours
function fightTop(c, d) {
  const st = c.state;
  const seg = Array.from({ length: 10 }, (_, i) => `<i class="${i < d.slotsNow ? 'on' : ''}"></i>`).join('');
  return `<div class="ft-top" ${tid('fight-top')}><div class="ft-hp"><b ${tid('health-now')}>${d.healthNow}/${d.health}</b> <span>health</span></div><div class="ft-st"><span ${tid('mana-now')}>Mana ${st.mana}/${d.maxMana}</span> · <span ${tid('evade-value')}>Evade d20${sg(d.evadeBonus)}</span> · <span ${tid('dr-value')}>DR ${st.dr}</span></div><div class="ft-hb ${d.band}" role="img" aria-label="Health ${d.slotsNow} of 10 slots, ${d.pct} percent" data-band="${d.band}" ${tid('fight-health-bar')}>${seg}</div></div>`;
}
// Spec ZF5-AC3: what is going on, in plain words, by the fight's step (DCCCombat.STEPS ids). A party member's screen
// says it about them, not "you".
const TURN = {
  declare: ['Mobs are choosing.', 'Your turn is step 4.'],
  react: ['Reactions:', 'you can Evade or Interrupt now.'],
  resolve: ['Mobs hit now.', 'Enter any damage you take.'],
  act: ['Your turn.', 'Pick an attack, then a target.'],
  spent: ['Your actions are used up.', 'Wait for the next round.'],
  cleanup: ['The round is ending.', ''],
};
function turnText(c, v, step) {
  const st = c.state;
  if (c.id !== myCrawler()) {
    if (st.dead) return [`${sname(c)} is dead.`, ''];
    if (dying(c)) return [`${sname(c)} is Dying.`, 'Any healing ends it.'];
    return v ? [v.round === 0 ? 'Surprise!' : step ? step.name : '', ''] : null;
  }
  if (st.dead) return ["You're dead.", 'The DM has the final word.'];
  if (dying(c)) return ["You're Dying.", 'Any healing ends it.'];
  if (!v) return null;
  if (v.round === 0) return ['Surprise!', 'You get one free action.'];
  return (step && TURN[step.id === 'act' && st.actions <= 0 ? 'spent' : step.id]) || null;
}
function fightRound(c, v) {
  const st = c.state;
  if (!v && !st.inCombat) return '';
  const max = 2 + (st.extraBought ? 1 : 0),
    step = v ? DCCCombat.STEPS[v.step - 1] : null;
  const pips = cantAct(c)
    ? `<span class="sm" ${tid('action-pips')} data-left="${st.actions}">actions locked</span>`
    : `<span class="pips" role="img" aria-label="${st.actions} of ${max} actions left" ${tid('action-pips')} data-left="${st.actions}">${Array.from({ length: Math.max(st.actions, max) }, (_, i) => `<span class="pip${i < st.actions ? ' f' : ''}"></span>`).join('')}</span>`;
  const t = turnText(c, v, step);
  return `<div class="ft-round" ${tid('fight-round')}>${t ? `<p class="ft-turn" ${tid('fight-turn')}><b>${esc(t[0])}</b>${t[1] ? ' ' + esc(t[1]) : ''}</p>` : ''}<span class="ft-rn">${v ? `Round ${esc(v.round)}` : 'In combat'}</span><span class="ft-pips">${pips}<span ${tid('actions-left')}>${st.actions} of ${max} actions</span></span></div>`;
}
// Spec X5-AC4, AC5: the Hotlist as its slots: the base ones as plain boxes, the extra ones from worn gear drawn as
// pockets (CSS only: a gold outline with a stitched flap), each naming the item that gives it. The Gear tab's strip
// (named) shows what is in each slot; the Fight tab's is compact, its names in the label.
function hotSlotsHtml(c, pre, named) {
  const slots = DCCKit.hotSlots(c);
  const li = (s) => {
    const x = s.entry,
      pocket = s.source !== 'base',
      what = x ? x.name + (x.type === 'spell' ? ' (spell)' : '') : 'empty',
      say = (pocket ? 'Pocket from ' + s.from : 'Hotlist slot ' + (s.index + 1)) + ': ' + what,
      cls = 'hs' + (pocket ? ' pk' : '') + (x ? ' on' : '') + (x && x.type === 'spell' ? ' sp' : '');
    const body = named
      ? x
        ? `<span class="hsn">${esc(x.name)}</span>`
        : `<span class="hsl" aria-hidden="true">${pocket ? '' : s.index + 1}</span>`
      : '';
    return `<li class="${cls}" ${tid(pre + '-hot-slot')} data-index="${s.index}" data-filled="${!!x}" data-source="${esc(s.source)}" title="${esc(say)}" aria-label="${esc(say)}">${body}</li>`;
  };
  const extra = DCCKit.hotSources(c)
    .filter((s) => s.x > 0)
    .map((s) => `<span class="sm hx" ${tid(pre + '-hot-extra')}>+${s.x} from ${esc(s.name)}</span>`)
    .join('');
  return `<ol class="hslots${named ? '' : ' cmp'}" ${tid(pre + '-hot-slots')} aria-label="Hotlist slots">${slots.map(li).join('')}</ol>${named && extra ? `<div class="hxs">${extra}</div>` : ''}`;
}
function fightHotHtml(c) {
  const hot = kitOf(c).items.filter((e) => e.at === 'hot'),
    n = DCCKit.hotlist(c).length,
    cap = DCCKit.hotlistCap(c),
    inPocket = {};
  DCCKit.hotSlots(c).forEach((s) => {
    if (s.source !== 'base' && s.entry && s.entry.type === 'item') inPocket[s.entry.id] = s.from;
  });
  const card = (e) => {
    const it = e.item,
      sum = it.weapon
        ? (() => {
            const t = weaponText(c, it);
            return t.dmg + ' · swap free';
          })()
        : useText(it.use),
      left = it.uses > 0 && e.left !== undefined ? e.left + '/' + it.uses + ' uses' : '';
    const sub = [e.qty > 1 || it.kind === 'consumable' ? '×' + e.qty : '', left, sum].filter(Boolean).join(' · ');
    const on = fui.item === e.id || (!!fui.sel && fui.sel.itemId === e.id);
    const pk = own(inPocket, e.id);
    return `<button class="ft-it${on ? ' on' : ''}${pk ? ' pk' : ''}" data-act="fight-hot" data-id="${esc(e.id)}" data-name="${esc(e.id)}" aria-pressed="${on}" ${tid('fight-hot-item')}${pk ? ` title="${esc('In a pocket from ' + pk)}"` : ''}><span>${esc(it.name)}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</button>`;
  };
  // Spec ZC3-AC1, ZF5-AC6: out of combat, each Spell skill that is not on the Hotlist says so, with the one-tap button
  // that puts it there; nothing is added by itself. A full Hotlist says where to make room.
  const off =
    !c.state.inCombat && mayAct(c)
      ? c.skills.filter((s) => s.kind === 'Spell' && kitOf(c).spells.indexOf(s.n) < 0)
      : [];
  const note = (t, b) => `<div class="ft-note"><p ${tid('hot-spell-note')}>${t}</p>${b}</div>`;
  const spells = !off.length
    ? ''
    : n >= cap
      ? note('Your Hotlist is full. Make room on the Gear tab.', '')
      : off
          .map((s) =>
            note(
              `${esc(s.n)} isn't on your Hotlist. Add it now: you can't in a fight.`,
              `<button class="btn" data-act="fight-hot-spell" data-name="${esc(s.n)}" ${tid('hot-add-spell')}>Put ${esc(s.n)} on the Hotlist</button>`,
            ),
          )
          .join('');
  // Spec ZF5-AC7: an empty Hotlist says what it is for and opens the Gear tab
  const empty = `<div class="ft-note"><p ${tid('fight-hot-empty')}>${n ? 'No items yet.' : 'Empty.'} Items here are one tap to use.</p><button class="btn" data-act="fight-hot-add" ${tid('fight-hot-add')}>Add items</button></div>`;
  return `<section class="ft-sec" aria-labelledby="fth"><div class="ft-hh"><h2 class="ft-lbl" id="fth">Hotlist · tap to use</h2><span class="sm mut" ${tid('fight-hot-cap')}>Hotlist ${n}/${cap}</span></div>${hotSlotsHtml(c, 'fight', false)}${hot.length ? `<div class="ft-hot">${hot.map(card).join('')}</div>` : empty}${spells}</section>`;
}
function fightActionsHtml(c, d) {
  const ro = cantAct(c);
  // Evade, a check, "I took damage" and "Heal or rest" open today's screens: the fight-action wraps today's button (and testid), so
  // the Roll tab's Evade, the Roll tab and the damage sheet open exactly as from the old Status view
  const plain = (a, k, title, sub, off, cls) =>
    `<div class="ft-actw" data-name="${k}" ${tid('fight-action')}><button class="ft-act${cls || ''}" data-act="${a}" ${tid(a)}${off ? ' disabled' : ''}><span>${title}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</button></div>`;
  const acts = fightActions(c)
    .map((x) => {
      const on = !!fui.sel && fui.sel.key === x.key;
      return `<button class="ft-act atk${on ? ' on' : ''}" data-act="fight-action" data-k="${esc(x.key)}" data-name="${esc(x.key)}" aria-pressed="${on}" ${tid('fight-action')}${ro ? ' disabled' : ''}><span>${esc(x.title)}</span><small>${esc(x.sub)}</small></button>`;
    })
    .join('');
  // Spec ZC3-AC1: in a fight only Hotlist spells can be cast, so say which spells are missing and why
  const off = c.state.inCombat
    ? c.skills
        .filter((s) => s.kind === 'Spell' && kitOf(c).spells.indexOf(s.n) < 0)
        .map(
          (s) =>
            `<p class="sm mut" ${tid('fight-spell-off')}>${esc(s.n)} isn't on your Hotlist, so it can't be cast in a fight. Add it between fights on the Gear tab.</p>`,
        )
        .join('')
    : '';
  return `<section class="ft-sec" aria-labelledby="fta"><h2 class="ft-lbl" id="fta">Attacks and spells</h2><div class="ft-acts">${acts}
  ${plain('open-evade', 'evade', 'Evade', `d20 ${sg(d.evadeBonus)} · first one free`, ro)}
  ${plain('open-roll', 'roll', 'Skill or stat check', 'opens Roll', ro)}</div>
  <div class="ft-duo">${plain('open-damage', 'damage', 'I took damage', '', false, ' dmg')}<button class="ft-act" data-act="open-heal" ${tid('open-heal')}><span>Heal or rest</span></button></div>${off}</section>`;
}
// One enemy or crawler row; a tick button while targeting (AC2), else plain (crawlers keep the W1 strip button)
function tickHtml(t, rule, picked, body, label) {
  const ok = rule;
  return `<button class="ft-tick${picked ? ' on' : ''}" role="checkbox" aria-checked="${picked}" aria-label="${esc(label)}" data-act="fight-target" data-kind="${t.kind}" ${t.kind === 'mob' ? `data-letter="${esc(t.letter)}"` : `data-id="${esc(t.id)}"`} data-name="t-${esc(t.kind === 'mob' ? t.letter : t.id)}" ${tid('fight-target')}${ok ? '' : ' disabled'}><i aria-hidden="true">${picked ? '✓' : ''}</i>${body}</button>`;
}
function bandTag(band) {
  return `<span class="ft-tag b-${band}">${MOB_BANDS[band]}</span>`;
}
function fightEnemiesHtml(c, v, sel, picks) {
  const r = sel ? targetRules(c, sel) : null;
  let h = '';
  if (!v) h = `<p class="sm mut" ${tid('fight-no-fight')}>No fight running</p>`;
  else if (!v.mobs.length) h = '<p class="sm mut">No enemies</p>';
  else
    h = `<ul class="ft-list">${v.mobs
      .map((m) => {
        const band = own(MOB_BANDS, m.band) ? m.band : 'full',
          down = band === 'down';
        const nm = `<b class="ft-L">${esc(m.letter)}</b> ${down ? '<s>' : ''}<span class="ft-n">${esc(m.name)}</span>${down ? '</s>' : ''}`;
        // Spec ZB5-AC1: a mob that is down is not offered as a target
        const body =
          r && !down
            ? tickHtml(
                { kind: 'mob', letter: m.letter },
                r.mob(m.letter),
                picks.some((p) => p.kind === 'mob' && p.letter === m.letter),
                `<span class="ft-rw">${nm}</span>${bandTag(band)}`,
                `${m.letter} ${m.name}, ${MOB_BANDS[band]}`,
              )
            : `<span class="ft-rw">${nm}</span>${bandTag(band)}`;
        // X4-AC4: what the crawler's interface says about this mob (player-facing), shown as text
        const ai =
          typeof m.aiText === 'string' && m.aiText
            ? `<p class="ft-ai" ${tid('enemy-aitext')}>${esc(m.aiText)}</p>`
            : '';
        return `<li class="ft-row${down ? ' down' : ''}${ai ? ' has-ai' : ''}" ${tid('fight-enemy')} data-letter="${esc(m.letter)}" data-band="${band}">${body}${ai}</li>`;
      })
      .join('')}</ul>`;
  const hint =
    sel && v
      ? `<p class="ft-hint">${sel.multi ? `Tap the enemies ${esc(sel.name)} hits` : sel.heal ? 'Heal is self only' : 'Tap the target'}</p>`
      : '';
  return `<section class="card ft-card${r && v && r.mob ? ' tc' : ''}" aria-labelledby="fte" ${tid('fight-enemies')}>${hint}<h3 class="ft-lbl" id="fte">Enemies</h3>${h}</section>`;
}
function fightPartyHtml(c, sel, picks) {
  const r = sel ? targetRules(c, sel) : null,
    mine = myCrawler();
  const rows = recs
    .map((x) => {
      const d = P.derive(x),
        you = x.id === mine;
      const pct = `<span class="band ${d.band}">${d.pct}%${x.state.dead ? ' · Dead' : dying(x) ? ' · Dying' : ''}</span>`;
      const body = r
        ? tickHtml(
            { kind: 'crawler', id: x.id },
            r.crawler(x.id),
            picks.some((p) => p.kind === 'crawler' && p.id === x.id),
            `<span class="ft-rw"><span class="ft-n">${esc(sname(x))}${you ? ' (you)' : ''}</span></span>${pct}`,
            `${sname(x)}${you ? ' (you)' : ''}, ${d.pct}%`,
          )
        : `<button class="ps-item ft-ps${you ? ' mine' : ''}" data-act="sel" data-id="${esc(x.id)}" data-name="${esc(x.id)}" aria-current="${x.id === c.id}" ${tid('party-strip-item')}><span class="ps-n">${esc(sname(x))}</span> ${you ? '<span class="ps-you">You</span> ' : ''}${pct}</button>`;
      return `<li class="ft-row" ${tid('fight-crawler')} data-id="${esc(x.id)}" data-cid="${esc(x.id)}">${body}</li>`;
    })
    .join('');
  return `<section class="card ft-card${r ? ' tc' : ''}" aria-labelledby="ftp"><h3 class="ft-lbl" id="ftp">Party</h3><ul class="ft-list party-strip" role="list" aria-label="Crawlers in the party" ${tid('party-strip')}>${rows}</ul></section>`;
}
function fightComingHtml(c, v) {
  if (!v) return '';
  const mine = [];
  v.mobs.forEach((m) =>
    (m.declared || []).forEach((d) => {
      if ((d.targets || []).indexOf(c.id) < 0) return;
      const bits = [d.name || 'Other'];
      if (d.hit !== null && d.hit !== undefined) bits.push('Evade vs ' + d.hit);
      if (d.type) bits.push(d.type);
      if (d.shape && d.shape !== 'single') bits.push(d.shape);
      mine.push(`${m.letter} ${m.name}, ${bits.join(', ')}`);
    }),
  );
  if (!mine.length) return '';
  return `<div class="card ft-inc" role="status" ${tid('fight-coming')}><b>Coming at you:</b> ${mine.map(esc).join('; ')}</div>`;
}
function fightMoreHtml(c, d) {
  const st = c.state,
    fxN = (st.effects || []).length,
    remN = st.reminders.length;
  const row = (k, label, val, valTid) =>
    `<button class="ft-mrow" data-act="fight-more" data-k="${k}" data-name="more-${k}" aria-expanded="${fui.open === k}" ${tid('fight-more')}><span>${label}</span><span class="ft-v"${valTid ? ' ' + tid(valTid) : ''}>${val}</span></button>`;
  const panel = (k, body) =>
    fui.open === k ? `<div class="ft-open" ${tid('fight-more-panel')} data-k="${k}">${body}</div>` : '';
  const aiBody = `<div class="tile wide"><div><small>AI Favor</small><div class="mut sm">Spend on a reroll or an extra action.</div></div><div class="mstp"><button aria-label="AI Favor minus 1" data-act="ai" data-d="-1" ${tid('ai-minus')} ${st.aiFavor <= 0 ? 'disabled' : ''}>−</button><b>${st.aiFavor}</b><button aria-label="AI Favor plus 1" data-act="ai" data-d="1" ${tid('ai-plus')}>+</button></div></div>`;
  const standBody = `<div class="tile wide${d.standing ? ' redb' : ''}"><div><small>Standing modifier</small><div class="sm"><b ${tid('standing-value')} class="u-fi">${d.standing ? sg(d.standing) : 'None'}</b> <span ${tid('standing-detail')}>${d.standingParts.map((p) => esc(sg(p.v) + ' ' + p.t)).join(' · ')}</span>${d.standing ? ' · every d20 roll' : ''}</div></div>${st.standing.v ? `<button class="btn" data-act="standing-clear" ${tid('standing-clear')}>Clear</button>` : `<button class="btn" data-act="tab" data-v="edit">Set</button>`}</div>`;
  const und = mayAct(c) ? [{ label: 'last change' }] : [],
    last = und[und.length - 1];
  const roundBody = `<div class="h4"><h3>Actions this round</h3><button class="tg" aria-pressed="${!!st.inCombat}" data-act="combat" ${tid('combat-toggle')}>In combat</button></div>
  <div class="g2"><button class="btn" data-act="new-round" ${tid('new-round')}>New round</button><button class="btn col" data-act="extra" ${tid('extra-action')} ${st.aiFavor < 1 || st.extraBought || cantAct(c) ? 'disabled' : ''}>+1 action<small>costs 1 AI Favor, no attack</small></button></div>
  <div class="qb"><button class="btn" data-act="open-rest" ${tid('open-rest')}>Rest</button><button class="btn col" data-act="undo" ${tid('undo')} ${last ? '' : 'disabled'}>Undo<small ${tid('undo-label')}>${last ? esc(last.label) : 'nothing yet'}</small></button></div>
  <p class="sm mut">Undo takes back your last change, an attack, cast or item use included, while nothing it touched has changed since.</p>`;
  return `<section class="card ft-card ft-more" aria-label="Debuffs, reminders, AI Favor and standing">
  ${row('fx', 'Debuffs', fxN ? esc((st.effects || []).map(fxName).join(', ')) : '<span class="ft-tag none">none</span>', 'fight-debuffs')}${panel('fx', effectsHtml(c))}
  ${row('rem', 'Reminders', remN ? String(remN) : '<span class="ft-tag none">none</span>')}${panel('rem', remindersHtml(c))}
  ${row('ai', 'AI Favor', String(st.aiFavor), 'ai-value')}${panel('ai', aiBody)}
  ${row('standing', 'Standing', d.standing ? sg(d.standing) : 'None')}${panel('standing', standBody)}
  ${row('round', st.inCombat ? 'Round · in combat' : 'Round', '')}${panel('round', roundBody)}
  </section>`;
}
function fightInventoryHtml(c) {
  const k = kitOf(c),
    inC = !!c.state.inCombat,
    hot = DCCKit.hotlist(c),
    cap = DCCKit.hotlistCap(c),
    full = hot.length >= cap,
    nItems = hot.filter((x) => x.type === 'item').length;
  const held = (s) => k.items.find((e) => e.at === s);
  const h1 = held('held1'),
    h2 = held('held2');
  const cost = inC ? '<small>1 action</small>' : '';
  const pack = k.items.filter((e) => e.at === 'pack');
  const rows = pack
    .map((e) => {
      const it = e.item,
        canHand = HELD.indexOf(it.slot) >= 0,
        sum = [capWord(it.kind), it.weapon ? weaponText(c, it).dmg : useText(it.use), bandName(it)]
          .filter(Boolean)
          .join(' · ');
      return `<div class="ft-iv" ${tid('fight-pack-item')} data-id="${esc(e.id)}"><div><b>${esc(it.name)}${e.qty > 1 ? ' ×' + e.qty : ''}</b><small>${esc(sum)}</small></div><div class="ft-bb">${canHand ? `<button class="ft-sb" data-act="fight-pack-hand" data-id="${esc(e.id)}" data-name="hand-${esc(e.id)}" ${tid('fight-pack-hand')}>To hand${cost}<span class="vh">: ${esc(it.name)}</span></button>` : ''}<button class="ft-sb" data-act="fight-pack-hot" data-id="${esc(e.id)}" data-name="hot-${esc(e.id)}" ${tid('fight-pack-hot')}${full ? ' disabled' : ''}>Hotlist${cost}<span class="vh">: ${esc(it.name)}</span></button></div></div>`;
    })
    .join('');
  const junk = `<div class="ft-iv" ${tid('fight-junk')}><div><b>Junk</b><small>spend 1 point to pull out a household item</small></div><div class="ft-bb"><button class="ft-sb" data-act="fight-junk-pull" aria-expanded="${fui.junkAsk}" ${tid('fight-junk-pull')}${k.junk < 1 ? ' disabled' : ''}>Pull out<small>1 pt${inC ? ' · 1 action' : ''}</small></button></div>${
    fui.junkAsk
      ? `<div class="ft-junk"><label for="fjn">What do you pull out?</label><div class="row"><input class="inp" id="fjn" maxlength="60" autocomplete="off" data-fight="junkName" value="${esc(fui.junkName)}" placeholder="e.g. Frying pan" ${tid('fight-junk-name')}><button class="btn gold" data-act="fight-junk-go" ${tid('fight-junk-go')}>Pull it out</button></div></div>`
      : ''
  }</div>`;
  return `<section class="ft-sec" aria-labelledby="fti"><h2 class="ft-lbl" id="fti">Inventory</h2>
  <div class="ft-hands" ${tid('fight-hands')}><span>Hand 1: <b>${esc(h1 ? h1.item.name : 'Fists')}</b></span><span>Hand 2: <b>${esc(h2 ? h2.item.name : 'empty')}</b></span><span>Hotlist ${hot.length}/${cap} · ${nItems} item${nItems === 1 ? '' : 's'}, ${hot.length - nItems} spell${hot.length - nItems === 1 ? '' : 's'}</span><span>Gold <b>${k.gold}</b></span><span>Junk <b>${k.junk}</b></span></div>
  <div class="ft-inv">${rows}${junk}</div>
  <p class="sm mut">${inC ? 'In a fight, Retrieve (pack to hand or Hotlist) costs 1 action; a Hotlist weapon swaps in free with an Attack.' : 'Out of combat moving gear is free.'} Worn gear is on the Gear tab.</p></section>`;
}
function fightBarHtml(c) {
  if (fui.item) return ''; // the item sheet is over the page and shows the result itself
  if (fui.result && !fui.sel)
    return fui.result.undo
      ? `<div class="ft-bar res ft-hasundo"><p class="ft-rt" role="status" tabindex="-1" ${tid('fight-result')}>${esc(fui.result.text)}</p><button class="btn ft-undo" data-act="fight-undo" ${tid('fight-undo')}>Undo</button></div>`
      : `<div class="ft-bar res${fui.result.ok ? '' : ' bad'}" role="status" tabindex="-1" ${tid('fight-result')}>${esc(fui.result.text)}</div>`;
  if (!fui.sel) return '';
  const t = confirmText(c, fui.sel, fui.picks);
  return `<div class="ft-bar" role="group" aria-label="Confirm" ${tid('fight-bar')}>${fui.result ? `<p class="ft-res${fui.result.ok ? '' : ' bad'}" role="status" tabindex="-1" ${tid('fight-result')}>${esc(fui.result.text)}</p>` : ''}<button class="btn" data-act="fight-cancel" ${tid('fight-cancel')}>Cancel</button><button class="btn gold ft-go" data-act="fight-confirm" ${tid('fight-confirm')}${fui.picks.length && !fui.busy ? '' : ' disabled'}><span>${esc(t.label)}</span><small>${esc(t.sub)}</small></button></div>`;
}
function fightHtml(c) {
  fightFor(c);
  const d = P.derive(c),
    st = c.state,
    v = fightView();
  if (fui.sel && !fightActions(c).some((x) => x.key === fui.sel.key)) {
    fui.sel = null;
    fui.picks = [];
  }
  if (fui.sel) {
    const r = targetRules(c, fui.sel);
    fui.picks = fui.picks.filter((t) => (t.kind === 'mob' ? r.mob(t.letter) : r.crawler(t.id)));
  }
  let h = claimedPlayer() ? levelBannerHtml(c) : '';
  if (st.dead)
    h += `<div class="dying" role="status" ${tid('dead-banner')}><h2>Countdown over</h2><p>The Dying countdown reached 0: ${esc(sname(c))} is dead. The DM has the final word.</p></div>`;
  else if (dying(c))
    h += `<div class="dying" role="status" ${tid('dying-banner')}><h2>Dying</h2><div class="cd" ${tid('dying-count')}>${st.dying}</div><p>rounds left · countdown started at CON mod (${sg(d.mods.CON)})</p><div class="u-jc row"><button class="btn gold" data-act="dying-tick" ${tid('dying-tick')}>Clean Up tick<small>&nbsp;countdown −1</small></button></div></div>`;
  // Spec ZA5-AC1: under 600 px the parts run in one column in this order (tracker.css, .ft-o-*): health card, attacks
  // and spells, Hotlist, enemies, party, the other rows, inventory. Wider, the Hotlist sits above two columns.
  const o = (k, x) => (x ? `<div class="ft-o ft-o-${k}">${x}</div>` : '');
  h += o('hp', fightTop(c, d) + fightRound(c, v)) + o('hot', fightHotHtml(c));
  if (cantAct(c))
    h += o(
      'hp',
      `<div class="card warn" ${tid('cant-act')}><p class="sm">A Dying crawler can't roll or spend actions. Any healing ends Dying: an ally's healing, or an item.</p></div>`,
    );
  h += `<div class="ft-two"><div class="ft-left">${o('acts', fightActionsHtml(c, d))}</div><div class="ft-side">${o('foe', fightComingHtml(c, v))}${o('foe', fightEnemiesHtml(c, v, fui.sel, fui.picks))}${o('party', fightPartyHtml(c, fui.sel, fui.picks))}${o('more', fightMoreHtml(c, d))}</div></div>`;
  h += o('inv', fightInventoryHtml(c));
  h += recs.some((r) => r.state.floor >= 2) ? '<div id="pop-host"></div>' : '';
  h += `<div class="ft-barhost">${fightBarHtml(c)}</div>`;
  return `<div class="ft${fui.sel ? ' tgt' : ''}" ${tid('fight-view')}>${h}</div>`;
}
// The Hotlist item's target sheet (AC3): groups You, Party, Enemies as use.targets allows; "Used it" without a use
function fightItemSheetHtml(c) {
  const e = kitOf(c).items.find((x) => x.id === fui.item);
  if (!e) {
    fui.item = null;
    return '';
  }
  const it = e.item,
    u = it.use,
    v = fightView(),
    inC = !!c.state.inCombat,
    mine = myCrawler();
  const left =
    it.kind === 'consumable' || it.kind === 'scroll' ? e.qty : it.uses > 0 && e.left !== undefined ? e.left : e.qty;
  const cost = [inC ? '1 action' : '', `1 of ${left} left`].filter(Boolean).join(' and ');
  let body = '';
  if (!u) {
    // X4-AC3: the item's "System AI says" text under its effect
    body = `<p class="sm">${esc(it.description || 'No effect is set on this item: use it and tell the DM what happens.')}</p>${aiSayHtml(it)}<p class="sm mut">Uses ${esc(cost)}.</p>`;
  } else {
    const r = targetRules(c, { use: u }),
      g = useTargets(u),
      multi = !!u.area;
    const tick = (t, label, tag, ok) => {
      const on = fui.itemPicks.some((p) => sameT(p, t));
      return `<button class="ft-tg${on ? ' on' : ''}" role="${multi ? 'checkbox' : 'radio'}" aria-checked="${on}" data-act="fight-target" data-kind="${t.kind}" ${t.kind === 'mob' ? `data-letter="${esc(t.letter)}"` : `data-id="${esc(t.id)}"`} data-name="i-${esc(t.kind === 'mob' ? t.letter : t.id)}" ${tid('fight-target')}${ok ? '' : ' disabled'}><i aria-hidden="true">${on ? (multi ? '✓' : '●') : ''}</i><span class="ft-n">${label}</span>${tag}</button>`;
    };
    const pct = (x) => {
      const d = P.derive(x);
      return `<span class="band ${d.band}">${d.pct}%</span>`;
    };
    const me = recs.find((x) => x.id === c.id);
    const others = recs.filter((x) => x.id !== c.id);
    const grp = (label, inner) =>
      `<div class="ft-grp" role="${multi ? 'group' : 'radiogroup'}" aria-label="${label}"><span class="ft-lbl">${label}</span>${inner}</div>`;
    if (g !== 'enemies' && me)
      body += grp(
        'You',
        tick(
          { kind: 'crawler', id: me.id },
          esc(sname(me)) + (me.id === mine ? ' (you)' : ''),
          pct(me),
          r.crawler(me.id),
        ),
      );
    if ((g === 'allies' || g === 'any') && others.length)
      body += grp(
        'Party',
        others.map((x) => tick({ kind: 'crawler', id: x.id }, esc(sname(x)), pct(x), r.crawler(x.id))).join(''),
      );
    if (g === 'enemies' || g === 'any')
      body += grp(
        'Enemies',
        v && v.mobs.some(mobUp)
          ? v.mobs
              .filter(mobUp)
              .map((m) => {
                const band = own(MOB_BANDS, m.band) ? m.band : 'full';
                return tick(
                  { kind: 'mob', letter: m.letter },
                  `<b class="ft-L">${esc(m.letter)}</b> ${esc(m.name)}`,
                  bandTag(band),
                  r.mob(m.letter),
                );
              })
              .join('')
          : `<p class="sm mut" ${tid('fight-no-fight')}>No fight running</p>`,
      );
    body = `<p class="sm" ${tid('fight-item-what')}>${esc(useSentence(u))} Uses ${esc(cost)}.</p>${aiSayHtml(it)}${body}`;
  }
  const v0 = v ? v.round : 0;
  const sick =
    isDrink(it) && own(fui.drank, c.id) !== undefined && v0 - fui.drank[c.id] <= 1
      ? `<p class="msg" role="note" ${tid('fight-sickness')}>Sickness reminder: more than one healing drink every other round brings sickness by the rules. The DM says what it does.</p>`
      : '';
  const n = fui.itemPicks.length;
  const go = !u ? 'Used it' : n === 1 ? 'Use on ' + targetName(fui.itemPicks[0]) : n ? 'Use on ' + n : 'Pick a target';
  const q =
    u && (useTargets(u) === 'allies' || useTargets(u) === 'self') && isDrink(it)
      ? 'who drinks it?'
      : u
        ? 'who is it for?'
        : 'use it';
  return `<div class="ov" data-act="ov-fight"><div class="sh ft-sheet" role="dialog" aria-modal="true" aria-labelledby="fish" ${tid('fight-item-sheet')}><div class="ah"><h2 id="fish">${esc(it.name)} · ${esc(q)}</h2><button class="btn" data-act="fight-item-close" ${tid('fight-item-close')} aria-label="Close">✕</button></div><div class="pc">${body}${sick}${fui.result ? `<p class="ft-res${fui.result.ok ? '' : ' bad'}" role="status" tabindex="-1" ${tid('fight-result')}>${esc(fui.result.text)}</p>` : ''}<div class="ft-btns"><button class="btn" data-act="fight-item-close" ${tid('fight-item-cancel')}>Cancel</button><button class="btn gold ft-go" data-act="fight-item-go" ${tid(u ? 'fight-item-go' : 'fight-item-used')}${!u || n ? '' : ' disabled'}>${esc(go)}</button></div></div></div></div>`;
}
// ---------------------------------------------------------------- debuffs (spec P1, P2; docs/TRACKER-UI.md "Status additions")
const fxName = (e) => (e.id === 'custom' ? e.text : (FX.find(e.id) || { name: e.id }).name);
function effectsHtml(c) {
  const st = c.state,
    list = st.effects || [],
    f = ui.fx;
  const chip = (e, i) => {
    const d = FX.find(e.id),
      bits = [];
    if (e.stacks > 1) bits.push('×' + e.stacks);
    if (e.rounds !== null && e.rounds !== undefined) bits.push(e.rounds + (e.rounds === 1 ? ' round' : ' rounds'));
    const dmg =
      d && d.dmg
        ? `<span class="ch rm" ${tid('effect-dmg')}>${esc(d.dmg)} + ${st.floor}${d.type ? ' ' + esc(d.type) : ''} each round${e.stacks > 1 ? ', ×' + e.stacks : ''}</span>`
        : '';
    return `<div class="li fx" ${tid('effect')} data-id="${esc(e.id)}" data-index="${i}" data-name="fx-${i}"><div><b>${esc(fxName(e))}${bits.length ? ` <span class="ch ai">${bits.join(' · ')}</span>` : ''}</b>${d && d.text ? `<span class="sm mut">${esc(d.text)}</span>` : e.id === 'custom' ? '<span class="sm mut">Custom debuff: the DM says what it does.</span>' : ''}${dmg ? `<div class="chips">${dmg}</div>` : ''}</div><button class="btn" aria-label="Remove ${esc(fxName(e))}" data-act="fx-remove" data-i="${i}" ${tid('effect-remove')}>✕</button></div>`;
  };
  const kind = FX.find(f.kind),
    custom = f.kind === 'custom';
  const dflt = custom ? 'until removed' : kind && kind.rounds ? 'default ' + kind.rounds : '';
  const timed = custom || (kind && (kind.until === 'rounds' || kind.until === 'hit'));
  return `<div class="card fx-card"><div class="h4"><h3>Debuffs</h3><button class="btn gold" data-act="clean-up" ${tid('clean-up')} ${st.dead ? 'disabled' : ''}>Clean Up</button></div>
  ${FX.noHeal(list) ? `<p class="msg" ${tid('no-heal')}>The Taint: no healing</p>` : ''}
  <div class="ls" ${tid('effects')}>${list.length ? list.map(chip).join('') : `<p class="sm mut" ${tid('effects-empty')}>No debuffs</p>`}</div>
  <div class="g2"><div class="fld"><label for="fxk">Debuff</label><select class="inp" id="fxk" data-live="fx.kind" ${tid('effect-add-kind')}>${FX.CATALOGUE.map((d) => `<option value="${d.id}"${f.kind === d.id ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}<option value="custom"${custom ? ' selected' : ''}>Custom…</option></select></div>
  <div class="fld"><label for="fxr">Rounds (optional)</label><input class="inp" id="fxr" type="number" min="1" max="99" inputmode="numeric" data-live="fx.rounds" ${tid('effect-add-rounds')} value="${esc(f.rounds)}" placeholder="${esc(timed ? dflt : 'not timed')}"></div></div>
  ${custom ? `<div class="fld"><label for="fxt">Custom debuff</label><input class="inp" id="fxt" data-live="fx.text" ${tid('effect-add-text')} value="${esc(f.text)}" maxlength="40" placeholder="e.g. Covered in glue"></div>` : ''}
  ${kind && kind.reminder ? '<p class="sm mut">Goes under Reminders with its penalty on.</p>' : ''}
  <button class="btn" data-act="fx-add" ${tid('effect-add')}>Add debuff</button>
  <p class="sm mut">Clean Up runs the end of a round: debuff damage (die + Floor, no DR), timers, Dying −1, and a new round in combat.</p></div>`;
}
function addEffect(c) {
  const f = ui.fx,
    d = FX.find(f.kind);
  const op = { type: 'effectAdd', cid: c.id, effect: f.kind };
  if (f.kind === 'custom') {
    const t = String(f.text).trim().slice(0, 40);
    if (!t) {
      toast('Type the custom debuff first.');
      return;
    }
    op.text = t;
  } else if (!d) return;
  const n = String(f.rounds).trim() === '' ? null : toInt(f.rounds, null);
  if (n !== null && !(d && d.reminder)) op.rounds = clamp(n, 1, 99);
  doOp(op, () => {
    ui.fx.text = '';
    ui.fx.rounds = '';
    toast('Debuff added: ' + (d ? d.name : op.text) + (d && d.also ? ' (and ' + FX.find(d.also).name + ')' : ''));
  });
}
// What Clean Up did (P2-AC2): each hit, each save from the brink, each debuff that ended
function cleanUpText(r, before, after) {
  const parts = [];
  if (before && dying(before) && after && after.state.dying !== before.state.dying)
    parts.push(`Dying countdown ${before.state.dying} → ${after.state.dying}`);
  (r.hits || []).forEach((h) => {
    if (h.saved) parts.push(`Saved from the brink: ${h.name} ends`);
    else if (before && dying(before)) parts.push(`${h.name} ${h.total}: Dying countdown −1`);
    else parts.push(`${h.name} ${h.total} → ${h.slotsNow}/10 slots`);
  });
  (r.ended || []).forEach((n) => parts.push(n + ' ends'));
  return parts.length ? parts.join(' · ') : 'Clean Up: nothing to take';
}
function remindersHtml(c) {
  const st = c.state;
  const opts = [
    'Minor Injury',
    'Major Injury',
    'Long-Term Minor Injury',
    'Long-Term Major Injury',
    'Fatigued',
    'Held',
    'Other…',
  ];
  return `<div class="card rem-card"><div class="h4"><h3>Reminders</h3><span class="sm mut">${st.untried.length ? 'Tried untrained: ' + esc(st.untried.join(', ')) : ''}</span></div>
  <div class="ls" ${tid('reminders')}>${st.reminders.length ? st.reminders.map((r, i) => `<div class="li" ${tid('reminder')} data-name="${esc(r.t)}"><div><b>${esc(r.t)}</b>${r.pen ? `<span class="sm mut">${sg(r.pen)} on checks${r.on ? '' : ' (not yet: after combat)'}</span>` : ''}</div><div class="row">${r.pen ? `<button class="btn" aria-pressed="${r.on}" data-act="rem-toggle" data-i="${i}" ${tid('reminder-toggle')}>${r.on ? 'Penalty on' : 'Start penalty'}</button>` : ''}<button class="btn" aria-label="Clear ${esc(r.t)}" data-act="rem-clear" data-i="${i}" ${tid('reminder-clear')}>✕</button></div></div>`).join('') : '<p class="sm mut">None. Injuries, Held and other notes go here; the app reminds and never blocks.</p>'}</div>
  <div class="g2"><label class="vh" for="rk">Reminder</label><select class="inp" id="rk" data-live="rem.kind" ${tid('reminder-add-kind')}>${opts.map((o) => `<option${ui.rem.kind === o ? ' selected' : ''}>${o}</option>`).join('')}</select>
  <button class="btn" data-act="rem-add" ${tid('reminder-add')}>Add reminder</button></div>
  ${ui.rem.kind === 'Other…' ? `<label class="vh" for="rt">Reminder text</label><input class="inp" id="rt" data-live="rem.text" ${tid('reminder-add-text')} value="${esc(ui.rem.text)}" maxlength="120" placeholder="e.g. Advantage on next attack vs that mob">` : ''}</div>`;
}
function healBlockReason(c) {
  if (cantAct(c)) return "Heal is self only: a Dying crawler can't cast it.";
  if (c.state.mana < 1) return `Needs 1 mana. ${sname(c)} has 0 of ${P.derive(c).maxMana}.`;
  return '';
}
// Heal [02 §4]: 1 mana, self only, 2 slots, Interrupt; no roll, no tick (mockup Q11). The op is a `roll` of the spell Heal.
function castHeal() {
  const c = cur();
  if (!c) return;
  const why = healBlockReason(c);
  if (why) {
    toast(why);
    return;
  }
  doOp(
    {
      type: 'roll',
      cid: c.id,
      kind: 'spell',
      name: 'Heal',
      untrained: false,
      adv: false,
      dis: false,
      mod: 0,
      target: null,
    },
    (out) => {
      const r = cur();
      if (!r) return;
      const d = P.derive(r);
      ui.healMsg = `Cast Heal: −1 mana, +2 slots → ${d.slotsNow}/10 · ${r.state.mana}/${d.maxMana} mana`;
      toast(ui.healMsg + (out.result.note ? ' · ' + out.result.note : ''));
    },
  );
}

// ---------------------------------------------------------------- 3 roll (B5-B9, B13, B14, B16, B18)
function rollOptions(c) {
  const k = rs.kind;
  if (k === 'attack') return c.skills.filter((s) => s.kind === 'Attack').map((s) => ({ name: s.n, sk: s }));
  if (k === 'spell')
    return c.skills.filter((s) => s.kind === 'Spell' && s.n !== 'Heal').map((s) => ({ name: s.n, sk: s }));
  if (k === 'skill')
    return c.skills.filter((s) => s.kind === 'Utility' || s.kind === 'Passive').map((s) => ({ name: s.n, sk: s }));
  if (k === 'stat') return R.STATS.map((t) => ({ name: t, label: R.STAT_NAMES[t] + ' check' }));
  return [{ name: 'Evade', label: 'Evade' }];
}
function untrainedList(c) {
  const have = new Set(c.skills.map((s) => s.n.toLowerCase()));
  const animal = c.identity.animal;
  const ok = (n) => !have.has(n.toLowerCase()) && (animal || R.ANIMAL_ONLY.indexOf(n) < 0);
  if (rs.kind === 'attack') return R.SKILL_NAMES.filter((n) => R.SKILLS[n][3] && ok(n));
  if (rs.kind === 'skill') return R.SKILL_NAMES.filter((n) => !R.SKILLS[n][3] && ok(n));
  if (rs.kind === 'spell') return R.SPELL_NAMES.filter(ok);
  return [];
}
// The thing about to be rolled, with every number the roll needs
function subject(c) {
  const d = P.derive(c),
    k = rs.kind;
  const opts = rollOptions(c);
  if (rs.untr && (k === 'attack' || k === 'skill' || k === 'spell')) {
    const n = rs.untr;
    if (k === 'spell')
      return {
        kind: k,
        name: n,
        title: n,
        untrained: true,
        blocked: "Spells can't be used untrained (a scroll still works: ask the DM).",
      };
    const b = own(R.SKILLS, n);
    if (!b) return null;
    if (b[1] === 'Passive' || b[0] === '—')
      return { kind: k, name: n, title: n, untrained: true, blocked: "Passive skills can't be used untrained." };
    const sm = statModOf(c, b[0]);
    return {
      kind: k,
      name: n,
      title: n + ' (untrained)',
      untrained: true,
      statKey: b[0],
      statMod: sm,
      rank: 0,
      isAttack: k === 'attack',
      terms: [[sm, b[0]]],
    };
  }
  let o = opts.find((x) => x.name === rs.name) || opts[0];
  if (!o) return null;
  if (k === 'stat') {
    const sm = statModOf(c, o.name);
    return {
      kind: k,
      name: o.name,
      title: R.STAT_NAMES[o.name] + ' check',
      statKey: o.name,
      statMod: sm,
      rank: 0,
      terms: [[sm, o.name]],
    };
  }
  if (k === 'evade')
    return {
      kind: k,
      name: 'Evade',
      title: 'Evade',
      statMod: d.evadeBonus,
      rank: 0,
      terms: [
        [d.dexMod, 'DEX'],
        [d.dodge, 'Dodge'],
        [c.state.evadeBuff, 'buffs'],
      ],
    };
  const sk = o.sk,
    info = P.attackInfo(c, sk);
  const stKey = sk.kind === 'Spell' ? 'INT' : sk.st;
  const sm = statModOf(c, stKey);
  // A skill at Rank 0 has no ranks: it is untrained [01 §3] (review R-B6)
  if (sk.rk === 0) {
    if (sk.kind === 'Spell')
      return {
        kind: k,
        name: sk.n,
        title: sk.n,
        sk,
        untrained: true,
        blocked: "Rank 0: spells can't be used untrained (a scroll still works: ask the DM).",
      };
    if (sk.kind === 'Passive' || R.STATS.indexOf(stKey) < 0)
      return {
        kind: k,
        name: sk.n,
        title: sk.n,
        sk,
        untrained: true,
        blocked: "Rank 0: Passive skills can't be used untrained.",
      };
    return {
      kind: k,
      name: sk.n,
      title: sk.n + ' (untrained, rank 0)',
      sk,
      info,
      untrained: true,
      statKey: stKey,
      statMod: sm,
      rank: 0,
      isAttack: k === 'attack',
      terms: [[sm, stKey]],
    };
  }
  const out = {
    kind: k,
    name: sk.n,
    title: sk.n,
    sk,
    info,
    statKey: stKey,
    statMod: sm,
    rank: sk.rk,
    isAttack: k === 'attack' || k === 'spell',
    terms: [
      [sk.rk, 'rank'],
      [sm, R.STATS.indexOf(stKey) >= 0 ? stKey : ''],
    ],
  };
  if (k === 'spell' && info) {
    out.mana = info.mana;
    out.isSpell = true;
    if (c.state.mana < info.mana)
      out.blocked = `Needs ${info.mana} mana. ${sname(c)} has ${c.state.mana} of ${d.maxMana}.`;
  }
  return out;
}
function rollHtml(c) {
  const d = P.derive(c);
  const sj = subject(c);
  let setup = `<div class="panel-h"><h2>Roll</h2><span class="sv">${esc(sname(c))} · ${c.state.actions} action${c.state.actions === 1 ? '' : 's'} left</span></div>`;
  const K = [
    ['attack', 'Attack'],
    ['spell', 'Spell'],
    ['skill', 'Skill'],
    ['stat', 'Stat'],
    ['evade', 'Evade'],
  ];
  setup += `<div class="seg" role="group" aria-label="What to roll">${K.map(([k, l]) => `<button aria-pressed="${rs.kind === k}" data-act="roll-kind" data-v="${k}" ${tid('roll-kind-' + k)}>${l}</button>`).join('')}</div>`;
  const opts = rollOptions(c);
  const curName = rs.untr ? null : sj ? sj.name : null;
  setup += `<div class="ls">${
    opts
      .map((o) => {
        let bonus = '',
          sub = '',
          chips = '';
        if (o.sk) {
          const stKey = o.sk.kind === 'Spell' ? 'INT' : o.sk.st,
            sm = statModOf(c, stKey);
          bonus = sg(o.sk.rk + sm);
          sub = `d20 + ${o.sk.rk} rank${R.STATS.indexOf(stKey) >= 0 ? ' + ' + sm + ' ' + stKey : ''}${o.sk.kind === 'Passive' ? ' · Passive' : ''}`;
          if (rs.kind === 'attack' || rs.kind === 'spell') {
            sub += ' · ' + attackText(c, o.sk).split(' · ').slice(1).join(' · ');
            chips = `<div class="chips">${chipHtml(c, o.sk)}</div>`;
          }
        } else if (rs.kind === 'stat') {
          const sm = statModOf(c, o.name);
          bonus = sg(sm);
          sub = `d20 + ${sm} ${o.name}`;
        } else {
          bonus = sg(d.evadeBonus);
          sub = `d20 + DEX ${sg(d.dexMod)}${d.dodge ? ' + Dodge ' + d.dodge : ''}${c.state.evadeBuff ? ' + buffs ' + c.state.evadeBuff : ''} · covers every attack this round, one roll each`;
        }
        return `<button class="li" aria-pressed="${curName === o.name}" data-act="roll-opt" data-name="${esc(o.name)}" ${tid('roll-option')}><div><b>${esc(o.label || o.name)}${o.sk && o.sk.tick ? ' <span class="sm mut">✓ ticked</span>' : ''}</b><span class="sm num mut">${esc(sub)}</span>${chips}</div><span class="r num">${bonus}</span></button>`;
      })
      .join('') || '<p class="sm mut">Nothing of this kind on the sheet.</p>'
  }</div>`;
  if (rs.kind === 'spell') {
    const hb = healBlockReason(c);
    setup += `<div class="li"><div><b>Heal <span class="mut sm">spell, rank 1</span></b><span class="sm">1 mana → +2 slots · self only · Interrupt · no roll</span>${hb ? `<span class="sm mut">${esc(hb)}</span>` : ''}</div><button class="btn gold" data-act="cast-heal" ${tid('cast-heal')} ${hb ? 'disabled' : ''}>Cast</button></div>`;
  }
  const ul = untrainedList(c);
  if (ul.length)
    setup += `<div class="fld"><label for="up">Something not on my sheet…</label><select class="inp" id="up" data-change="untr" ${tid('untrained-pick')}><option value="">${rs.kind === 'spell' ? 'Pick a spell' : 'Pick a skill'} (untrained: Disadvantage, stat mod only)</option>${ul.map((n) => `<option${rs.untr === n ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></div>`;
  if (sj && sj.blocked)
    setup += `<div class="card warn"><div class="h4"><h3>Blocked</h3></div><p class="sm" ${tid('roll-blocked')}>${esc(sj.blocked)}</p></div>`;
  const tgt = rs.target === '' ? null : toInt(rs.target, null);
  if (c.state.floor >= 2) {
    const on = showOn(c);
    setup += `<button class="tg" aria-pressed="${on}" data-act="show-toggle" ${tid('show-toggle')}>Show check</button>`;
    if (on)
      setup += `<p class="msg gm" ${tid('show-note')}>Show check: Popularity changes when the degree is called${showKind(rs.kind) ? '' : ' (skill and stat checks only: this roll is not one)'}</p>`;
  }
  const fxn = fxDis(sj);
  if (fxn.length)
    setup += `<p class="msg" ${tid('roll-fx')} role="status">Disadvantage from ${esc(fxn.join(', '))}</p>`;
  setup += `<div class="g2"><button class="tg" aria-pressed="${rs.adv}" data-act="roll-adv" ${tid('roll-adv')}>Advantage</button><button class="tg" aria-pressed="${rs.dis}" data-act="roll-dis" ${tid('roll-dis')}>Disadvantage</button></div>
  <p class="u-mtn6 sm mut">Both on cancel out to a plain d20.${sj && sj.untrained ? ' Untrained adds a Disadvantage.' : ''}</p>
  <div class="g2"><div class="fld"><label for="rm">Modifier this roll</label><div class="stp"><button aria-label="Modifier minus 1" data-act="roll-mod" data-d="-1" ${tid('roll-mod-minus')}>−</button><input id="rm" inputmode="numeric" data-live="rs.mod" ${tid('roll-mod')} value="${esc(rs.mod)}"><button aria-label="Modifier plus 1" data-act="roll-mod" data-d="1" ${tid('roll-mod-plus')}>+</button></div></div>
  <div class="fld"><span class="lbl">Standing</span><div class="inp num u-flexc${d.standing ? ' u-bred' : ''}" ${tid('roll-standing')}>${d.standing ? esc(sg(d.standing)) : 'None'}</div><small class="sm mut">${d.standingParts.length ? esc(d.standingParts.map((p) => p.t).join(', ')) + ' · every d20' : 'from Status'}</small></div></div>
  <div class="fld"><label for="rt2">Target (optional)</label><input class="inp" id="rt2" inputmode="numeric" data-live="rs.target" ${tid('roll-target')} value="${esc(rs.target)}" placeholder="Blank: the DM calls the degree">
  <div class="chips"><button class="ch" data-act="diff" data-v="stat" ${tid('diff-stat')}>Stat ${P.difficulty('stat', c.state.floor)}</button><button class="ch" data-act="diff" data-v="unopposed" ${tid('diff-unopposed')}>Unopposed ${P.difficulty('unopposed', c.state.floor)}</button><button class="ch" data-act="diff" data-v="opposed" ${tid('diff-opposed')}>Opposed ${10 + c.state.floor} + mod</button>
  <label class="sm" for="om">mod</label><input class="u-w45 inp" id="om" inputmode="numeric" data-live="rs.opp" ${tid('roll-opp-mod')} value="${esc(rs.opp)}"></div></div>
  <div class="fld"><span class="lbl">Dice</span><div class="seg"><button aria-pressed="${!rs.typed}" data-act="dice" data-v="app" ${tid('dice-app')}>App rolls</button><button aria-pressed="${rs.typed}" data-act="dice" data-v="typed" ${tid('dice-typed')}>Type my own die</button></div></div>`;
  const mode = rollMode(sj);
  const typedOpen = res && res.cid === c.id && res.typedMode;
  if (rs.typed && typedOpen)
    setup += `<p class="sm mut">Typed dice for the next roll: tap Done on the result first.</p>`;
  if (rs.typed && !typedOpen)
    setup += `<div class="g2"><div class="fld"><label for="t1">d20 rolled</label><input class="inp num${rs.err ? ' err' : ''}" id="t1" inputmode="numeric" data-live="rs.t1" ${tid('typed-d20-1')} value="${esc(rs.t1)}"></div>${mode !== 'normal' ? `<div class="fld"><label for="t2">second d20</label><input class="inp num${rs.err ? ' err' : ''}" id="t2" inputmode="numeric" data-live="rs.t2" ${tid('typed-d20-2')} value="${esc(rs.t2)}"></div>` : ''}</div>`;
  if (rs.err) setup += `<div class="msg" ${tid('typed-error')} role="alert">${esc(rs.err)}</div>`;
  if (cantAct(c))
    setup += `<div class="card warn" ${tid('roll-blocked-dying')}><p class="sm"><b>A Dying crawler can't roll or spend actions.</b> Heal them first (Status → Heal).</p></div>`;
  else if (sj) {
    const mod = toInt(rs.mod, 0),
      b = sj.rank + sj.statMod;
    const extra = [
      mod ? sg(mod) + ' mod' : '',
      d.standing ? sg(d.standing) + ' standing' : '',
      mode === 'adv' ? 'Advantage' : mode === 'dis' ? 'Disadvantage' : '',
    ]
      .filter(Boolean)
      .join(' ');
    setup += `<button class="btn gold roll" data-act="roll-go" ${tid('roll-go')} ${sj.blocked ? 'disabled' : ''}>${sj.isSpell ? `Cast ${esc(sj.name)} (${sj.mana} mana)` : `Roll d20 ${sg(b)}`}<small id="rgx">${esc(extra || (tgt !== null ? 'target ' + tgt : 'no extras'))}</small></button>`;
  }
  if (rs.note) setup += `<p class="msg gm" ${tid('roll-note')}>${esc(rs.note)}</p>`;
  const result = res && res.cid === c.id ? resultHtml(c) : '';
  return `<div class="cols roll-cols"><div class="col">${setup}</div><div class="col res-col">${result || '<p class="sm mut">Pick what to roll, set Advantage, Disadvantage and a modifier, then roll (or type a physical die). With no target the DM calls the degree and you tap it.</p>'}</div></div>${claimedPlayer() ? recentRollsHtml() : ''}`;
}
// Spec W1-AC5: the newest 5 rolls of the party's whole feed under the roll controls; All rolls opens the full log
function recentRollsHtml() {
  const open = !!ui.rollsAll;
  // Spec ZB4-AC5: level-ups (levelUp's log entries) are not rolls; the full Log keeps them
  const rows = DCCFeedView.rows(panelState(), '')
    .filter(
      (e) => e.kind !== 'clock' && !(e.kind === 'level' && (typeof e.reason === 'string' || /→/.test(String(e.what)))),
    )
    .slice(0, 5);
  return `<section class="card recent" aria-labelledby="rr-h" ${tid('recent-rolls')}><div class="h4"><h2 id="rr-h">Recent rolls</h2><button class="btn" data-act="recent-rolls-all" aria-expanded="${open}" ${tid('recent-rolls-all')}>${open ? 'Fewer rolls' : 'All rolls'}</button></div>${
    open
      ? logHtml()
      : rows.length
        ? `<div class="lg">${rows.map((e) => DCCFeedView.rowHtml(e, 'recent-roll-row')).join('')}</div>`
        : `<p class="msg gm" ${tid('recent-rolls-empty')}>No rolls yet.</p>`
  }</section>`;
}
// Debuffs forcing Disadvantage on this roll (P1-AC3, P2-AC3): names, from the current crawler's list
function fxDis(sj) {
  const c = cur();
  return c && sj ? FX.forcesDis(c.state.effects || [], !!sj.isAttack) : [];
}
const showOn = (c) => !!c && c.state.floor >= 2 && !!own(ui.show, c.id);
const showKind = (k) => k === 'skill' || k === 'stat';
function rollMode(sj) {
  const dis = rs.dis || !!(sj && sj.untrained) || fxDis(sj).length > 0;
  return rs.adv && !dis ? 'adv' : dis && !rs.adv ? 'dis' : 'normal';
}
const D20MSG = 'A d20 shows 1 to 20. Check the die and type it again.';
function typedD20(sj, forceMode) {
  const mode = forceMode || rollMode(sj),
    vals = [rs.t1].concat(mode !== 'normal' ? [rs.t2] : []).map((v) => (String(v).trim() === '' ? NaN : Number(v)));
  if (!P.validateTyped(vals, 20)) throw new Error('typed');
  return vals;
}
function doRoll() {
  const c = cur();
  if (!c || cantAct(c)) return;
  const sj = subject(c);
  if (!sj || sj.blocked) return;
  const d = P.derive(c);
  let typed = null;
  rs.err = '';
  rs.note = '';
  if (rs.typed) {
    try {
      typed = typedD20(sj);
    } catch (e) {
      rs.err = D20MSG;
      return;
    }
  }
  const mod = clamp(toInt(rs.mod, 0), -99, 99);
  const tg = rs.target === '' ? null : toInt(rs.target, null);
  const target = tg === null ? null : clamp(tg, 0, 99);
  const op = {
    type: 'roll',
    cid: c.id,
    kind: sj.kind,
    name: sj.name,
    untrained: !!sj.untrained && !sj.sk,
    adv: rs.adv,
    dis: rs.dis,
    mod,
    target,
  };
  if (typed) op.typed = { d20: typed };
  if (showOn(c) && showKind(sj.kind)) op.show = true;
  doOp(op, (out) => rolled(out, c, sj, d, mod, target, typed));
}
function rolled(out, c, sj, d, mod, target, typed) {
  const e = out.log.find((x) => x.kind === 'd20');
  if (!e) return;
  rs.note = out.result.note || '';
  // The per-roll modifier resets after every roll (the standing modifier is the persistent one); typed values are cleared (R-B4)
  rs.mod = '0';
  rs.t1 = '';
  rs.t2 = '';
  rs.r1 = '';
  rs.r2 = '';
  rs.rerr = '';
  res = {
    cid: c.id,
    sj: {
      kind: sj.kind,
      name: sj.name,
      title: sj.title,
      untrained: !!sj.untrained,
      isAttack: !!sj.isAttack,
      isSpell: !!sj.isSpell,
      rank: sj.rank,
      statMod: sj.statMod,
      terms: sj.terms,
      skn: sj.sk ? sj.sk.n : null,
    },
    chk: chkOf(e),
    mod,
    standing: d.standing,
    target,
    typed: !!typed,
    typedMode: !!rs.typed,
    rerolled: false,
    first: null,
    ticked: out.result.ticked,
    untr: out.result.untried,
    degree: e.degree || null,
    dmg: null,
    dmgLog: null,
    dmgTyping: false,
    dmgErr: '',
    noggin: null,
    advRem: false,
    terms: e.terms,
    logId: e.id,
    show: !!(e.roll && e.roll.show),
    pop: null,
    fx: e.fx || null,
  };
  // A degree known at once (a target, or a natural 20 or 1) on a hit rolls its damage, as a tapped one does
  if (res.degree && res.sj.isAttack && P.isHit(res.degree)) afterDegree();
}
const needsPick = (g) => !!(own(FX.TABLE10, g) || {}).picks;
// Table 10 on a show roll (P4-AC2, P4-AC4): the `degree` op with the degree shown and, where needed, the pick
function showPick(pick) {
  const c = cur();
  if (!c || !res || !res.show || res.pop || !res.degree) return;
  const at = res,
    op = { type: 'degree', cid: c.id, logId: res.logId, degree: res.degree };
  if (pick !== undefined) op.pick = pick;
  doOp(op, (out) => {
    if (res !== at) return;
    res.pop = (out.result && out.result.pop) || null;
    if (res.pop) toast(showText(res.pop));
  });
}
// "Popularity +2 (host likes you)" (docs/TRACKER-UI.md, show-result)
function showText(p) {
  const n = String(p.note || '');
  const why = p.party
    ? 'whole party'
    : /likes you/.test(n)
      ? 'host likes you'
      : /annoyed/.test(n)
        ? 'host annoyed'
        : '';
  return `Popularity ${sg(p.delta)}${why ? ' (' + why + ')' : ''}`;
}
const PICKS = {
  self: '+2 for me',
  party: '+1 for the party',
  two: M + '2',
  one: M + '1, host annoyed',
};
const chkOf = (e) => ({ roll: { dice: e.dice, kept: e.kept, mode: e.mode }, natural: e.kept, total: e.total });
// Degree chosen (tapped or by target): the `degree` op records it and rolls, keeps or drops the damage (B6-AC3, B5-AC3)
function afterDegree(fail) {
  const c = cur();
  if (!c || !res) {
    if (fail) fail();
    return;
  }
  const at = res;
  doOp({ type: 'degree', cid: c.id, logId: res.logId, degree: res.degree }, (out) => degreed(out, at), fail);
}
function degreed(out, at) {
  if (res !== at || !res.sj.isAttack) return;
  const r = out.result;
  if (!P.isHit(res.degree)) {
    res.dmg = null;
    res.dmgLog = null;
    res.noggin = null;
    res.dmgTyping = false;
  } else if (r.unset) res.dmg = { unset: true };
  else if (r.pending) {
    res.dmg = { pending: true, spec: dmgSpec(cur()), parts: [] };
    res.dmgTyping = true;
    res.dmgErr = '';
  } else setDmg(r, dmgSpec(cur()));
}
function setDmg(r, sp) {
  res.dmg = Object.assign({}, r.damage, { spec: sp });
  res.dmgLog = r.damageLogId;
  if (r.damage.isNew) res.noggin = res.sj.skn === 'Noggin Nocker' ? 'ask' : null;
}
// The damage dice a hit needs: base die (count doubled on a natural 20) and the rank die; flat parts need no die
function dieSlots(sp, crit) {
  const out = [],
    b = parseDie(sp.baseDie),
    r = parseDie(sp.rankDie);
  if (b.sides) out.push({ label: 'base', sides: b.sides, count: b.n * (crit ? 2 : 1) });
  if (r.sides) out.push({ label: 'rank', sides: r.sides, count: r.n });
  return out;
}
function dmgSpec(c) {
  const sj = res.sj;
  if (sj.untrained) return { untrained: true, statMod: statModOf(c, 'STR'), label: 'STR' };
  const sk = c.skills.find((s) => s.n === sj.skn);
  if (!sk) return null;
  const info = P.attackInfo(c, sk);
  if (!info) return null;
  if (info.kind === 'custom' && info.unset) return { unset: true };
  return {
    baseDie: info.baseDie,
    rankDie: DCCActions.rankDieOf(sk),
    statMod: info.dmgStat ? statModOf(c, info.dmgStat) : 0,
    label: info.dmgStat || '',
    dmgType: info.dmgType,
  };
}
function aiReroll() {
  const c = cur();
  if (!c || !res || res.cid !== c.id) return;
  if (res.rerolled || c.state.aiFavor < 1 || res.chk.natural === 1 || cantAct(c)) return;
  let typed = null;
  rs.rerr = '';
  const mode = res.chk.roll.mode;
  // Typed mode asks for the NEW die (both dice with Adv/Dis) before the Favor is spent (review R-B4)
  if (res.typedMode) {
    const vals = [rs.r1]
      .concat(mode !== 'normal' ? [rs.r2] : [])
      .map((v) => (String(v).trim() === '' ? NaN : Number(v)));
    if (!P.validateTyped(vals, 20)) {
      rs.rerr = mode !== 'normal' ? 'Type both new d20s (1 to 20) first.' : 'Type the new d20 (1 to 20) first.';
      return;
    }
    typed = vals;
  }
  // AI Favor reroll [01 §6]: once per check, not on a natural 1; with Adv/Dis the whole roll is rerolled and kept the same way (GM ruling)
  const op = { type: 'reroll', cid: c.id, logId: res.logId };
  if (typed) op.typed = { d20: typed };
  const at = res;
  doOp(op, (out) => {
    if (res !== at) return;
    rerolled(out, typed);
  });
}
function rerolled(out, typed) {
  const e = out.log.find((x) => x.id === res.logId);
  if (!e) return;
  res.first = res.chk.roll;
  res.chk = chkOf(e);
  res.rerolled = true;
  res.typed = res.typed || !!typed;
  res.dmg = null;
  res.dmgLog = null;
  res.noggin = null;
  res.dmgTyping = false;
  rs.r1 = '';
  rs.r2 = '';
  res.degree = e.degree || null;
  if (res.degree && res.sj.isAttack && P.isHit(res.degree)) afterDegree();
}
function d20Faces(roll, small) {
  const keptIdx =
    roll.dice.length > 1
      ? roll.mode === 'adv'
        ? roll.dice.indexOf(Math.max.apply(null, roll.dice))
        : roll.dice.indexOf(Math.min.apply(null, roll.dice))
      : 0;
  return roll.dice
    .map(
      (v, i) =>
        `<span class="d20${v === 20 && i === keptIdx ? ' n20' : ''}" data-kept="${i === keptIdx ? 1 : 0}" ${small ? '' : tid('result-d20')}>${v}</span>`,
    )
    .join('');
}
function resultHtml(c) {
  const R0 = res,
    chk = R0.chk,
    roll = chk.roll,
    sj = R0.sj;
  const nat = chk.natural;
  const modeTxt =
    roll.mode === 'adv'
      ? 'Advantage: kept the higher'
      : roll.mode === 'dis'
        ? 'Disadvantage: kept the lower'
        : 'One d20';
  let h = `<div class="panel-h"><h2 ${tid('result-title')}>${esc(sj.title)}</h2><span class="sv">${esc(sname(c))} · ${c.state.actions} action${c.state.actions === 1 ? '' : 's'} left</span></div>
  <div class="card" ${tid('roll-result')}>
  ${R0.first ? `<p class="sm mut">First roll [${R0.first.dice.join(', ')}] → <span class="ch ai">AI Favor reroll</span></p>` : ''}
  <div class="dice" aria-label="${esc(modeTxt)}: rolled ${roll.dice.join(' and ')}, kept ${roll.kept}">${d20Faces(roll)}<span class="sm mut" ${tid('result-mode')}>${esc(modeTxt)}${R0.typed ? '' : ''}</span>${R0.typed ? `<span class="ch ty" ${tid('result-typed')}>typed</span>` : ''}</div>
  <div class="work" ${tid('result-working')}>${esc(roll.kept + (R0.terms ? ' ' + R0.terms : ''))}</div>
  <div class="total"><span class="mut">Total${R0.target !== null ? ' vs target ' + R0.target : ''}</span><span class="t" ${tid('result-total')}>${chk.total}</span></div>
  <div class="h4"><h3>Degree</h3></div>
  <div class="deg" role="group" aria-label="Degree">${P.DEGREES.map((g) => {
    const locked =
      (R0.show && !!R0.pop) || (nat === 20 || nat === 1 ? g.id !== R0.degree : g.id === 'crit' || g.id === 'critfail');
    const lab = {
      crit: 'Critical Hit<br><small>nat 20 only</small>',
      amazing: 'Amazing',
      success: 'Success',
      near: 'Near Miss',
      fail: 'Fail',
      major: 'Major Fail',
      critfail: 'Critical Fail<br><small>nat 1 only</small>',
    }[g.id];
    return `<button aria-pressed="${R0.degree === g.id}" data-act="degree" data-v="${g.id}" ${tid('degree-' + g.id)} ${locked ? 'disabled' : ''}>${lab}</button>`;
  }).join('')}</div>
  <p class="sm" ${tid('result-degree')}><b>${R0.degree ? esc(P.degreeLabel(R0.degree)) : 'Tap the degree the DM calls'}</b>${R0.degree && R0.target !== null && nat !== 20 && nat !== 1 ? ' · picked by the app from the target' : nat === 20 || nat === 1 ? ' · a natural ' + nat + ' always wins' : ''}</p>
  ${R0.typedMode && !R0.rerolled && c.state.aiFavor >= 1 && nat !== 1 && !cantAct(c) ? `<div class="g2"><div class="fld"><label for="rr1">New d20 for a reroll</label><input class="inp num" id="rr1" inputmode="numeric" data-live="rs.r1" ${tid('reroll-d20-1')} value="${esc(rs.r1)}"></div>${roll.mode !== 'normal' ? `<div class="fld"><label for="rr2">second new d20</label><input class="inp num" id="rr2" inputmode="numeric" data-live="rs.r2" ${tid('reroll-d20-2')} value="${esc(rs.r2)}"></div>` : ''}</div>` : ''}
  ${rs.rerr ? `<div class="msg" ${tid('reroll-error')} role="alert">${esc(rs.rerr)}</div>` : ''}
  <div class="row"><button class="btn grow" data-act="ai-reroll" ${tid('ai-reroll')} ${R0.rerolled || c.state.aiFavor < 1 || nat === 1 || cantAct(c) ? 'disabled' : ''}>AI Favor reroll<small>&nbsp;· ${c.state.aiFavor} left${nat === 1 ? ' · not on a natural 1' : R0.rerolled ? ' · used' : ''}</small></button></div>`;
  if (R0.show) h += showResultHtml(R0);
  if (R0.ticked) h += `<div class="msg gm" ${tid('tick-msg')}>✓ ${esc(R0.ticked)} ticked for advancement.</div>`;
  if (R0.untr)
    h += `<div class="msg okm" ${tid('untrained-msg')}>${esc(R0.untr)} added to Tried untrained (${c.state.untried.length} so far: ${esc(c.state.untried.join(', '))}). Pick one for Rank 1 at the end of the session.</div>`;
  if (sj.isAttack && sj.skn) {
    const sk = c.skills.find((s) => s.n === sj.skn);
    if (sk) h += `<div class="chips" ${tid('reminder-chips')}>${chipHtml(c, sk)}</div>`;
  }
  if (sj.kind === 'evade') {
    if (R0.degree === 'crit' || R0.degree === 'amazing')
      h += `<div class="msg okm" ${tid('evade-adv-msg')}>Avoided. Advantage on your next attack against that mob.</div>`;
    else if (R0.degree === 'success') h += `<div class="msg okm">Avoided (an area attack is halved instead).</div>`;
    else if (R0.degree === 'near') h += `<div class="msg">Near Miss: hit, but an ally can Intervene.</div>`;
    else if (R0.degree === 'major')
      h += `<div class="msg">Major Fail: + Floor damage and a Minor Injury after combat.</div>`;
    else if (R0.degree === 'critfail')
      h += `<div class="msg">Natural 1: double damage and a Major Injury after combat.</div>`;
    h += `<button class="btn red" data-act="evade-to-damage" ${tid('evade-to-damage')}>Enter the damage…</button>`;
  }
  if (sj.isAttack && R0.degree && !P.isHit(R0.degree))
    h += `<p class="sm mut">A miss: no damage.${R0.degree === 'major' ? ' Major Fail: a miss with a consequence.' : ''}</p>`;
  if (sj.isAttack && R0.dmg) h += damageHtml(c);
  h += `<button class="btn pri" data-act="roll-done" ${tid('roll-done')}>Done</button></div>`;
  return h;
}
function showResultHtml(R0) {
  if (R0.pop) return `<div class="msg okm" role="status" ${tid('show-result')}>${esc(showText(R0.pop))}</div>`;
  let h = `<div class="card gold show-card"><div class="h4"><h3>Show check</h3></div>`;
  if (!R0.degree) return h + `<p class="sm">Tap the degree the DM calls: Popularity changes with it.</p></div>`;
  const row = own(FX.TABLE10, R0.degree);
  if (row && row.picks)
    h += `<p class="sm"><b>${esc(P.degreeLabel(R0.degree))}:</b> pick one.</p><div class="g2">${row.picks.map((k) => `<button class="btn${k === 'self' || k === 'party' ? ' gold' : ' red'}" data-act="show-pick" data-pick="${k}" ${tid('show-pick')}>${esc(PICKS[k])}</button>`).join('')}</div>`;
  else
    h += `<button class="btn pri" data-act="show-apply" ${tid('show-apply')}>Apply Popularity<small>&nbsp;${esc(P.degreeLabel(R0.degree))}: ${sg(row ? row.delta : 0)}</small></button>`;
  return h + '</div>';
}
function damageHtml(c) {
  const dm = res.dmg;
  let h = `<hr class="sp"><div class="h4"><h3>Damage</h3></div>`;
  if (dm.unset)
    return (
      h + `<p class="msg">The damage for ${esc(res.sj.name)} isn't set yet. Set its die in Sheet, then roll again.</p>`
    );
  const sp = dm.spec;
  if (dm.pending) {
    h += `<p class="sm">Type the damage dice you rolled${res.degree === 'crit' ? ' (natural 20: roll the base die twice)' : ''}. The total shows once they're in.</p>`;
  } else if (dm.untrained) {
    h += `<div class="work" ${tid('damage-working')}>Untrained hit: 1 ${esc(sgs(sp.statMod))} STR${dm.floorAdded ? ' + ' + dm.floorAdded + ' Floor' : ''} = <b>${dm.total}</b>, no die, whatever the weapon</div>`;
  } else {
    const faces = dm.parts
      .map((p) =>
        p.rolls.length
          ? p.rolls
              .map(
                (v) =>
                  `<span class="dd" ${tid('damage-die')} data-die="d${parseDie(p.die).sides}">${v}<small>d${parseDie(p.die).sides}</small></span>`,
              )
              .join('<span>+</span>')
          : `<span class="dd">${esc(p.die)}<small>rank</small></span>`,
      )
      .join('<span>+</span>');
    h += `<div class="dice">${faces}${sp.label ? `<span>${sp.statMod < 0 ? M : '+'}</span><span class="dd">${Math.abs(sp.statMod)}<small>${esc(sp.label)}</small></span>` : ''}${dm.floorAdded ? `<span>+</span><span class="dd fl">${dm.floorAdded}<small>Floor</small></span>` : ''}</div>`;
    const w =
      dm.parts.map((p) => (p.rolls.length ? `${p.die} [${p.rolls.join(', ')}]` : `${p.die}`)).join(' + ') +
      (sp.label ? ` ${sgs(sp.statMod)} ${sp.label}` : '') +
      (dm.floorAdded ? ` + ${dm.floorAdded} Floor` : '');
    h += `<div class="work" ${tid('damage-working')}>${res.degree === 'crit' ? 'base die doubled: ' : ''}${esc(w)} = <b>${dm.total}</b></div>`;
  }
  if (!dm.pending)
    h += `<div class="total"><span class="mut">${res.degree === 'crit' ? 'Critical Hit: only the base die doubles' : res.degree === 'amazing' ? `Amazing adds the Floor (${c.state.floor})` : 'Damage'}${dm.typed ? ' · typed' : ''}</span><span class="t" ${tid('damage-total')}>${dm.total}</span></div>`;
  if (sp.dmgType) h += `<div class="chips"><span class="ch">${esc(sp.dmgType)}</span></div>`;
  if (!dm.untrained) {
    h += `<button class="btn" data-act="dmg-typeswitch" ${tid('damage-type-dice')}>Type damage dice</button>`;
    if (res.dmgTyping) {
      const ins = [];
      dieSlots(sp, res.degree === 'crit').forEach((p) => {
        for (let i = 0; i < p.count; i++)
          ins.push(
            `<div class="fld"><label for="td-${p.label}-${i}">d${p.sides} (${p.label === 'base' ? 'base die' : 'rank die'})</label><input class="inp num" id="td-${p.label}-${i}" inputmode="numeric" ${tid(`typed-${p.label}-${i + 1}`)} data-tdmg="${p.label}" data-sides="${p.sides}" data-i="${i}" value=""></div>`,
          );
      });
      h += `<div class="g2">${ins.join('')}</div>${res.dmgErr ? `<div class="msg" ${tid('typed-error')} role="alert">${esc(res.dmgErr)}</div>` : ''}<button class="btn pri" data-act="dmg-typed-go" ${tid('damage-typed-go')}>Use these dice</button>`;
    }
  }
  if (res.noggin === 'ask')
    h += `<div class="card gold" ${tid('noggin-prompt')}><div class="h4"><h3>Headbutt hurts</h3></div><p class="sm">A Noggin Nocker hit costs ${esc(sname(c))} 1 health slot. The app won't take it unless you tap.</p><div class="g2"><button class="btn red" data-act="noggin-lose" ${tid('noggin-lose')}>Lose 1 slot</button><button class="btn" data-act="noggin-skip" ${tid('noggin-skip')}>Not this time</button></div></div>`;
  return h;
}
const parseDie = (s) => P.parseDie(s);
function typedDamageGo() {
  const c = cur();
  if (!c || !res || !res.dmg) return;
  const vals = { base: [], rank: [] };
  let bad = null;
  document.querySelectorAll('[data-tdmg]').forEach((el) => {
    const sd = +el.dataset.sides;
    const v = String(el.value).trim() === '' ? NaN : Number(el.value);
    if (!P.validateTyped([v], sd)) bad = bad || `A d${sd} shows 1 to ${sd}. Check the die and type it again.`;
    vals[el.dataset.tdmg].push(v);
  });
  if (bad) {
    res.dmgErr = bad;
    return;
  }
  const at = res;
  doOp({ type: 'damageTyped', cid: c.id, logId: res.logId, typed: vals }, (out) => {
    if (res !== at || !res.dmg) return;
    res.dmgErr = '';
    res.dmgTyping = false;
    setDmg(out.result, res.dmg.spec || dmgSpec(cur()));
  });
}

// ---------------------------------------------------------------- 4 sheets: damage (B3, B13) and heal & rest (B4, B5-AC5, B20-AC2)
function openDamage(evade, logId, logDegree) {
  const c = cur();
  if (!c) return;
  sheet = {
    logId,
    logDegree,
    type: 'damage',
    amount: '0',
    dtype: '—',
    dr: String(c.state.dr),
    mode: 'normal',
    evade: evade || 'none',
    area: false,
  };
  // A mob's rolled damage sent here from the combat board (spec M3-AC4) fills the amount once
  const mh = ui.mobHit;
  if (mh && mh.cid === c.id) {
    ui.mobHit = null;
    if (mh.amount !== null) sheet.amount = String(mh.amount);
    if (DMG_TYPES.indexOf(mh.type) > 0) sheet.dtype = mh.type;
  }
}
// The Evade chip for a degree: a natural 20 has the same outcome as an Amazing Success
const DMG_TYPES = ['—', 'Bludgeoning', 'Piercing', 'Slashing', 'Fire', 'Ice', 'Electric', 'Necrotic', 'Other'];
const evadeChip = (g) => (g === 'crit' ? 'amazing' : g);
function dmgCalc(c) {
  const d = P.derive(c),
    s = sheet,
    amount = clamp(toInt(s.amount, 0), 0, 99999),
    floor = c.state.floor;
  let pre = '',
    amt = amount,
    e = null;
  if (s.evade !== 'none') {
    e = P.evadeDamage({ degree: s.evade, amount, floor, area: s.area });
    amt = e.amount;
    if (e.working && !e.avoided && e.amount !== amount) pre = e.working + ' · ';
  }
  const a = P.applyDamage({ amount: amt, dr: clamp(toInt(s.dr, 0), 0, 9999), slotValue: d.slotValue, mode: s.mode });
  return { d, amount, e, a, pre, avoided: !!(e && e.avoided) };
}
function dmgLive(c) {
  const k = dmgCalc(c),
    d = k.d,
    st = c.state;
  let w, out, btn;
  if (k.avoided) {
    w = `Evaded: ${k.amount} avoided`;
    out = `No damage.${k.e.advantageNext ? ' Advantage on your next attack against that mob.' : ''}`;
    btn = 'Evaded: no damage';
  } else {
    w = `${k.pre}${k.a.working}<br><span class="mut sm">slot value ${d.slotValue} · remainder ${k.a.remainder} ignored</span>`;
    if (dying(c))
      out =
        k.a.afterMode > 0
          ? `Dying: countdown ${st.dying} → ${Math.max(0, st.dying - 1)}${st.dying - 1 <= 0 ? ' (countdown over)' : ''}.`
          : 'No damage gets through.';
    else {
      const after = Math.max(0, d.slotsNow - k.a.slots);
      out =
        `${d.slotsNow}/10 → ${after}/10.` +
        (after === 0 && k.a.slots > 0
          ? ` ${esc(sname(c))} starts <b>Dying</b> with ${Math.max(1, d.mods.CON)} round${d.mods.CON === 1 ? '' : 's'} (CON mod ${sg(d.mods.CON)}).`
          : '');
    }
    if (k.e && k.e.injury) out += ` Notes a ${k.e.injury} (after combat).`;
    if (k.e && k.e.advantageNext) out += ' Advantage on your next attack against that mob.';
    btn = `Take ${k.a.slots} slot${k.a.slots === 1 ? '' : 's'}`;
  }
  return `<div class="work" ${tid('dmg-working')}>${w}</div><div class="msg${k.avoided ? ' okm' : ''}" ${tid('dmg-outcome')}>${out}</div><button class="u-fs18 btn red roll" data-act="dmg-apply" ${tid('dmg-apply')}>${btn}</button>`;
}
// The sheet sends `damage`, or `evadeResult` when an Evade outcome is picked (no logId from the chips alone);
// the DR field is the op's `dr` for this hit only, sent when it differs from the crawler's DR
function applyDamageSheet() {
  const c = cur();
  if (!c) return;
  const k = dmgCalc(c),
    s = sheet,
    dr = clamp(toInt(s.dr, 0), 0, 9999);
  const op = { type: 'damage', cid: c.id, amount: clamp(k.amount, 0, 9999), mode: s.mode };
  if (dr !== c.state.dr) op.dr = clamp(dr, 0, 99);
  if (s.evade !== 'none') {
    Object.assign(op, { type: 'evadeResult', degree: s.evade, area: !!s.area });
    // The Evade roll is named (and used up) only when the chip is still the roll's own outcome (a natural 20 shows
    // as Amazing); a chip the GM changed, or a roll already used, applies the chip's outcome without the roll.
    const e = s.logId ? (logs[c.id] || []).find((x) => x.id === s.logId) : null;
    if (e && !e.applied && s.logDegree && s.evade === evadeChip(s.logDegree))
      Object.assign(op, { logId: s.logId, degree: s.logDegree });
  }
  sheet = null;
  doOp(op, () => {
    if (k.avoided) {
      toast('Evaded: no damage');
      return;
    }
    const r = recs.find((x) => x.id === c.id);
    if (!r) return;
    const slots = k.a.slots,
      lost = r.state.slotsLost - c.state.slotsLost;
    toast(
      dying(c)
        ? `Dying countdown ${c.state.dying} → ${r.state.dying}`
        : `Lost ${lost} slot${lost === 1 ? '' : 's'}${lost < slots ? ` (${slots} from the hit)` : ''}${dying(r) ? ': Dying' : ''}`,
    );
  });
}
function healLive(c) {
  const n = clamp(toInt(sheet.amount, 0), 0, 10),
    d = P.derive(c);
  return `<button class="btn pri" data-act="heal-apply" ${tid('heal-apply')} ${n < 1 ? 'disabled' : ''}>Heal ${n} → ${Math.min(10, d.slotsNow + n)}/10</button>`;
}
function sheetHtml(c) {
  const d = P.derive(c),
    st = c.state;
  if (sheet.type === 'damage') {
    const s = sheet;
    const modes = [
      ['normal', 'Normal', ''],
      ['resist', 'Resist', '½'],
      ['vuln', 'Vulnerable', '×2'],
      ['immune', 'Immune', 'none'],
    ];
    const ev = [
      ['none', 'No Evade', ''],
      ['amazing', 'Nat 20 / Amazing', ''],
      ['success', 'Success', ''],
      ['near', 'Near Miss', ''],
      ['fail', 'Fail', ''],
      ['major', 'Major Fail', '+Floor'],
      ['critfail', 'Natural 1', '×2'],
    ];
    const types = DMG_TYPES;
    return `<div class="ov" data-act="ov"><div class="sh" role="dialog" aria-modal="true" aria-labelledby="shh" ${tid('sheet-damage')}><div class="ah"><h2 id="shh">Take damage</h2><span class="sv">${esc(sname(c))} · ${d.slotsNow}/10</span><button class="btn" data-act="sheet-close" ${tid('sheet-close')} aria-label="Close">✕</button></div><div class="pc">
    <div class="g2"><div class="fld"><label for="da">Amount</label><div class="stp"><button aria-label="Amount minus 1" data-act="dmg-step" data-d="-1" ${tid('dmg-minus')}>−</button><input id="da" inputmode="numeric" data-live="sheet.amount" ${tid('dmg-amount')} value="${esc(s.amount)}"><button aria-label="Amount plus 1" data-act="dmg-step" data-d="1" ${tid('dmg-plus')}>+</button></div></div>
    <div class="fld"><label for="dt">Type</label><select class="inp" id="dt" data-live="sheet.dtype" ${tid('dmg-type')}>${types.map((t) => `<option${s.dtype === t ? ' selected' : ''}>${t}</option>`).join('')}</select></div></div>
    <div class="fld"><label for="dd">DR (from the sheet, works on every type; this hit only)</label><input class="inp" id="dd" inputmode="numeric" data-live="sheet.dr" ${tid('dmg-dr')} value="${esc(s.dr)}"></div>
    <div class="fld"><span class="lbl">${esc(sname(c))} is…</span><div class="seg">${modes.map(([k, l, x]) => `<button aria-pressed="${s.mode === k}" data-act="dmg-mode" data-v="${k}" ${tid('dmg-mode-' + k)}>${l}${x ? `<small>${x}</small>` : ''}</button>`).join('')}</div></div>
    <hr class="sp"><div class="h4"><h3>Evade outcome (DM's call)</h3></div>
    <div class="deg">${ev.map(([k, l, x]) => `<button aria-pressed="${s.evade === k}" data-act="dmg-evade" data-v="${k}" ${tid('evade-' + k)}>${l}${x ? `<br><small>${x}</small>` : ''}</button>`).join('')}</div>
    <button class="tg" aria-pressed="${s.area}" data-act="dmg-area" ${tid('dmg-area')}>Area attack (a success halves it)</button>
    <div id="live" class="u-grid14">${dmgLive(c)}</div></div></div></div>`;
  }
  const s = sheet;
  const hb = healBlockReason(c);
  // Rest previews come from DCCPlay.rest itself, so the preview and the result can't drift apart (review R-B13)
  const pv = (k) => {
    const r = P.rest(c, k),
      e = P.derive(r);
    return `→ ${e.slotsNow}/10 · ${r.state.mana}/${e.maxMana} mana`;
  };
  const rests = [
    ['hour', 'Calm hour', `+1 slot, +5 mana ${pv('hour')}`, ''],
    [
      'short',
      'Short rest · 2 h',
      `+5 slots, +${Math.floor(d.maxMana / 2)} mana (half of ${d.maxMana}, down) ${pv('short')}`,
      'Ends a Minor Injury',
    ],
    ['long', 'Long rest · 8 h', `Full ${pv('long')}`, 'Also ends Fatigued, a Major Injury, a Long-Term Minor Injury'],
    ['day', 'Full day · 30 h', `Full ${pv('day')}`, 'Also ends a Long-Term Major Injury'],
  ];
  return `<div class="ov" data-act="ov"><div class="sh" role="dialog" aria-modal="true" aria-labelledby="shh" ${tid('sheet-heal')}><div class="ah"><h2 id="shh">Heal &amp; rest</h2><span class="sv">${esc(sname(c))} · ${d.slotsNow}/10 · ${st.mana}/${d.maxMana} mana</span><button class="btn" data-act="sheet-close" ${tid('sheet-close')} aria-label="Close">✕</button></div><div class="pc">
  ${ui.revive ? `<div class="card warn" ${tid('revive-prompt')} role="alertdialog" aria-label="Bring back"><p><b>Bring ${esc(sname(c))} back? (DM's call)</b> The Dying countdown is over. Only go ahead if the DM has ruled ${esc(sname(c))} alive.</p><div class="g2"><button class="btn red" data-act="revive-yes" ${tid('revive-yes')}>Yes, bring back</button><button class="btn" data-act="revive-no" ${tid('revive-no')}>No</button></div></div>` : ''}
  ${ui.healMsg ? `<div class="msg okm" ${tid('heal-msg')} role="status">${esc(ui.healMsg)}</div>` : ''}
  <div class="h4"><h3>Heal slots</h3></div>
  <div class="g2"><div class="stp"><button aria-label="Heal minus 1" data-act="heal-step" data-d="-1" ${tid('heal-minus')}>−</button><input aria-label="Slots to heal" inputmode="numeric" data-live="sheet.amount" ${tid('heal-amount')} value="${esc(s.amount)}"><button aria-label="Heal plus 1" data-act="heal-step" data-d="1" ${tid('heal-plus')}>+</button></div><div id="live" class="u-grid">${healLive(c)}</div></div>
  <div class="li"><div><b>Cast Heal</b><span class="sm">1 mana → +2 slots · self only · Interrupt (1 action)</span>${hb ? `<span class="sm mut">${esc(hb)}</span>` : ''}</div><button class="btn gold" data-act="cast-heal" ${tid('heal-cast')} ${hb ? 'disabled' : ''}>Cast</button></div>
  <div class="fld"><label for="ma">Restore mana: an amount or full</label><div class="row"><input class="u-w6 inp" id="ma" inputmode="numeric" data-live="sheet.mana" ${tid('mana-amount')} value="${esc(s.mana)}"><button class="btn" data-act="mana-restore" ${tid('mana-restore')}>Restore</button><button class="btn" data-act="mana-full" ${tid('mana-full')}>Full</button></div></div>
  <p class="sm mut">Never over 10 slots or max mana (INT ${d.maxMana}). The capped part is shown, not hidden.</p>
  <div class="h4" id="rest-h"><h3>Rest</h3></div>
  <div class="ls">${rests.map(([k, l, t, x]) => `<div class="li"><div><b>${l}</b><span class="sm num">${t}</span>${x ? `<div class="chips"><span class="ch rm">${x}</span></div>` : ''}</div><button class="btn" data-act="rest" data-v="${k}" ${tid('rest-' + k)}>Rest</button></div>`).join('')}</div>
  </div></div></div>`;
}
function healBy(n, label) {
  const c = cur();
  if (!c) return;
  const before = P.derive(c);
  doOp({ type: 'heal', cid: c.id, slots: n }, (out) => {
    const r = recs.find((x) => x.id === c.id);
    if (!r) return;
    if (out.result && out.result.note) {
      ui.healMsg = `${label}: ${out.result.note} Still ${P.derive(r).slotsNow}/10.`;
      return;
    }
    const after = P.derive(r),
      over = Math.max(0, n - (after.slotsNow - before.slotsNow));
    ui.healMsg = `${label}: +${n} slot${n === 1 ? '' : 's'} → ${after.slotsNow}/10${over ? ` (${over} over the cap ignored)` : ''}`;
  });
}
function manaBy(n, label) {
  const c = cur();
  if (!c) return;
  doOp({ type: 'restoreMana', cid: c.id, amount: n === 'full' ? 'full' : clamp(n, 1, 999) }, () => {
    const r = recs.find((x) => x.id === c.id);
    if (!r) return;
    const d = P.derive(r);
    const gain = r.state.mana - c.state.mana,
      want = n === 'full' ? gain : n;
    ui.healMsg = `${label}: +${gain} mana → ${r.state.mana}/${d.maxMana}${want > gain ? ` (${want - gain} over the cap ignored)` : ''}`;
  });
}
function doRest(kind) {
  const c = cur();
  if (!c) return;
  doOp({ type: 'rest', cid: c.id, kind }, (out) => {
    rested(c, kind);
    if (out.result && out.result.note) ui.healMsg += ' · ' + out.result.note;
  });
}
function rested(c, kind) {
  const r = recs.find((x) => x.id === c.id);
  if (!r) return;
  const d = P.derive(r);
  const ended = c.state.reminders.map((x) => x.t).filter((t) => own(P.INJURIES, t) !== undefined);
  const left = r.state.reminders.map((x) => x.t);
  const gone = [];
  ended.forEach((t) => {
    const i = left.indexOf(t);
    if (i >= 0) left.splice(i, 1);
    else gone.push(t);
  });
  const names = { hour: 'Calm hour', short: 'Short rest', long: 'Long rest', day: 'Full day' };
  ui.healMsg = `${names[kind]}: ${d.slotsNow}/10 · ${r.state.mana}/${d.maxMana} mana${gone.length ? '. Ended: ' + gone.join(', ') : ''}`;
}

// ---------------------------------------------------------------- 5 edit and export (B11, B15, B20-AC1)
function stepper(id, label, val, extra, locked) {
  const lk = locked ? ' disabled' : '';
  return `<div class="fld"><label for="${id}">${label}</label><div class="stp"><button aria-label="${label} minus 1" data-act="edit-step" data-f="${id}" data-d="-1" ${tid(id + '-minus')}>−</button><input id="${id}" inputmode="numeric" data-edit="${id}" ${tid(id)} value="${esc(val)}"${extra || ''}${locked ? ' aria-describedby="edit-dm-raises"' : ''}><button aria-label="${label} plus 1" data-act="edit-step" data-f="${id}" data-d="1" ${tid(id + '-plus')}${lk}>+</button></div></div>`;
}
// Spec ZD4: the Background section of the Sheet tab: the baggage and what the crawler walked in with, as written in
// the builder (identity.baggage, identity.gear), each plain text up to 400 characters, saved with the edit op
const BAGGAGE = [
  ['trauma', 'baggage', 'trauma', 'Past trauma'],
  ['loose-ends', 'baggage', 'looseEnds', 'Loose ends'],
  ['regrets', 'baggage', 'regrets', 'Regrets'],
  ['clothing', 'gear', 'clothing', 'Clothing'],
  ['pocket', 'gear', 'pocket', 'Pocket items'],
  ['odd', 'gear', 'odd', 'Odd item'],
];
const baggageOf = (c, g, k) => String(((c.identity && c.identity[g]) || {})[k] || '');
function baggageHtml(c) {
  const ro = mayAct(c) ? '' : ' readonly';
  const n = BAGGAGE.filter(([, g, k]) => baggageOf(c, g, k).trim()).length;
  const fold = claimedPlayer();
  const h = `<section class="bgsec" ${tid('sheet-baggage')} aria-labelledby="bgh">${fold ? '' : '<div class="h4"><h3 id="bgh">Background</h3></div>'}
  ${BAGGAGE.map(([id, g, k, l]) => `<div class="fld"><label for="ebg-${id}">${l}</label><textarea class="inp" id="ebg-${id}" data-edit="bg-${id}" ${tid('sheet-baggage-' + id)} maxlength="400" rows="2"${ro}>${esc(baggageOf(c, g, k))}</textarea></div>`).join('')}</section>`;
  return fold ? sheetFold('background', `<span id="bgh">Background</span> · ${n} of ${BAGGAGE.length} notes`, h) : h;
}
// Spec ZF7-AC1: a claimed player's Sheet folds its long parts. Whether each is open is page memory (ui.folds), so it
// survives redraws and tab changes; Skills starts open while there are levels to spend.
function sheetFold(k, summary, body, first) {
  const open = own(ui.folds, k) === undefined ? !!first : !!ui.folds[k];
  return `<details class="card code-fold sheet-fold" data-sheetfold="${k}" data-drawn="${open}"${open ? ' open' : ''} ${tid('sheet-fold-' + k)}><summary data-name="${k}" ${tid('fold-toggle')}><h3>${summary}</h3></summary><div>${body}</div></details>`;
}
function editHtml(c) {
  const d = P.derive(c),
    st = c.state,
    und = pm ? (mayAct(c) ? [{ label: 'last change' }] : []) : undos[c.id] || [],
    last = und[und.length - 1],
    player = claimedPlayer();
  // The long parts: folds for a claimed player (spec ZF7), as they always were for the DM and on this device
  const skills = `<div class="ls">${c.skills
    .map((s) => {
      const cw = own(c.attacks, s.n);
      return `<div class="li sk" ${tid('edit-skill')} data-name="${esc(s.n)}"><div><b>${esc(s.n)}</b><span class="sm mut">${esc(s.st)} · ${esc(s.kind)} · ${esc(s.src || 'added here')}${s.tick ? ' · ticked' : ''}</span>
    ${s.kind !== 'Passive' && s.n !== 'Heal' ? `<div><button class="ch" aria-pressed="${s.tick}" data-act="skill-tick" data-name="${esc(s.n)}" ${tid('edit-skill-tick')}>${s.tick ? '✓ Ticked' : 'Not ticked'}</button></div>` : ''}
    ${
      cw
        ? `<div class="row"><label class="vh" for="cwd-${esc(s.n)}">Damage die</label><select class="u-wauto inp" id="cwd-${esc(s.n)}" data-cw="die" data-name="${esc(s.n)}" ${tid('edit-cw-die')}>${['', ...P.DICE_CHOICES].map((x) => `<option value="${x}"${cw.die === x ? ' selected' : ''}>${x || 'die?'}</option>`).join('')}</select><label class="vh" for="cws-${esc(s.n)}">Damage stat</label><select class="u-wauto inp" id="cws-${esc(s.n)}" data-cw="stat" data-name="${esc(s.n)}" ${tid('edit-cw-stat')}>${[
            ['', 'no stat'],
            ['STR', 'STR'],
            ['DEX', 'DEX'],
            ['CON', 'CON'],
            ['INT', 'INT'],
            ['CHA', 'CHA'],
          ]
            .map(([v, l]) => `<option value="${v}"${cw.stat === v ? ' selected' : ''}>${l}</option>`)
            .join(
              '',
            )}</select><label class="vh" for="cwr-${esc(s.n)}">Melee or ranged</label><select class="u-wauto inp" id="cwr-${esc(s.n)}" data-cw="range" data-name="${esc(s.n)}" ${tid('edit-cw-range')}>${['Melee', 'Ranged'].map((v) => `<option${(cw.range === 'Ranged' ? 'Ranged' : 'Melee') === v ? ' selected' : ''}>${v}</option>`).join('')}</select></div>`
        : ''
    }</div>
    <div class="stp"><button aria-label="${esc(s.n)} rank minus 1" data-act="skill-step" data-name="${esc(s.n)}" data-d="-1" ${tid('edit-skill-minus')}>−</button><input aria-label="${esc(s.n)} rank" inputmode="numeric" data-rank="${esc(s.n)}" data-name="${esc(s.n)}" ${tid('edit-skill-rank')} value="${s.rk}"><button aria-label="${esc(s.n)} rank plus 1" data-act="skill-step" data-name="${esc(s.n)}" data-d="1" ${tid('edit-skill-plus')}>+</button></div>
    <button class="u-rmx btn" aria-label="Remove ${esc(s.n)}" data-act="skill-remove" data-name="${esc(s.n)}" ${tid('edit-skill-remove')}>✕</button></div>`;
    })
    .join('')}</div>`;
  const addSk = `${st.untried.length ? `<div class="chips"><span class="sm mut">Tried untrained:</span>${st.untried.map((n) => `<button class="ch ai" data-act="untried" data-name="${esc(n)}" ${tid('untried-chip')}>${esc(n)}</button>`).join('')}</div>` : ''}
  <div class="fld"><label for="asn">Skill or spell</label><input class="inp" id="asn" list="askl" data-live="addSkill.name" ${tid('add-skill-name')} value="${esc(ui.addSkill.name)}" maxlength="60" autocomplete="off"><datalist id="askl">${R.SKILL_NAMES.concat(
    R.SPELL_NAMES,
  )
    .map((n) => `<option value="${esc(n)}">`)
    .join('')}</datalist></div>
  <div class="g2"><div class="fld"><label for="ass">Stat (own skills)</label><select class="inp" id="ass" data-live="addSkill.stat" ${tid('add-skill-stat')}>${['?', ...R.STATS].map((t) => `<option${ui.addSkill.stat === t ? ' selected' : ''}>${t}</option>`).join('')}</select></div><div class="fld"><label for="asr">Rank</label><input class="inp" id="asr" inputmode="numeric" data-live="addSkill.rank" ${tid('add-skill-rank')} value="${esc(ui.addSkill.rank)}"></div></div>
  ${ui.addSkill.msg ? `<div class="msg" ${tid('add-skill-msg')}>${esc(ui.addSkill.msg)}</div>` : ''}
  <button class="btn pri" data-act="add-skill" ${tid('add-skill-go')}>Add${ui.addSkill.name ? ' ' + esc(ui.addSkill.name) : ''} at Rank ${esc(ui.addSkill.rank || '1')}</button>`;
  let h = `${claimedPlayer() ? levelCardHtml(c) + partyStripHtml(c, true) : ''}<div class="cols"><div class="col"><div class="panel-h"><h2>${claimedPlayer() ? `${esc(sname(c))}'s sheet` : `Edit ${esc(sname(c))}`}</h2><span class="sv">Changes save as you go</span></div>
  <div class="g2"><div class="fld"><label for="en">Name</label><input class="inp" id="en" data-edit="name" ${tid('edit-name')} value="${esc(c.identity.name)}" maxlength="40"></div><div class="fld"><label for="eno">Crawler number</label><input class="inp" id="eno" data-edit="no" ${tid('edit-no')} value="${esc(c.identity.no)}" maxlength="40"></div>
  <div class="fld"><label for="esp">Species</label><input class="inp" id="esp" data-edit="species" ${tid('edit-species')} value="${esc(c.identity.species)}" maxlength="40"></div><div class="fld"><label for="epr">Pronouns</label><input class="inp" id="epr" data-edit="pronouns" ${tid('edit-pronouns')} value="${esc(c.identity.pronouns)}" maxlength="40"></div></div>
  <div class="h4"><h3>Track</h3></div>
  <div class="g2">${stepper('edit-level', 'Level', st.level, '', claimedPlayer())}${stepper('edit-floor', 'Floor', st.floor)}${stepper('edit-dr', 'DR', st.dr)}${stepper('edit-evade-buff', 'Evade buffs', st.evadeBuff)}${stepper('edit-health', 'Health (slots)', d.slotsNow)}${stepper('edit-mana', 'Mana', st.mana)}${stepper('edit-ai', 'AI Favor', st.aiFavor, '', claimedPlayer())}${stepper('edit-pop', 'Popularity', st.popularity)}</div>
  ${claimedPlayer() ? `<p class="sm mut" id="edit-dm-raises" ${tid('edit-dm-raises')}>Your DM raises these.</p>` : ''}
  <p class="sm mut">Popularity shows on Status from Floor 2.</p>
  <div class="g2">${stepper('edit-standing', 'Standing modifier', st.standing.v)}<div class="fld"><label for="esn">Standing note</label><input class="inp" id="esn" data-edit="standing-note" ${tid('edit-standing-note')} value="${esc(st.standing.note)}" maxlength="120" placeholder="e.g. Minor Injury"></div></div>
  <div class="h4"><h3>Stats</h3></div>
  <div class="stats num"><span class="sm mut">Stat</span><span class="sm mut">Unenhanced</span><span class="sm mut">Enhanced</span><span class="sm mut">Mod</span>
  ${R.STATS.map((t) => `<b>${t}</b><input class="inp" aria-label="${t} unenhanced" inputmode="numeric" data-stat="${t}" data-which="base" ${tid(`edit-stat-${t}-base`)} value="${c.stats[t].base}"><input class="inp" aria-label="${t} enhanced" inputmode="numeric" data-stat="${t}" data-which="enh" ${tid(`edit-stat-${t}-enh`)} value="${c.stats[t].enh}"><b ${tid(`edit-stat-${t}-mod`)}>${sg(d.mods[t])}</b>`).join('')}</div>
  <p class="sm mut">The enhanced score (unenhanced + gear, spells, buffs) drives the mod and everything below. Changing the unenhanced score moves the enhanced one by the same amount.</p>
  <div class="chips"><span class="ch" ${tid('edit-slot-value')}>Slot value ${d.slotValue}</span><span class="ch" ${tid('edit-health-max')}>Health ${d.health}</span><span class="ch" ${tid('edit-max-mana')}>Max mana ${d.maxMana}</span><span class="ch" ${tid('edit-evade')}>Evade d20 ${sg(d.evadeBonus)}</span></div>
  ${baggageHtml(c)}
  </div><div class="col">
  ${
    player
      ? sheetFold('skills', `Skills · ${c.skills.length}`, skills, unspentOf(c) > 0)
      : `<div class="h4"><h3>Skills (${c.skills.length})</h3></div>
  ${skills}`
  }
  ${advHtml(c)}${!pm || isGm() ? lvlHtml(c) : ''}
  ${
    player
      ? sheetFold(
          'add',
          `Add a skill · ${st.untried.length ? st.untried.length + ' tried untrained' : 'skills and spells'}`,
          addSk,
        )
      : `<div class="card"><div class="h4"><h3>Add a skill</h3></div>
  ${addSk}</div>`
  }
  <button class="btn col" data-act="undo" ${tid('edit-undo')} ${last ? '' : 'disabled'}>Undo<small>${last ? esc(last.label) : 'nothing yet'}</small></button>
  ${
    claimedPlayer()
      ? ''
      : `<div class="h4"><h3>Move ${esc(sname(c))} to another device</h3></div>
  <div class="fld"><label for="exc">Export code</label><textarea class="inp" id="exc" readonly ${tid('export-code')}>${esc(exportOf(c))}</textarea></div>
  <div class="row"><button class="btn pri" data-act="export-copy" ${tid('export-copy')}>Copy</button>${ui.exportMsg ? `<span class="sm" ${tid('export-msg')} role="status">${esc(ui.exportMsg)}</span>` : ''}</div>
  <p class="sm mut">Carries stats, skills, health, mana, AI Favor, DR, standing, ticks, tried-untrained and reminders. The roll log stays here. On the new device: Party → paste.</p>`
  }
  ${mayRemove(c) ? `<button class="btn red" data-act="remove" ${tid('remove-crawler')} ${removing ? 'disabled aria-busy="true"' : ''}>${removing ? 'Deleting…' : pm ? `Delete ${esc(sname(c))}…` : `Remove ${esc(sname(c))} from this device…`}</button>${ui.removeMsg ? `<div class="msg" role="status" ${tid('remove-msg')}>${esc(ui.removeMsg)}</div>` : ''}` : ''}
  </div></div>${claimedPlayer() && c.id === myCrawler() && clockT() ? clockSheet() : ''}${claimedPlayer() ? crawlerCodeCard(c, true) : ''}`;
  return h;
}
// Spec GC: the Floor clock tile near the bottom of the player's own Sheet tab (starts minimised), just above the
// character code fold, which stays last (W1-AC6)
function clockSheet() {
  return `<div class="clk-sheet">${clockT().html()}</div>`;
}
// Spec Z2-AC4: who sees Delete on the Sheet tab: everyone on this device; in a party the GM on every crawler, and the
// crawler's owner (a claimed player, or a GM on their own crawler)
const mayRemove = (c) => !pm || isGm() || (!!c && myCrawler() === c.id);
let removing = false; // a remove the pop-up approved is on its way (Z1-AC5)
// The approve pop-up (spec Z1, Z2-AC4); on the ack a player on the table goes to /play/, the GM stays on the party
async function askRemove(c) {
  if (!c || removing || !mayRemove(c)) return;
  const id = c.id;
  const name = sname(c);
  const st = pm && pm.store && pm.store.state();
  const party = (st && st.party && st.party.name) || 'the game';
  ui.removeMsg = '';
  const ok = await DCCConfirm.ask({
    title: `Delete ${name}?`,
    lines: pm
      ? [
          `${name} is removed from ${party} for everyone, with their sheet, gear and roll log.`,
          'This cannot be undone. Copy the export code first if you might want them back.',
        ]
      : [
          `${name} and their roll log are removed from this device.`,
          'This cannot be undone. Copy the export code first if you might want them back.',
        ],
    approveTid: 'remove-confirm',
    cancelTid: 'remove-cancel',
  });
  if (!ok || !recs.some((r) => r.id === id)) return;
  const player = !!pm && !isGm();
  const done = () => {
    removing = false;
    if (ui.cur === id) ui.cur = recs[0] ? recs[0].id : null;
    ui.tab = 'party';
    res = null;
    if (ui.logFilter === id) ui.logFilter = 'all';
    saveUi();
    toast(pm ? 'Deleted' : 'Removed');
    if (player && onTableApp()) location.assign('/play/');
  };
  const failed = () => {
    removing = false;
    ui.removeMsg = `Couldn't delete ${name}. Nothing changed. Try again.`;
    render();
  };
  if (pm) {
    removing = true;
    render();
  }
  doOp({ type: 'remove', cid: id }, done, failed);
  render();
}
// Manual edits (B15) are `edit` ops on a closed list of fields; nothing is sent when the value doesn't change
function editField(f, raw, delta) {
  const c = cur();
  if (!c) return;
  const st = c.state,
    d = P.derive(c);
  const num = (v, lo, hi) => clamp(delta !== undefined ? v + delta : toInt(raw, v), lo, hi);
  const text = (was) => ({ value: String(raw).trim().slice(0, 40), was });
  const F = {
    'edit-level': () => ({ field: 'level', value: num(st.level, 1, 99), was: st.level }),
    'edit-floor': () => ({ field: 'floor', value: num(st.floor, 1, 99), was: st.floor }),
    'edit-dr': () => ({ field: 'dr', value: num(st.dr, 0, 999), was: st.dr }),
    'edit-evade-buff': () => ({ field: 'evadeBuff', value: num(st.evadeBuff, -99, 99), was: st.evadeBuff }),
    'edit-health': () => ({ field: 'slotsLost', value: 10 - num(d.slotsNow, 0, 10), was: st.slotsLost }),
    'edit-mana': () => ({ field: 'mana', value: num(st.mana, 0, d.maxMana), was: st.mana }),
    'edit-ai': () => ({ field: 'aiFavor', value: num(st.aiFavor, 0, 999), was: st.aiFavor }),
    'edit-pop': () => ({ field: 'popularity', value: num(st.popularity, 0, 999999), was: st.popularity }),
    'edit-standing': () => ({ field: 'standing', value: num(st.standing.v, -99, 99), was: st.standing.v }),
    'standing-note': () => ({ field: 'standingNote', value: String(raw).slice(0, 120), was: st.standing.note }),
    name: () => Object.assign({ field: 'name' }, text(c.identity.name)),
    no: () => Object.assign({ field: 'no' }, text(c.identity.no)),
    species: () => Object.assign({ field: 'species' }, text(c.identity.species)),
    pronouns: () => Object.assign({ field: 'pronouns' }, text(c.identity.pronouns)),
  };
  BAGGAGE.forEach(([id, g, k]) => {
    F['bg-' + id] = () => ({ field: g + ':' + k, value: String(raw).trim().slice(0, 400), was: baggageOf(c, g, k) });
  });
  const fn = own(F, f);
  if (!fn) return;
  const e = fn();
  if (e.value === e.was || (e.field === 'name' && !e.value)) return;
  doOp({ type: 'edit', cid: c.id, field: e.field, value: e.value });
}
function editStat(t, which, raw) {
  const c = cur();
  if (!c) return;
  const v = clamp(toInt(raw, c.stats[t][which]), 0, 999);
  if (v === c.stats[t][which]) return;
  doOp({ type: 'edit', cid: c.id, field: (which === 'base' ? 'statBase:' : 'statEnh:') + t, value: v });
}
// A skill's rank (B15-AC1): 0 to 15, Heal at most 1
function rankTo(name, v) {
  const c = cur(),
    s = c && c.skills.find((x) => x.n === name);
  if (!s) return;
  const w = clamp(v, 0, s.n === 'Heal' ? 1 : 15);
  if (w !== s.rk) doOp({ type: 'edit', cid: c.id, field: 'skillRank:' + name, value: w });
}
const RESERVED = ['__proto__', 'constructor', 'prototype'];
function addSkill() {
  const c = cur();
  if (!c) return;
  const a = ui.addSkill,
    raw = String(a.name || '')
      .trim()
      .slice(0, 60);
  if (!raw) {
    a.msg = 'Type a skill or spell name.';
    return;
  }
  const bookN = R.SKILL_NAMES.find((n) => n.toLowerCase() === raw.toLowerCase()),
    spellN = R.SPELL_NAMES.find((n) => n.toLowerCase() === raw.toLowerCase());
  const name = bookN || spellN || raw;
  if (RESERVED.indexOf(name) >= 0) {
    a.msg = "That name can't be used for a skill. Pick another.";
    return;
  }
  if (c.skills.some((s) => s.n.toLowerCase() === name.toLowerCase())) {
    a.msg = 'Already on the sheet. Change its rank above.';
    return;
  }
  if (c.skills.length >= P.LIMITS.skills) {
    a.msg = `A sheet holds at most ${P.LIMITS.skills} skills. Remove one first.`;
    return;
  }
  const rk = clamp(toInt(a.rank, 1), 0, 15);
  const stat = R.STATS.indexOf(a.stat) >= 0 ? a.stat : '?';
  doOp({ type: 'skillAdd', cid: c.id, name, stat, rank: rk }, () => {
    ui.addSkill = { name: '', stat: '?', rank: '1', msg: '' };
  });
}
function addReminder(c, t, on) {
  const r = P.addReminder(c, t, on);
  if (JSON.stringify(r.state.reminders) !== JSON.stringify(c.state.reminders))
    doOp({ type: 'reminderAdd', cid: c.id, text: t, on: !!on });
}
async function copyText(text, el) {
  try {
    await navigator.clipboard.writeText(text);
    return 'Copied.';
  } catch (e) {
    if (el) {
      el.focus();
      el.select();
    }
    return 'Copying was blocked here. The code is selected: copy it yourself.';
  }
}

// ---------------------------------------------------------------- 6 log (B10)
// The All list is the roll feed (P3-AC1): DCCEffects.feed over every crawler's log, newest 50, each row marked app or
// typed with who acted. The rows are the feed panel's own (DCCFeedView), read from the store's state (oldest first).
function panelState() {
  const st = pm ? pm.store && pm.store.state() : store.state();
  if (!st) return { crawlers: [], logs: {} };
  return {
    crawlers: st.crawlers.map((c) =>
      pm ? { rec: c.rec, ver: c.ver, claimed: !!c.claimed } : { rec: c.rec, ver: c.ver },
    ),
    logs: st.logs,
  };
}
function logHtml() {
  const f = ui.logFilter;
  const all = DCCFeedView.rows(panelState(), f === 'all' ? '' : f);
  return `<div class="panel-h"><h2>Roll log</h2><span class="sv">last 50</span></div>
  <div class="u-segfit seg" role="group" aria-label="Show rolls for"><button aria-pressed="${f === 'all'}" data-act="log-filter" data-id="all" ${tid('log-filter-all')}>All</button>${recs.map((r) => `<button aria-pressed="${f === r.id}" data-act="log-filter" data-id="${esc(r.id)}" ${tid('log-filter')}>${esc(sname(r))}</button>`).join('')}</div>
  ${all.length ? `<div class="lg">${all.map((e) => DCCFeedView.rowHtml(e, 'log-row')).join('')}</div>` : `<p class="msg gm" ${tid('log-empty')}>No rolls yet.</p>`}`;
}

// ---------------------------------------------------------------- 7 gear, advancement and loot (spec K2, docs/KIT-UI.md)
// Every change is a K op through doOp (LocalStore here, the party store in a party), so undo, ver and the log work as
// for every other change. Refusals show in words in kit-msg, adv-msg or lvl-msg (never only a toast).
// Slot labels per layout (spec K3 decision (4), docs/KIT-UI.md "Equipment slots"): the biped's, and the quadruped's
// own where it differs
const SLOT_LABEL = {
  head: 'Head',
  face: 'Face',
  eyes: 'Eyes',
  ears: 'Ears',
  neck: 'Neck',
  cape: 'Cape',
  back: 'Back',
  torso: 'Torso',
  arms: 'Arms',
  wrist: 'Wrists',
  hands: 'Hands',
  held1: 'Hand 1',
  held2: 'Hand 2',
  ring: 'Rings',
  nipple: 'Nipple rings',
  piercing: 'Piercings',
  waist: 'Waist',
  legs: 'Legs',
  knees: 'Knees',
  feet: 'Feet',
  tail: 'Tail',
  other: 'Other',
};
const QUAD_LABEL = {
  face: 'Muzzle',
  neck: 'Collar',
  back: 'Saddle',
  torso: 'Body',
  arms: 'Front legs',
  wrist: 'Leg bands',
  hands: 'Front paws',
  held1: 'Mouth',
  held2: 'Carried',
  legs: 'Hind legs',
  feet: 'Hind paws',
};
const slotLabel = (slot, layout) => (layout === 'quadruped' && own(QUAD_LABEL, slot)) || own(SLOT_LABEL, slot) || slot;
// The doll (spec K3b decision (1)): a drawn figure with small slot boxes in a left and a right column of 11 rows each,
// and a thin leader line from each box to its body spot. The figure's units are the doll's own box: 100 wide, 170
// tall (the SVG stretches to the doll, and tracker.css places box row i at (i + 0.5) / 11 of the height, on the left
// or right, `box` wide), so lines and boxes always meet; `sx` narrows the drawing (and its spots) about x = 50. Rows are ordered so that no two leader lines cross. The biped
// stands facing us; the quadruped stands sideways, head end left. The biped's tail row stays empty while no tail is worn.
const DOLL_ROWS = 11,
  DOLL_H = 170;
const DOLL_FIG = {
  biped: {
    box: 31,
    sx: 0.9, // drawn 10% narrower about the centre line, so the boxes can be wider
    sy: 1,
    cy: 85,
    L: ['head', 'eyes', 'face', 'back', 'arms', 'torso', 'hands', 'held1', 'legs', 'tail', 'feet'],
    R: ['ears', 'piercing', 'cape', 'neck', 'nipple', 'wrist', 'ring', 'held2', 'waist', 'knees', 'other'],
    spot: {
      head: [47, 9],
      eyes: [46.6, 16.5],
      face: [47.5, 23.5],
      back: [38.5, 39],
      arms: [33.3, 58],
      torso: [45, 68],
      hands: [31.2, 91],
      held1: [34.5, 97.5],
      legs: [43.5, 108],
      tail: [50, 100],
      feet: [40.5, 163],
      ears: [58.2, 18.5],
      piercing: [52.8, 21.3],
      cape: [62.5, 37],
      neck: [53.5, 30],
      nipple: [55.5, 46],
      wrist: [68.6, 85],
      ring: [69.3, 92],
      held2: [66.5, 97.5],
      waist: [59.6, 82],
      knees: [55.6, 124],
      other: [56.5, 142],
    },
    shadow: [50, 167, 15, 1.8],
    back: [],
    body: [
      'M43,14.4 c-2.8,-0.4 -3.4,1.4 -3.4,3.1 s0.6,3.5 3.4,3.1 z',
      'M57,14.4 c2.8,-0.4 3.4,1.4 3.4,3.1 s-0.6,3.5 -3.4,3.1 z',
      'M46,25.66 L45.8,31 C42,32 38,32.5 35.5,35 C33.5,37 33,40 32.8,44 L31.6,64 L30.8,84 C30,88 30,93 31.5,96 C32.8,98.5 35.2,98 35.4,95.5 L35.6,86 L36.4,66 L37.6,47 C38.8,58 40.6,68 41.2,77 C40,81 39.4,85 39.6,90 L40.8,122 L42.2,155 C41,158 37.6,160 37.6,163.5 C37.6,165.5 39,166 41,166 L47,166 L47.4,156 L48,123 L49.2,96 Q50,94.5 50.8,96 L52,123 L52.6,156 L53,166 L59,166 C61,166 62.4,165.5 62.4,163.5 C62.4,160 59,158 57.8,155 L59.2,122 L60.4,90 C60.6,85 60,81 58.8,77 C59.4,68 61.2,58 62.4,47 L63.6,66 L64.4,86 L64.6,95.5 C64.8,98 67.2,98.5 68.5,96 C70,93 70,88 69.2,84 L68.4,64 L67.2,44 C67,40 66.5,37 64.5,35 C62,32.5 58,32 54.2,31 L54,25.66 A8,10 0 0 1 46,25.66 Z',
      'M50,7 a8,10 0 1 0 0.01,0 Z',
    ],
    marks: ['M41.4,77.6 Q50,80.2 58.6,77.6'],
  },
  quadruped: {
    box: 27,
    sx: 1,
    sy: 1.25, // drawn taller about y = cy: a long-legged animal, so the figure fills more of the doll
    cy: 84,
    L: ['ears', 'head', 'eyes', 'face', 'piercing', 'held1', 'neck', 'arms', 'waist', 'wrist', 'hands'],
    R: ['cape', 'torso', 'back', 'tail', 'held2', 'other', 'legs', 'knees', 'feet', 'nipple', 'ring'],
    spot: {
      ears: [40, 57],
      head: [41.5, 62.5],
      eyes: [37.2, 64.4],
      face: [33.5, 66.6],
      piercing: [30.2, 68.4],
      held1: [32.6, 71.3],
      neck: [43.4, 69.5],
      arms: [44, 95],
      waist: [49, 88.5],
      wrist: [44, 104],
      hands: [44.3, 112.6],
      cape: [50, 74],
      torso: [53, 81],
      back: [58, 73.6],
      tail: [69.6, 65.5],
      held2: [61.5, 79.5],
      other: [57, 84],
      legs: [63.8, 90],
      knees: [64.8, 99],
      feet: [65.2, 112.6],
      nipple: [56.5, 89],
      ring: [61.8, 112.6],
    },
    shadow: [53, 122.4, 19, 1.8],
    // The far legs, drawn first, behind the body, in a walking stance
    back: [
      'M49.4,89.6 C50.4,95 51.6,102 52.8,110.6 C53.4,112.6 54.4,113.6 55.6,113.6 L57.4,113.6 C58.2,113.6 58.2,112.6 57.2,111.8 L55.8,110.4 C55,103 54,96 53.6,89.4 Z',
      'M56.2,89 C56.4,94 56.2,99 55.4,103.4 L54.6,111 C54.4,112.8 53.6,113.6 52.4,113.6 L50.6,113.6 C49.8,113.6 49.8,112.6 50.8,112 L51.6,110.8 L52.2,103 C52.6,98 52.4,93 52.4,89.2 Z',
    ],
    body: [
      'M29.8,68.5 C29.9,66.8 31.4,65.6 33.4,65 L35.4,64.2 C36.4,62.4 37.2,61.2 38.4,60.4 L40.2,53.8 L43.2,59.6 C44,60.2 44.4,61 44.6,61.8 C46,66 47.4,69.6 50,71.6 C54,72 58,72.2 61,72.4 C62.6,72.6 64,73 64.8,73.8 C65.4,74.2 65.8,74.6 66,75 C68,72 69.4,68 70.2,63.6 C70.8,63.4 71.4,63.8 71.3,64.6 C70.6,69 69,73.4 67,77.2 C67.8,80.6 67.6,84.4 66.4,87 C66.6,91 66.8,95 66.6,99 L66,111.4 C66.4,113.2 65.6,113.8 64.6,113.8 L61,113.8 C60.2,113.8 60.2,112.6 61.2,112 L61.6,111.6 L62.4,100 C62.4,97 61.8,94 60.8,92 C60.4,91 59.8,90.2 59,89.6 C56,88.4 52,89.6 48.6,90.4 C48,94 47.6,97 47.4,100 L47,111.4 C47.4,113.2 46.6,113.8 45.6,113.8 L42.2,113.8 C41.4,113.8 41.4,112.6 42.4,112 L43,111.6 L43.2,100 C43.2,97 42.8,94.4 42.2,92 C40.4,88 39.8,83 40.2,79 C39.6,76 38,74.2 36,73.2 C34.2,72.4 32.4,71.6 31.2,70.8 C30.2,70.2 29.6,69.6 29.8,68.5 Z',
    ],
    marks: ['M31.4,70.6 Q33,70.4 34.6,69.4'],
    eye: [37.2, 64.4],
  },
};
// The doll's boxes in reading order (row by row, left then right): the DOM order, so Tab follows the figure top down
const DOLL = {};
Object.keys(DOLL_FIG).forEach((k) => {
  const f = DOLL_FIG[k];
  DOLL[k] = f.L.flatMap((s, i) => [s, f.R[i]]);
});
// Generic example names per slot, offered while typing (spec K3 decision (6)): plain nouns, nothing from the books
const SLOT_HINTS = {
  head: ['Helmet', 'Hat', 'Bandana', 'Hood', 'Headband'],
  face: ['Mask', 'Visor', 'Veil', 'Face paint'],
  eyes: ['Sunglasses', 'Goggles', 'Eyepatch', 'Monocle'],
  ears: ['Earrings', 'Ear cuff', 'Earmuffs'],
  neck: ['Collar', 'Necklace', 'Scarf', 'Amulet', 'Pendant'],
  cape: ['Cape', 'Cloak', 'Poncho'],
  back: ['Backpack', 'Quiver', 'Saddlebags', 'Satchel'],
  torso: ['Vest', 'Jacket', 'Chest plate', 'Harness', 'Shirt'],
  arms: ['Bracers', 'Elbow pads', 'Arm guards', 'Sleeves'],
  wrist: ['Bracelet', 'Watch', 'Wristband', 'Leg band'],
  hands: ['Gloves', 'Mittens', 'Gauntlets', 'Paw pads'],
  held1: ['Torch', 'Shield', 'Lantern', 'Walking stick', 'Frying pan'],
  held2: ['Torch', 'Shield', 'Lantern', 'Walking stick', 'Frying pan'],
  ring: ['Ring', 'Toe ring', 'Thumb ring'],
  nipple: ['Nipple ring', 'Nipple bar'],
  piercing: ['Nose ring', 'Eyebrow stud', 'Lip ring', 'Tongue stud'],
  waist: ['Belt', 'Sash', 'Tool belt'],
  legs: ['Trousers', 'Leggings', 'Shin guards', 'Skirt'],
  knees: ['Kneepads', 'Knee brace'],
  feet: ['Boots', 'Sandals', 'Sneakers', 'Socks'],
  tail: ['Tail ribbon', 'Tail ring', 'Tail bow'],
  other: ['Patch', 'Tattoo', 'Badge', 'Charm'],
};
const HELD = ['held1', 'held2'];
// Spec W2-A AC2: the Add an item form's "When used" fields (kui.add.u*)
const USE_BLANK = () => ({
  uEffect: '',
  uDice: '',
  uType: '',
  uTargets: '',
  uArea: false,
  uDebuff: '',
  uRounds: '',
  uRank: '',
});
const capWord = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : '');
const kui = {
  cid: null,
  msg: '',
  sort: 'name', // the Carried list's order (spec K3b decision (3)): a view setting for this page session
  menu: null, // the item id whose action menu is open (one at a time)
  menuFocus: null, // after the next render: 'acts' focuses the open menu's first action, else an item id's ⋯ button
  preview: null, // { type: 'equip' | 'give', itemId, slot, to }
  add: { name: '', kind: 'gear', slot: 'none', qty: '1', weight: 'none', ...USE_BLANK() },
  code: '',
  pos: null, // the doll cell whose sheet is open (a slot id)
  posMsg: '',
  posName: '',
  posWeight: 'none',
  posFit: '',
  adv: null, // the last check's result for this crawler: { rolls, learned }
  advMsg: '',
  advLearn: '',
  advAsk: null, // typed dice asked for: { when, names, vals }
  lvl: { reason: 'hours', n: '1', boss: '1', adjust: '0', d2: false, all: false },
  lvlMsg: null,
  lvlAsk: false, // spec ZB4-AC4: Level up's inline confirm is showing
  addOpen: false, // spec ZA5-AC3: the Add an item fold; an add or an error leaves it open
};
// Messages, the open preview and the last check's rows belong to one crawler
function kitFor(c) {
  if (!c || kui.cid === c.id) return;
  Object.assign(kui, {
    cid: c.id,
    msg: '',
    menu: null,
    menuFocus: null,
    preview: null,
    code: '',
    pos: null,
    posMsg: '',
    posName: '',
    posFit: '',
    adv: null,
    advMsg: '',
    advLearn: '',
    advAsk: null,
    lvlMsg: null,
    lvlAsk: false,
  });
}
const kitOf = (c) => c.kit || DCCKit.empty();
const isWorn = (at) => !!own(SLOT_LABEL, at);
// The doll's layout: a view setting by crawler (spec K3 decision (4)), kept on this device (spec ZA7-AC3) in
// localStorage KIT_LAYOUT + id and read each time the Gear tab draws; quadruped for an animal when none is kept.
// kitLayouts holds a choice only while this device can't store it.
const KIT_LAYOUT = 'dcc.kit.layout.';
const kitLayouts = {};
const LAYOUTS = ['biped', 'quadruped'];
function kitLayout(c) {
  if (LAYOUTS.indexOf(own(kitLayouts, c.id)) >= 0) return kitLayouts[c.id];
  const kept = lsGet(KIT_LAYOUT + c.id);
  if (LAYOUTS.indexOf(kept) >= 0) return kept;
  return c.identity && c.identity.animal ? 'quadruped' : 'biped';
}
function setKitLayout(c, lay) {
  if (lsSet(KIT_LAYOUT + c.id, lay)) delete kitLayouts[c.id];
  else kitLayouts[c.id] = lay;
}
// An item fits a slot: its own slot, or either hand for a held item (as DCCKit.equip checks)
const fitsSlot = (it, slot) => it.slot === slot || (HELD.indexOf(it.slot) >= 0 && HELD.indexOf(slot) >= 0);
// A refusal code in words, by op (docs/KIT-UI.md: kit-msg, adv-msg, lvl-msg)
function kitRefusal(op, code, c) {
  if (code === null || code === undefined) return 'Not saved: this crawler changed in another tab.';
  const t = op.type;
  if (code === 'cap') {
    if (t === 'stow' || t === 'hotSpell') return 'Hotlist is full';
    if (t === 'equip') return 'No room: at most 10 accessories, one belt and one cape';
    if (t === 'itemGive') return "The other crawler's kit is full (100 items)";
    if (t === 'advance') return 'The sheet already holds 100 skills';
    return 'The kit is full (100 items)';
  }
  if (code === 'invalid') {
    if (t === 'itemAdd') return op.code !== undefined ? 'Not a valid item code' : 'That item is not valid';
    if (t === 'equip') return "That item doesn't go in that slot";
    if (t === 'itemUse')
      return c && c.state.inCombat && c.state.actions < 1 ? 'No actions left this round' : "That item can't be used";
    if (t === 'wealth') return 'That would go below 0 or past the cap';
    if (t === 'advance') return 'Nothing ticked to check';
    if (t === 'levelUp') return 'No level to add (Level 99 is the most)';
    if (t === 'hotSpell') return 'That spell is not on the sheet';
    return "That can't be done";
  }
  if (code === 'not_found')
    return t === 'itemGive' || t === 'levelUp' ? 'That crawler is no longer here' : 'That item is gone';
  if (code === 'forbidden') return "That isn't yours to change";
  if (code === 'stale') return 'Changed on another device first: check it and try again';
  if (code === 'mana' || code === 'dying') return own(REFUSED, code);
  return "That can't be done right now";
}
function kitSend(area, op, ok) {
  const c = cur();
  const set = (t, kind) => {
    if (area === 'kit') kui.msg = t;
    else if (area === 'pos') kui.posMsg = t;
    else if (area === 'adv') kui.advMsg = t;
    else kui.lvlMsg = t ? { kind, t } : null;
  };
  set('');
  doOp(
    op,
    (out) => {
      if (ok) ok((out && out.result) || {});
    },
    (code) => set(kitRefusal(op, code, c), 'error'),
    true,
  );
}

// The Carried list's order (spec K3b decision (3)): Name A-Z; Type (kind, then name); Effect (first effect word A-Z,
// then name, none last); Bonus (biggest first, then name, none last). Ties keep the kit's own order.
const KIT_SORTS = [
  ['name', 'Name'],
  ['type', 'Type'],
  ['effect', 'Effect'],
  ['bonus', 'Bonus'],
  ['weight', 'Weight'],
];
const bandRank = (it) => DCCKit.WEIGHTS.findIndex((w) => w.id === (it && it.weight));
const bandName = (it) => (DCCKit.WEIGHTS.find((w) => w.id === (it && it.weight)) || {}).name || '';
// Spec K3c decision (4): the reminder for an item this crawler can't lift, '' when it is fine
function heavyText(c, it) {
  if (!it || !it.weight || DCCKit.liftOk(c, it)) return '';
  const need = DCCKit.liftNeed(it);
  return need === null ? "Can't be lifted by anyone" : 'Too heavy to lift: needs STR ' + need;
}
function heavyMsg(c, it) {
  if (!it || !it.weight || DCCKit.liftOk(c, it)) return '';
  const need = DCCKit.liftNeed(it);
  return need === null ? `${it.name}: can't be lifted by anyone` : `${it.name}: too heavy to lift (needs STR ${need})`;
}
const weightSelect = (id, tidName, key, cur) =>
  `<div class="fld"><label for="${id}">Weight</label><select class="inp" id="${id}" data-kv="${key}" ${tid(tidName)}><option value="none"${cur === 'none' ? ' selected' : ''}>Not set</option>${DCCKit.WEIGHTS.map((w) => `<option value="${w.id}"${cur === w.id ? ' selected' : ''}>${esc(w.name)}</option>`).join('')}</select></div>`;
const byText = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });
function kitSorted(c) {
  const by = kui.sort,
    rows = kitOf(c).items.map((e, i) => ({ e, i, t: DCCKit.traits(e.item) })),
    name = (a, b) => byText(a.e.item.name, b.e.item.name) || a.i - b.i,
    cmp = {
      type: (a, b) => byText(capWord(a.e.item.kind), capWord(b.e.item.kind)),
      effect: (a, b) =>
        !a.t.effects.length || !b.t.effects.length
          ? !a.t.effects.length - !b.t.effects.length
          : byText(a.t.effects[0], b.t.effects[0]),
      bonus: (a, b) =>
        a.t.bonus === null || b.t.bonus === null ? (a.t.bonus === null) - (b.t.bonus === null) : b.t.bonus - a.t.bonus,
      // Weight (spec K3c decision (5)): heaviest band first, none last
      weight: (a, b) => bandRank(b.e.item) - bandRank(a.e.item),
    }[by];
  return rows.sort((a, b) => (cmp && cmp(a, b)) || name(a, b));
}
// An item's effect and bonus as the row's muted line shows them: 'Protection +3', 'STR, Dodge +2', '+1'
// Spec W2-A AC2: "When used" in the Add an item form, only the fields the effect uses
const USE_EFFECT_NAMES = [
  ['', 'None'],
  ['heal', 'Heal'],
  ['mana', 'Mana'],
  ['damage', 'Damage'],
  ['debuff', 'Debuff'],
];
const USE_TARGET_NAMES = [
  ['self', 'Self only'],
  ['allies', 'Self or another crawler'],
  ['enemies', 'Enemies'],
  ['any', 'Anyone'],
];
function addUseHtml() {
  const a = kui.add,
    e = a.uEffect,
    opt = (list, v) =>
      list.map(([k, l]) => `<option value="${k}"${v === k ? ' selected' : ''}>${esc(l)}</option>`).join('');
  const tg = a.uTargets || USE_TARGETS_DEFAULT(e);
  let h = `<fieldset class="ft-use" ${tid('kit-add-use')}><legend>When used</legend><div class="g2"><div class="fld"><label for="kue">Effect</label><select class="inp" id="kue" data-kv="add.uEffect" ${tid('kit-add-use-effect')}>${opt(USE_EFFECT_NAMES, e)}</select></div>`;
  if (e)
    h += `<div class="fld"><label for="kut">Targets</label><select class="inp" id="kut" data-kv="add.uTargets" ${tid('kit-add-use-targets')}>${opt(USE_TARGET_NAMES, tg)}</select></div>`;
  if (e && e !== 'debuff')
    h += `<div class="fld"><label for="kud">Dice</label><input class="inp" id="kud" data-kv="add.uDice" ${tid('kit-add-use-dice')} value="${esc(a.uDice)}" maxlength="12" placeholder="${e === 'damage' ? '1d6+2' : '2d4'}" autocomplete="off"></div>`;
  if (e === 'damage')
    h += `<div class="fld"><label for="kuy">Damage type</label><input class="inp" id="kuy" data-kv="add.uType" ${tid('kit-add-use-type')} value="${esc(a.uType)}" maxlength="40" placeholder="Piercing" autocomplete="off"></div>`;
  if (e === 'damage' && a.kind === 'scroll')
    h += `<div class="fld"><label for="kuk">Scroll rank (blank: 1)</label><input class="inp" id="kuk" inputmode="numeric" data-kv="add.uRank" ${tid('kit-add-use-rank')} value="${esc(a.uRank)}" placeholder="1"></div>`;
  if (e === 'debuff')
    h += `<div class="fld"><label for="kub">Debuff</label><select class="inp" id="kub" data-kv="add.uDebuff" ${tid('kit-add-use-debuff')}>${opt(
      FX.CATALOGUE.map((d) => [d.id, d.name]),
      a.uDebuff || FX.CATALOGUE[0].id,
    )}</select></div><div class="fld"><label for="kur">Rounds (0: not timed)</label><input class="inp" id="kur" inputmode="numeric" data-kv="add.uRounds" ${tid('kit-add-use-rounds')} value="${esc(a.uRounds)}" placeholder="0"></div>`;
  h += '</div>';
  if (e === 'damage' || e === 'debuff')
    h += `<label class="ft-chk"><input type="checkbox" data-kv="add.uArea" ${tid('kit-add-use-area')}${a.uArea ? ' checked' : ''}> Area: hits every target picked</label>`;
  return h + '</fieldset>';
}
// The item's `use` from the form, undefined for None, or a message saying what to fix
function addUse(a) {
  const e = a.uEffect;
  if (!e) return undefined;
  const u = {
    effect: e,
    targets: USE_TARGET_NAMES.some(([k]) => k === a.uTargets) ? a.uTargets : USE_TARGETS_DEFAULT(e),
  };
  if (e !== 'debuff') {
    const d = String(a.uDice || '')
      .trim()
      .replace(/\s+/g, '');
    const pd = DCCLibrary.parseDice ? DCCLibrary.parseDice(d) : { ok: !!d };
    if (!d || !pd.ok || !pd.count) return 'When used: type the dice, like 2d4 or 1d6+2';
    u.dice = d;
  }
  if (e === 'damage') {
    const t = String(a.uType || '')
      .trim()
      .slice(0, 40);
    if (t) u.damageType = t;
    // W2-D AC2: a damage scroll's cast rank, 1..15 (blank: rank 1, left out)
    if (a.kind === 'scroll' && String(a.uRank).trim() !== '') u.rank = clamp(toInt(a.uRank, 1), 1, 15);
  }
  if (e === 'damage' || e === 'debuff') u.area = !!a.uArea;
  if (e === 'debuff') {
    u.debuff = FX.find(a.uDebuff) ? a.uDebuff : FX.CATALOGUE[0].id;
    if (String(a.uRounds).trim() !== '') u.rounds = clamp(toInt(a.uRounds, 0), 0, 99);
  }
  return u;
}
function traitText(t) {
  const b = t.bonus === null ? '' : t.bonus < 0 ? '−' + -t.bonus : '+' + t.bonus;
  return [t.effects.join(', '), b].filter(Boolean).join(' ');
}

function kitHtml(c) {
  kitFor(c);
  const k = kitOf(c),
    L = DCCKit.LIMITS,
    hot = DCCKit.hotlist(c),
    cap = DCCKit.hotlistCap(c),
    full = hot.length >= cap,
    notes = DCCKit.notes(c),
    others = recs.some((r) => r.id !== c.id),
    acc = k.items.filter((e) => DCCKit.ACCESSORY_SLOTS.indexOf(e.at) >= 0),
    spells = c.skills.filter((s) => s.kind === 'Spell');
  const money = (f, label) =>
    `<div class="fld"><label for="kit-${f}">${label}</label><div class="stp"><button aria-label="${label} minus 1" data-act="kit-w" data-f="${f}" data-d="-1" ${tid('kit-' + f + '-minus')}${k[f] <= 0 ? ' disabled' : ''}>−</button><input id="kit-${f}" inputmode="numeric" data-kitw="${f}" ${tid('kit-' + f)} value="${k[f]}"><button aria-label="${label} plus 1" data-act="kit-w" data-f="${f}" data-d="1" ${tid('kit-' + f + '-plus')}${k[f] >= L[f] ? ' disabled' : ''}>+</button></div></div>`;
  const lay = kitLayout(c);
  const itemRow = ({ e, t }) => {
    const it = e.item,
      where = e.at === 'pack' ? 'Pack' : e.at === 'hot' ? 'Hotlist' : 'Worn: ' + slotLabel(e.at, lay),
      tier = (DCCLibrary.TIERS.find((x) => x.id === it.tier) || { name: it.tier }).name,
      meta = [
        tier,
        capWord(it.kind),
        where,
        e.qty > 1 ? '×' + e.qty : '',
        it.uses > 0 && e.left !== undefined ? `${e.left}/${it.uses} uses left` : '',
        traitText(t),
        useText(it.use),
        bandName(it),
      ].filter(Boolean),
      heavy = heavyText(c, it),
      n = esc(it.name),
      id = esc(e.id),
      open = kui.menu === e.id,
      dis = (ok) => (ok ? '' : ' disabled'),
      b = (a, label, ok) =>
        `<button class="btn" data-act="kit-${a}" data-id="${id}" aria-label="${label} ${n}" ${tid('kit-item-' + a)}${dis(ok)}>${label}</button>`;
    const canEquip = it.slot !== 'none' && (HELD.indexOf(it.slot) >= 0 || e.at !== it.slot),
      canUse = it.kind === 'consumable' || it.kind === 'scroll' || it.uses > 0;
    const acts = open
      ? `<div class="kacts" id="kia-${id}" role="group" aria-label="Actions for ${n}" ${tid('kit-item-acts')}>${b('equip', 'Equip', canEquip)}${b('hot', 'Hotlist', e.at !== 'hot' && !full)}${b('pack', 'Pack', e.at !== 'pack')}${b('use', 'Use', canUse)}${b('give', 'Give', others)}${b('drop', 'Drop', true)}</div>`
      : '';
    return `<div class="li kit-it${open ? ' open' : ''}${isWorn(e.at) ? ' worn' : ''}" ${tid('kit-item')} data-id="${id}"><div class="kit-tx"><span class="kit-nm" ${tid('kit-item-name')}>${n}</span><span class="sm mut kit-mt" ${tid('kit-item-meta')}>${meta.map(esc).join(' · ')}</span>${heavy ? `<span class="sm kit-hv" ${tid('kit-item-heavy')}>${esc(heavy)}</span>` : ''}${e.note ? `<span class="sm kit-no">${esc(e.note)}</span>` : ''}${open ? aiSayHtml(it) : ''}</div><button class="btn kit-mn" data-act="kit-menu" data-id="${id}" data-k="${id}" aria-label="Actions for ${n}" aria-expanded="${open}"${open ? ` aria-controls="kia-${id}"` : ''} ${tid('kit-item-menu')}>⋯</button>${acts}</div>`;
  };
  const sorted = kitSorted(c),
    sortSel = `<div class="ksort"><label for="ksort">Sort</label><select class="inp" id="ksort" data-kitsort="1" ${tid('kit-sort')}>${KIT_SORTS.map(([v, t]) => `<option value="${v}"${kui.sort === v ? ' selected' : ''}>${t}</option>`).join('')}</select></div>`;
  return `<div class="cols"><div class="col"><div class="panel-h"><h2>Gear · ${esc(sname(c))}</h2><span class="sv">Only worn gear changes numbers</span></div>
  ${kui.msg ? `<div class="msg" role="alert" ${tid('kit-msg')}>${esc(kui.msg)}</div>` : ''}
  <div class="g2">${money('gold', 'Gold')}${money('junk', 'Junk')}</div>
  <div class="card"><div class="h4"><h3 ${tid('kit-hot-count')}>Hotlist ${hot.length}/${cap}</h3></div>
  ${hotSlotsHtml(c, 'kit', true)}
  ${hot.length ? `<div class="chips">${hot.map((x) => (x.type === 'item' ? `<span class="ch ai" ${tid('kit-hot')} data-id="${esc(x.id)}">${esc(x.name)}</span>` : `<span class="ch" ${tid('kit-hot')} data-name="${esc(x.name)}">${esc(x.name)}</span>`)).join('')}</div>` : '<p class="sm mut">Nothing on the Hotlist yet.</p>'}
  ${
    spells.length
      ? `<span class="lbl">Spells on the Hotlist</span><div class="chips">${spells
          .map((s) => {
            const on = k.spells.indexOf(s.n) >= 0;
            return `<button class="tg" aria-pressed="${on}" data-act="kit-spell" data-name="${esc(s.n)}" ${tid('kit-spell-hot')}${!on && full ? ' disabled' : ''}>${esc(s.n)}</button>`;
          })
          .join('')}</div>`
      : ''
  }</div>
  ${dollHtml(c, k, lay, acc.length)}
  ${notes.length ? `<div class="card"><div class="h4"><h3>Gear notes</h3></div><ul class="kls">${notes.map((t) => `<li ${tid('kit-note')}>${esc(t)}</li>`).join('')}</ul></div>` : ''}
  </div><div class="col">
  <div class="h4 kch"><h3>Carried (${k.items.length})</h3>${sortSel}</div>
  ${k.items.length ? `<div class="ls kls2">${sorted.map(itemRow).join('')}</div>` : `<p class="msg gm" ${tid('kit-empty')}>Nothing carried yet</p>`}
  <button class="btn kadd-open" data-act="kit-add-open" aria-expanded="${kui.addOpen}"${kui.addOpen ? ' aria-controls="kadd"' : ''} ${tid('kit-add-open')}>Add an item</button>
  ${
    kui.addOpen
      ? `<div class="card" id="kadd" role="region" aria-label="Add an item"><div class="h4"><h3>Add an item</h3><span class="sm mut">Bronze tier</span></div>
  <div class="fld"><label for="kan">Item name</label><input class="inp" id="kan" data-kv="add.name" ${tid('kit-add-name')} value="${esc(kui.add.name)}" maxlength="60" autocomplete="off"></div>
  <div class="g2"><div class="fld"><label for="kak">Kind</label><select class="inp" id="kak" data-kv="add.kind" ${tid('kit-add-kind')}>${DCCLibrary.ITEM_KINDS.map((x) => `<option value="${x}"${kui.add.kind === x ? ' selected' : ''}>${capWord(x)}</option>`).join('')}</select></div>
  <div class="fld"><label for="kaq">How many</label><input class="inp" id="kaq" inputmode="numeric" data-kv="add.qty" ${tid('kit-add-qty')} value="${esc(kui.add.qty)}"></div></div>
  ${weightSelect('kaw', 'kit-add-weight', 'add.weight', kui.add.weight)}
  <div class="fld"><label for="kas">Worn on</label><select class="inp" id="kas" data-kv="add.slot" ${tid('kit-add-slot')}>${DCCLibrary.SLOTS.map((x) => `<option value="${x}"${kui.add.slot === x ? ' selected' : ''}>${x === 'none' ? 'Not worn' : esc(slotLabel(x, lay))}</option>`).join('')}</select></div>
  ${addUseHtml()}
  <button class="btn pri" data-act="kit-add" ${tid('kit-add-go')}>Add to the pack</button>
  <div class="fld"><label for="kac">Or paste an item share code</label><input class="inp" id="kac" data-kv="code" ${tid('kit-add-code')} value="${esc(kui.code)}" placeholder="DIT1.…" spellcheck="false" autocomplete="off"></div>
  <button class="btn" data-act="kit-code" ${tid('kit-add-code-go')}>Add from the code</button></div>`
      : ''
  }
  </div></div>`;
}
// The paper doll (spec K3 and K3b, docs/KIT-UI.md "Equipment slots"): the figure, and one small box per slot, green
// when worn, dashed grey when empty (ZF6-AC1). A filled box names only the worn items; an empty one only the slot's short label.
const r1 = (v) => Math.round(v * 100) / 100;
function figureHtml(lay, on) {
  const f = DOLL_FIG[lay],
    [sx, sy, srx, sry] = f.shadow,
    path = (d, c) => `<path class="${c}" d="${d}"/>`;
  const lines = ['L', 'R']
    .map((side) =>
      f[side]
        .map((slot, i) => {
          if (!own(on, slot)) return '';
          const [x0, y0] = f.spot[slot],
            x = r1(50 + (x0 - 50) * f.sx),
            y = r1(f.cy + (y0 - f.cy) * f.sy),
            ax = side === 'L' ? f.box : 100 - f.box,
            ay = r1(((i + 0.5) / DOLL_ROWS) * DOLL_H),
            bx = side === 'L' ? ax + 1.6 : ax - 1.6,
            st = on[slot] === 'on' ? 'on' : 'off';
          return `<polyline class="kln ${st}" points="${ax},${ay} ${bx},${ay} ${x},${y}"/><circle class="kdot ${st}" cx="${x}" cy="${y}" r="1.25"/>`;
        })
        .join(''),
    )
    .join('');
  return `<svg class="kfig" viewBox="0 0 100 ${DOLL_H}" preserveAspectRatio="none" aria-hidden="true" focusable="false" ${tid('kit-figure')}><defs><radialGradient id="kglow" cx="50%" cy="50%" r="50%"><stop offset="0" class="kg0"/><stop offset="1" class="kg1"/></radialGradient></defs><ellipse class="kglow" cx="50" cy="${lay === 'biped' ? 88 : 84}" rx="34" ry="${lay === 'biped' ? 86 : 48}"/><ellipse class="kshad" cx="${sx}" cy="${sy}" rx="${srx}" ry="${sry}"/><g transform="translate(${r1(50 - 50 * f.sx)},${r1(f.cy - f.cy * f.sy)}) scale(${f.sx},${f.sy})">${f.back.map((d) => path(d, 'kfs far')).join('')}${f.body.map((d) => path(d, 'kfs')).join('')}${f.marks.map((d) => path(d, 'kmk')).join('')}${f.eye ? `<circle class="keye" cx="${f.eye[0]}" cy="${f.eye[1]}" r="0.75"/>` : ''}</g>${lines}</svg>`;
}
function dollHtml(c, k, lay, accN) {
  const f = DOLL_FIG[lay],
    on = {},
    pockets = {};
  // Spec X5-AC4: a worn item that gives Hotlist slots carries a +N Hotlist badge on its box
  DCCKit.hotSources(c).forEach((s) => {
    pockets[s.id] = s.x;
  });
  const cell = (slot) => {
    const worn = k.items.filter((e) => e.at === slot),
      extra = worn.reduce((n, e) => n + (own(pockets, e.id) || 0), 0),
      badge = extra ? `<span class="kph" ${tid('kit-pos-hot')}>+${extra} Hotlist</span>` : '';
    if (slot === 'tail' && lay === 'biped' && !worn.length) return '';
    const label = slotLabel(slot, lay),
      names = worn.map((e) => e.item.name),
      filled = names.length > 0,
      side = f.L.indexOf(slot) >= 0 ? 'L' : 'R',
      row = f[side].indexOf(slot),
      say = label + ': ' + (filled ? names.join(', ') : 'empty') + (extra ? ', +' + extra + ' Hotlist slots' : '');
    on[slot] = filled ? 'on' : 'off';
    return `<button class="kp ${filled ? 'on' : 'off'} k${side} r${row}" data-act="kit-pos" data-slot="${slot}" data-filled="${filled}" aria-label="${esc(say)}" title="${esc(say)}" ${tid('kit-pos')}>${filled ? `<span class="kpn">${names.map(esc).join(', ')}</span>` : `<span class="kpl">${esc(label)}</span>`}${badge}</button>`;
  };
  const cells = DOLL[lay].map(cell).join('');
  const tog = (v, t) =>
    `<button aria-pressed="${lay === v}" data-act="kit-layout" data-layout="${v}" ${tid('kit-layout')}>${t}</button>`;
  return `<div class="card kdcard"><div class="h4"><h3>Worn gear</h3><span class="sm mut" ${tid('kit-acc-count')}>Accessories ${accN}/${DCCKit.LIMITS.accessories}</span></div>
  <div class="u-segfit seg" role="group" aria-label="Body shape">${tog('biped', 'Two legs')}${tog('quadruped', 'Four legs')}</div>
  <div class="kdoll" data-layout="${lay}" ${tid('kit-doll')}>${figureHtml(lay, on)}${cells}</div>
  <p class="sm mut">Solid green: something is worn there. Dashed grey: empty. Tap a box to wear or take off.</p></div>`;
}
// The carried items (pack or Hotlist) that fit a slot
function posFits(c, slot) {
  return kitOf(c).items.filter((e) => (e.at === 'pack' || e.at === 'hot') && fitsSlot(e.item, slot));
}
// A doll cell's sheet: what is worn there, the carried items that fit, and a name box to type a new one
function kitPosHtml(c) {
  const slot = kui.pos,
    lay = kitLayout(c),
    label = slotLabel(slot, lay),
    worn = kitOf(c).items.filter((e) => e.at === slot),
    fit = posFits(c, slot),
    hints = own(SLOT_HINTS, slot) || [];
  if (fit.length && !fit.some((e) => e.id === kui.posFit)) kui.posFit = fit[0].id;
  return `<div class="ov" data-act="kit-ov"><div class="sh" role="dialog" aria-modal="true" aria-labelledby="kpsh" ${tid('kit-pos-sheet')}><div class="ah"><h2 id="kpsh">${esc(label)}</h2><button class="btn" data-act="kit-pos-close" aria-label="Close" ${tid('kit-pos-close')}>✕</button></div><div class="pc">
  ${
    worn.length
      ? `<div class="ls">${worn.map((e) => `<div class="li kpi" ${tid('kit-pos-item')} data-id="${esc(e.id)}"><strong>${esc(e.item.name)}</strong><button class="btn" data-act="kit-pos-off" data-id="${esc(e.id)}" aria-label="Take off ${esc(e.item.name)}" ${tid('kit-pos-off')}>Take off</button></div>`).join('')}</div>`
      : `<p class="sm mut">Nothing worn here.</p>`
  }
  <div class="h4"><h3>Wear something carried</h3></div>
  ${
    fit.length
      ? `<div class="fld"><label for="kpf">Carried items that fit</label><select class="inp" id="kpf" data-kv="posFit" ${tid('kit-pos-fit')}>${fit.map((e) => `<option value="${esc(e.id)}"${kui.posFit === e.id ? ' selected' : ''}>${esc(e.item.name)}${e.qty > 1 ? ' ×' + e.qty : ''}</option>`).join('')}</select></div><button class="btn pri" data-act="kit-pos-wear" ${tid('kit-pos-wear')}>Wear</button>`
      : `<p class="sm mut" ${tid('kit-pos-none')}>Nothing carried fits here</p>`
  }
  <div class="h4"><h3>Type a new item</h3><span class="sm mut">Bronze, no bonuses</span></div>
  <div class="fld"><label for="kpn">Item name</label><input class="inp" id="kpn" list="kpdl" data-kv="posName" ${tid('kit-pos-name')} value="${esc(kui.posName)}" maxlength="60" autocomplete="off"><datalist id="kpdl">${hints.map((n) => `<option value="${esc(n)}"></option>`).join('')}</datalist></div>
  ${weightSelect('kpw', 'kit-pos-weight', 'posWeight', kui.posWeight)}
  <button class="btn" data-act="kit-pos-add" ${tid('kit-pos-add')}>Add and wear</button>
  ${kui.posMsg ? `<div class="msg" role="alert" ${tid('kit-pos-msg')}>${esc(kui.posMsg)}</div>` : ''}
  </div></div></div>`;
}
// Add and wear (spec K3 decision (3)): itemAdd a typed item naming this slot, then equip it here
function posAdd(c, slot) {
  if (!slot) return;
  const name = String(kui.posName || '')
    .trim()
    .slice(0, 60);
  if (!name) {
    kui.posMsg = 'Type the item name first';
    return;
  }
  const held = HELD.indexOf(slot) >= 0,
    kind = DCCKit.ACCESSORY_SLOTS.indexOf(slot) >= 0 ? 'accessory' : held ? 'weapon' : 'armour',
    item = { v: 1, name, kind, tier: 'bronze', slot: held ? 'held1' : slot };
  if (DCCKit.WEIGHTS.some((w) => w.id === kui.posWeight)) item.weight = kui.posWeight;
  const warn = heavyMsg(c, item);
  kitSend('pos', { type: 'itemAdd', cid: c.id, item }, (r) => {
    kui.posName = '';
    kui.posWeight = 'none';
    if (warn) kui.msg = warn;
    if (r.itemId) kitSend('pos', { type: 'equip', cid: c.id, itemId: r.itemId, slot });
  });
}
// What giving an item away does to the sheet: unequipping it first (a pack or Hotlist item changes nothing)
function giveEffects(c, itemId) {
  const e = kitOf(c).items.find((i) => i.id === itemId);
  if (!e || !isWorn(e.at)) return [];
  const x = { r: clone(c), s: { version: 0 }, ids: { n: 0 }, result: {}, cid: c.id };
  try {
    DCCKit.apply(x, { type: 'stow', itemId, to: 'pack' }, {});
  } catch (err) {
    return [];
  }
  const r = x.r,
    out = [];
  R.STATS.forEach((t) => {
    if (c.stats[t].enh !== r.stats[t].enh) out.push(`${t} enhanced ${c.stats[t].enh} → ${r.stats[t].enh}`);
  });
  if (c.state.dr !== r.state.dr) out.push(`DR ${c.state.dr} → ${r.state.dr}`);
  if (c.state.mana !== r.state.mana) out.push(`Mana ${c.state.mana} → ${r.state.mana}`);
  Object.keys(Object.assign({}, c.attacks, r.attacks)).forEach((n) => {
    const a = own(c.attacks, n),
      b = own(r.attacks, n);
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    out.push(b ? `${n}: die ${(a && a.die) || 'not set'} → ${b.die || 'not set'}` : `${n}: back to its own die`);
  });
  return out;
}
function kitPreviewHtml(c) {
  const p = kui.preview,
    e = kitOf(c).items.find((i) => i.id === p.itemId);
  if (!e) {
    kui.preview = null;
    return '';
  }
  const others = recs.filter((r) => r.id !== c.id);
  if (p.type === 'give' && !others.some((r) => r.id === p.to)) p.to = others[0] ? others[0].id : '';
  const lines = p.type === 'equip' ? DCCKit.effects(c, e.id, p.slot) : giveEffects(c, e.id);
  const held = p.type === 'equip' && HELD.indexOf(e.item.slot) >= 0;
  return `<div class="ov" data-act="kit-ov"><div class="sh" role="dialog" aria-modal="true" aria-labelledby="kph" ${tid('kit-preview')}><div class="ah"><h2 id="kph">${p.type === 'equip' ? 'Equip' : 'Give away'}</h2><button class="btn" data-act="kit-cancel" aria-label="Close">✕</button></div><div class="pc">
  <p><strong>${esc(e.item.name)}</strong>${e.qty > 1 && p.type === 'equip' ? ' (one of ' + e.qty + ')' : e.qty > 1 ? ' ×' + e.qty : ''}</p>
  ${
    held
      ? `<div class="fld"><label for="ksp">Which hand</label><select class="inp" id="ksp" data-kv="preview.slot" ${tid('kit-slot-pick')}>${HELD.filter(
          (s) => s !== e.at,
        )
          .map(
            (s) => `<option value="${s}"${p.slot === s ? ' selected' : ''}>${esc(slotLabel(s, kitLayout(c)))}</option>`,
          )
          .join('')}</select></div>`
      : ''
  }
  ${p.type === 'give' ? `<div class="fld"><label for="kgt">Give to</label><select class="inp" id="kgt" data-kv="preview.to" ${tid('kit-give-to')}>${others.map((r) => `<option value="${esc(r.id)}"${p.to === r.id ? ' selected' : ''}>${esc(sname(r))}</option>`).join('')}</select></div>` : ''}
  <div class="h4"><h3>Sheet changes</h3></div>
  <ul class="kls">${(lines.length ? lines : ['No sheet changes']).map((t) => `<li ${tid('kit-preview-line')}>${esc(t)}</li>`).join('')}</ul>
  <div class="g2"><button class="btn pri" data-act="kit-ok" ${tid('kit-preview-ok')}>OK</button><button class="btn" data-act="kit-cancel" ${tid('kit-preview-cancel')}>Cancel</button></div></div></div></div>`;
}
function kitWealthTo(f, raw) {
  const c = cur();
  if (!c || (f !== 'gold' && f !== 'junk')) return;
  const was = kitOf(c)[f],
    v = clamp(toInt(raw, was), 0, DCCKit.LIMITS[f]);
  if (v !== was) kitSend('kit', { type: 'wealth', cid: c.id, field: f, delta: v - was });
}
// The gear tab's actions; true when `a` was one of them
function kitAct(a, ds) {
  const c = cur();
  if (!c) return false;
  kitFor(c);
  const e = kitOf(c).items.find((i) => i.id === ds.id);
  // An action from a row's menu closes the menu (spec K3b decision (2))
  if (/^kit-(equip|give|hot|pack|use|drop)$/.test(a)) kui.menu = null;
  switch (a) {
    case 'kit-menu':
      kui.menu = e && kui.menu !== e.id ? e.id : null;
      kui.menuFocus = kui.menu ? 'acts' : ds.id;
      return true;
    case 'kit-w': {
      const f = ds.f,
        was = kitOf(c)[f],
        v = clamp(was + +ds.d, 0, DCCKit.LIMITS[f]);
      if (v !== was) kitSend('kit', { type: 'wealth', cid: c.id, field: f, delta: v - was });
      return true;
    }
    case 'kit-spell':
      kitSend('kit', { type: 'hotSpell', cid: c.id, name: ds.name, on: kitOf(c).spells.indexOf(ds.name) < 0 });
      return true;
    case 'kit-equip':
      if (e) {
        const slot =
          HELD.indexOf(e.item.slot) >= 0
            ? e.at === e.item.slot
              ? HELD.find((s) => s !== e.at)
              : e.item.slot
            : e.item.slot;
        kui.msg = '';
        kui.preview = { type: 'equip', itemId: e.id, slot };
      }
      return true;
    case 'kit-give':
      if (e) {
        const to = recs.find((r) => r.id !== c.id);
        kui.msg = '';
        kui.preview = { type: 'give', itemId: e.id, to: to ? to.id : '' };
      }
      return true;
    case 'kit-hot':
    case 'kit-pack':
      if (e) kitSend('kit', { type: 'stow', cid: c.id, itemId: e.id, to: a === 'kit-hot' ? 'hot' : 'pack' });
      return true;
    case 'kit-use':
      if (e)
        kitSend('kit', { type: 'itemUse', cid: c.id, itemId: e.id }, () =>
          toast((e.item.kind === 'scroll' ? 'Cast ' : 'Used ') + e.item.name),
        );
      return true;
    case 'kit-drop':
      if (e) kitSend('kit', { type: 'itemRemove', cid: c.id, itemId: e.id });
      return true;
    case 'kit-ok': {
      const p = kui.preview;
      kui.preview = null;
      if (!p) return true;
      if (p.type === 'equip') kitSend('kit', { type: 'equip', cid: c.id, itemId: p.itemId, slot: p.slot });
      else if (p.to) {
        const to = recs.find((r) => r.id === p.to);
        const given = kitOf(c).items.find((i) => i.id === p.itemId),
          warn = to && given ? heavyMsg(to, given.item) : '';
        kitSend('kit', { type: 'itemGive', cid: c.id, itemId: p.itemId, to: p.to }, () => {
          toast('Given to ' + (to ? sname(to) : 'them'));
          if (warn) kui.msg = warn;
        });
      }
      return true;
    }
    case 'kit-cancel':
      kui.preview = null;
      return true;
    case 'kit-add-open':
      kui.addOpen = !kui.addOpen;
      return true;
    case 'kit-add': {
      const name = String(kui.add.name || '')
        .trim()
        .slice(0, 60);
      if (!name) {
        kui.msg = 'Type the item name first';
        return true;
      }
      const qty = clamp(toInt(kui.add.qty, 1), 1, DCCKit.LIMITS.qty);
      const kind = DCCLibrary.ITEM_KINDS.indexOf(kui.add.kind) >= 0 ? kui.add.kind : 'gear';
      const slot = DCCLibrary.SLOTS.indexOf(kui.add.slot) > 0 ? kui.add.slot : 'none';
      const item = { v: 1, name, kind, tier: 'bronze' };
      if (slot !== 'none') item.slot = slot;
      if (DCCKit.WEIGHTS.some((w) => w.id === kui.add.weight)) item.weight = kui.add.weight;
      const use = addUse(kui.add);
      if (typeof use === 'string') {
        kui.msg = use;
        return true;
      }
      if (use) item.use = use;
      const warn = heavyMsg(c, item);
      kitSend('kit', { type: 'itemAdd', cid: c.id, item, qty }, () => {
        kui.add = { name: '', kind, slot: 'none', qty: '1', weight: 'none', ...USE_BLANK() };
        if (warn) kui.msg = warn;
      });
      return true;
    }
    case 'kit-code': {
      const code = String(kui.code || '').trim();
      const d = code ? DCCLibrary.decode(code) : { ok: false };
      if (!d.ok || d.kind !== 'item') {
        kui.msg = 'Not a valid item code';
        return true;
      }
      const warn = heavyMsg(c, d.value);
      kitSend('kit', { type: 'itemAdd', cid: c.id, code }, () => {
        kui.code = '';
        if (warn) kui.msg = warn;
      });
      return true;
    }
    case 'kit-layout':
      if (LAYOUTS.indexOf(ds.layout) >= 0 && DOLL[ds.layout]) setKitLayout(c, ds.layout);
      return true;
    case 'kit-pos':
      if (own(SLOT_LABEL, ds.slot))
        Object.assign(kui, { pos: ds.slot, posMsg: '', posName: '', posWeight: 'none', posFit: '', msg: '' });
      return true;
    case 'kit-pos-close':
      kui.pos = null;
      return true;
    case 'kit-pos-off':
      if (e) kitSend('pos', { type: 'stow', cid: c.id, itemId: e.id, to: 'pack' });
      return true;
    case 'kit-pos-wear': {
      const slot = kui.pos,
        fit = posFits(c, slot),
        w = fit.find((i) => i.id === kui.posFit) || fit[0];
      if (w) {
        kui.pos = null;
        kui.msg = '';
        kui.preview = { type: 'equip', itemId: w.id, slot };
      }
      return true;
    }
    case 'kit-pos-add':
      posAdd(c, kui.pos);
      return true;
    case 'adv':
      advGo(c, ds.v === 'floor' ? 'floor' : 'session');
      return true;
    case 'adv-typed-go':
      advTypedGo(c);
      return true;
    // Spec ZB4-AC4: Level up asks first; only the confirm sends levelUp
    case 'lvl-go':
      kui.lvlAsk = true;
      kui.lvlMsg = null;
      return true;
    case 'lvl-cancel':
      kui.lvlAsk = false;
      return true;
    case 'lvl-confirm':
      lvlGo(c);
      return true;
    case 'lvl-open':
      ui.tab = 'edit';
      return true;
    case 'lvl-spend':
      levelDone(c);
      return true;
    default:
      return false;
  }
}

// Advance (spec K decisions, doc 02 section 8): the checks, the Learn picker and the last check's rows
const advLearnable = (c) => c.state.floor <= 2;
function advRolled(c, when) {
  return c.skills
    .filter((s) => s.tick && s.kind !== 'Passive' && (when === 'floor' || s.rk <= 4) && s.rk < 15)
    .map((s) => s.n);
}
function advGo(c, when, typed) {
  kui.advMsg = '';
  const learn = when === 'session' && advLearnable(c) && kui.advLearn ? kui.advLearn : undefined;
  const ticked = c.skills.some((s) => s.tick && s.kind !== 'Passive' && (when === 'floor' || s.rk <= 4));
  if (!ticked && !learn) {
    kui.advAsk = null;
    kui.advMsg = 'Nothing ticked to check';
    return;
  }
  if (rs.typed && !typed) {
    const names = advRolled(c, when);
    if (names.length) {
      kui.advAsk = { when, names, vals: {} };
      return;
    }
  }
  const op = { type: 'advance', cid: c.id, when };
  if (learn !== undefined) op.learn = learn;
  if (typed) op.typed = typed;
  kitSend('adv', op, (r) => {
    kui.adv = { rolls: r.rolls || [], learned: r.learned || null };
    kui.advAsk = null;
    kui.advLearn = '';
  });
}
function advTypedGo(c) {
  const ask = kui.advAsk;
  if (!ask) return;
  const typed = {};
  for (const n of ask.names) {
    const v = toInt(own(ask.vals, n), NaN);
    if (!(v >= 1 && v <= 20)) {
      kui.advMsg = `A d20 shows 1 to 20: type ${n}'s roll`;
      return;
    }
    Object.defineProperty(typed, n, { value: v, enumerable: true, writable: true, configurable: true });
  }
  advGo(c, ask.when, typed);
}
function advHtml(c) {
  kitFor(c);
  const ask = kui.advAsk,
    st = c.state;
  if (kui.advLearn && st.untried.indexOf(kui.advLearn) < 0) kui.advLearn = '';
  const rows = [];
  if (kui.adv) {
    kui.adv.rolls.forEach((o) =>
      rows.push([
        o.n,
        o.up ? `${o.n} ${o.rk} → ${o.rk + 1} (rolled ${o.roll})` : `${o.n} stays ${o.rk} (rolled ${o.roll})`,
      ]),
    );
    if (kui.adv.learned) rows.push([kui.adv.learned, `Learned ${kui.adv.learned} (rank 1)`]);
  }
  return `<div class="card"><div class="h4"><h3>Advance</h3><span class="sm mut">Ticked skills roll a d20: the rank or more adds 1</span></div>
  ${unspentOf(c) && !claimedPlayer() && mayAct(c) ? `<div class="lvsp" ${tid('level-unspent')}><span><b>${unspentOf(c)}</b> level${unspentOf(c) === 1 ? '' : 's'} to spend</span><button class="btn gold" data-act="lvl-spend" ${tid('level-done')}>Done spending</button></div>` : ''}
  ${advLearnable(c) ? `<div class="fld"><label for="advl">Learn a skill tried untrained (rank 1, session check)</label><select class="inp" id="advl" data-kv="advLearn" ${tid('adv-learn')}><option value="">None</option>${st.untried.map((n) => `<option value="${esc(n)}"${kui.advLearn === n ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></div>` : ''}
  <div class="g2"><button class="btn pri" data-act="adv" data-v="session" ${tid('adv-session')}>Session check (ranks 1–4)</button><button class="btn" data-act="adv" data-v="floor" ${tid('adv-floor')}>Floor check (all ranks)</button></div>
  ${ask ? `<div class="card gold"><span class="lbl">Type a d20 for each skill</span><div class="g2">${ask.names.map((n, i) => `<div class="fld"><label for="advt${i}">${esc(n)} d20</label><input class="inp" id="advt${i}" inputmode="numeric" data-kv="advTyped" data-name="${esc(n)}" ${tid('adv-typed')} value="${esc(own(ask.vals, n) || '')}"></div>`).join('')}</div><button class="btn pri" data-act="adv-typed-go" ${tid('adv-typed-go')}>Use these dice</button></div>` : ''}
  ${kui.advMsg ? `<div class="msg" role="alert" ${tid('adv-msg')}>${esc(kui.advMsg)}</div>` : ''}
  ${rows.length ? `<ul class="kls">${rows.map(([n, t]) => `<li ${tid('adv-row')} data-name="${esc(n)}">${esc(t)}</li>`).join('')}</ul>` : ''}</div>`;
}

// Spec U6: levels the GM granted and the crawler has not spent yet (state.unspent, 0 when absent)
const unspentOf = (c) => Math.max(0, (c && c.state && c.state.unspent) | 0);
function levelBannerHtml(c) {
  const n = unspentOf(c);
  return n
    ? `<div class="lvb" role="status" ${tid('level-banner')}><span><b>Level up!</b> ${n} to spend</span><button class="btn gold" data-act="lvl-open" ${tid('level-go')}>Spend ${n === 1 ? 'it' : 'them'}</button></div>`
    : '';
}
function levelCardHtml(c) {
  const n = unspentOf(c);
  return n
    ? `<div class="card gold lvc" ${tid('level-card')}><p><b>Level ${c.state.level}</b>: ${n} level${n === 1 ? '' : 's'} to spend</p><p class="sm">Your DM says what each level buys. Make those changes below, then go back to the fight.</p><button class="btn pri" data-act="lvl-spend" ${tid('level-done')}>Done, back to the fight</button></div>`
    : '';
}
// levelSpend: the levels count as spent; a player lands back on Fight once the server has said yes
function levelDone(c) {
  const player = claimedPlayer();
  doOp({ type: 'levelSpend', cid: c.id }, () => {
    if (player) {
      ui.tab = 'status';
      res = null;
    }
  });
}

// Level up (GM only; this device counts as the GM): one crawler, or the whole party
const LVL_TEXT = {
  hours: 'Two hours of play (+1)',
  quest: 'Quest (+N)',
  boss: 'Boss (+tier)',
  kill: 'Kill (1d6 + adjustment)',
  grind: 'Grind (+1)',
  other: 'Other (+N)',
};
function lvlHtml(c) {
  const v = kui.lvl,
    why = v.reason,
    m = kui.lvlMsg;
  const n =
    why === 'quest' || why === 'other'
      ? `<div class="fld"><label for="lvn">Levels to add (1–15)</label><input class="inp" id="lvn" inputmode="numeric" data-kv="lvl.n" ${tid('lvl-n')} value="${esc(v.n)}"></div>`
      : why === 'boss'
        ? `<div class="fld"><label for="lvn">Boss tier</label><select class="inp" id="lvn" data-kv="lvl.boss" ${tid('lvl-n')}>${DCCKit.BOSS_TIERS.map((t) => `<option value="${t.n}"${String(t.n) === v.boss ? ' selected' : ''}>${t.n} ${esc(t.name)}</option>`).join('')}</select></div>`
        : '';
  return `<div class="card"><div class="h4"><h3>Level up</h3><span class="sm mut">DM only</span></div>
  <div class="g2"><div class="fld"><label for="lvr">Reason</label><select class="inp" id="lvr" data-kv="lvl.reason" ${tid('lvl-reason')}>${DCCKit.LEVEL_REASONS.map((r) => `<option value="${r}"${why === r ? ' selected' : ''}>${LVL_TEXT[r] || r}</option>`).join('')}</select></div>${n}
  ${why === 'kill' ? `<div class="fld"><label for="lva">Adjustment for the level gap (−15 to 15)</label><input class="inp" id="lva" inputmode="numeric" data-kv="lvl.adjust" ${tid('lvl-adjust')} value="${esc(v.adjust)}"></div>` : ''}</div>
  ${why === 'grind' ? `<label class="kchk"><input type="checkbox" data-kv="lvl.d2" ${tid('lvl-d2')}${v.d2 ? ' checked' : ''}> Roll 1d2 for the lowest level</label>` : ''}
  <label class="kchk"><input type="checkbox" data-kv="lvl.all" ${tid('lvl-all')}${v.all ? ' checked' : ''}> Whole party (${recs.length})</label>
  ${
    kui.lvlAsk
      ? `<div class="row lvl-ask" role="group" aria-label="Level up"><button class="btn gold" data-act="lvl-confirm" ${tid('lvl-confirm')}>Level up ${lvlCids(c).length}</button><button class="btn" data-act="lvl-cancel" ${tid('lvl-cancel')}>Cancel</button></div>`
      : `<button class="btn gold" data-act="lvl-go" ${tid('lvl-go')}>${v.all ? 'Level up the party' : 'Level up ' + esc(sname(c))}</button>`
  }
  ${m ? `<div class="msg${m.kind === 'ok' ? ' okm' : ''}" role="${m.kind === 'ok' ? 'status' : 'alert'}" data-kind="${m.kind}" ${tid('lvl-msg')}>${esc(m.t)}</div>` : ''}</div>`;
}
const lvlCids = (c) => (kui.lvl.all ? recs.map((r) => r.id).slice(0, 12) : [c.id]);
function lvlGo(c) {
  kui.lvlAsk = false;
  const v = kui.lvl,
    why = DCCKit.LEVEL_REASONS.indexOf(v.reason) >= 0 ? v.reason : 'hours',
    cids = lvlCids(c),
    op = { type: 'levelUp', cids, reason: why };
  if (why === 'quest' || why === 'other') op.n = clamp(toInt(v.n, 1), 1, 15);
  if (why === 'boss') op.n = clamp(toInt(v.boss, 1), 1, 6);
  if (why === 'kill') op.adjust = clamp(toInt(v.adjust, 0), -15, 15);
  if (why === 'grind') op.d2 = !!v.d2;
  kitSend('lvl', op, (r) => {
    const t = cids
      .map((id) => {
        const x = recs.find((y) => y.id === id);
        return x ? `${sname(x)} Level ${own(r.level || {}, id) || x.state.level}` : '';
      })
      .filter(Boolean)
      .join(', ');
    kui.lvlMsg = { kind: 'ok', t };
  });
}
// The fields of the gear, advance and level screens: kept in kui as typed (true when the screen needs redrawing)
function kitInput(el) {
  const k = el.dataset.kv,
    v = el.type === 'checkbox' ? el.checked : el.value;
  if (k === 'advTyped') {
    if (kui.advAsk)
      Object.defineProperty(kui.advAsk.vals, el.dataset.name, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    return false;
  }
  const [a, b] = k.split('.');
  if (b) {
    const o = a === 'preview' ? kui.preview : own(kui, a);
    if (o && typeof o === 'object') o[b] = v;
  } else if (a === 'code' || a === 'advLearn' || a === 'posName' || a === 'posFit' || a === 'posWeight') kui[a] = v;
  if (a === 'posName') kui.posMsg = '';
  if (a === 'add' || a === 'code') kui.msg = '';
  return a === 'preview' || k === 'lvl.reason' || k === 'lvl.all' || k === 'add.uEffect' || k === 'add.uArea';
}

// ---------------------------------------------------------------- events
function act(a, el) {
  const c = cur(),
    ds = el.dataset;
  if (partyAct(a, ds) || combatAct(a)) return;
  if (a === 'ov-fight') {
    if (el !== evTarget) return;
    fui.item = null;
    render();
    return;
  }
  if (fightAct(a, ds)) {
    render();
    return;
  }
  if (a === 'kit-ov') {
    if (el !== evTarget) return;
    kui.preview = null;
    kui.pos = null;
    render();
    return;
  }
  if (/^(kit-|adv|lvl-)/.test(a) && kitAct(a, ds)) {
    render();
    return;
  }
  // Healing or resting a dead crawler asks first: the GM has the final word (lead decision, review R-B19)
  const heals = a === 'heal-apply' || a === 'rest';
  if (heals && c && c.state.dead && !ui.reviveOk) {
    ui.revive = { a, v: ds.v };
    render();
    return;
  }
  switch (a) {
    case 'header-menu':
      ui.hdMenu = !ui.hdMenu;
      break;
    case 'tab':
      if (el.disabled) return;
      ui.tab = ds.v;
      ui.removeAsk = false;
      kui.preview = null;
      kui.pos = null;
      kui.menu = null;
      if (ds.v === 'party' && kitPanel()) kitPanel().refresh();
      saveUi();
      window.scrollTo(0, 0);
      break;
    case 'sel':
      clearToast();
      ui.injAsk = null;
      ui.revive = null;
      ui.cur = ds.id;
      ui.tab = 'status';
      res = null;
      rs.name = null;
      rs.untr = '';
      ui.removeAsk = false;
      ui.healMsg = '';
      ui.exportMsg = '';
      ui.codeMsg = '';
      ui.codeOpen = null;
      ui.headCopied = 0;
      ui.headBlocked = false;
      saveUi();
      window.scrollTo(0, 0);
      break;
    case 'imp-add':
      importMsg = null;
      doImport();
      break;
    case 'imp-clear':
      ui.importText = '';
      ui.oversize = false;
      importMsg = null;
      break;
    case 'dup-replace':
      prompt.q.replace = prompt.existing.id;
      prompt.q.dupDone = true;
      prompt = null;
      next();
      break;
    case 'dup-keep':
      queue.shift();
      ui.done.kept++;
      prompt = null;
      next();
      break;
    case 'cw-die':
      prompt.cw.die = ds.v;
      break;
    case 'cw-stat':
      prompt.cw.stat = ds.v;
      break;
    case 'cw-range':
      prompt.cw.range = ds.v;
      break;
    case 'cw-confirm': {
      const e = { die: prompt.cw.die, stat: prompt.cw.stat === 'none' ? '' : prompt.cw.stat };
      if (prompt.cw.range === 'Ranged') e.range = 'Ranged';
      prompt.q.rec.attacks[prompt.weapon] = e;
      // Sent as a customWeapon op once the import op has added the crawler
      prompt.q.cws = (prompt.q.cws || []).concat([
        { name: prompt.weapon, die: e.die, stat: e.stat, range: prompt.cw.range === 'Ranged' ? 'Ranged' : 'Melee' },
      ]);
      prompt = null;
      next();
      break;
    }
    case 'ai':
    case 'pop': {
      if (!c) return;
      const f = a === 'ai' ? 'aiFavor' : 'popularity',
        v = c.state[f] + +ds.d;
      if (v >= 0 && v <= (a === 'ai' ? 999 : 999999)) doOp({ type: 'adjust', cid: c.id, field: f, delta: +ds.d });
      break;
    }
    case 'standing-clear':
      if (c.state.standing.v) doOp({ type: 'edit', cid: c.id, field: 'standing', value: 0 });
      if (cur().state.standing.note) doOp({ type: 'edit', cid: c.id, field: 'standingNote', value: '' });
      break;
    case 'rem-toggle': {
      const x = c.state.reminders[+ds.i];
      if (!x) return;
      doOp({ type: 'reminderToggle', cid: c.id, index: +ds.i, on: !x.on });
      break;
    }
    case 'rem-clear':
      if (!c.state.reminders[+ds.i]) return;
      doOp({ type: 'reminderClear', cid: c.id, index: +ds.i });
      break;
    case 'rem-add': {
      const k = ui.rem.kind,
        t = k === 'Other…' ? String(ui.rem.text).trim().slice(0, 120) : k;
      if (!t) return;
      addReminder(c, t, true);
      ui.rem.text = '';
      break;
    }
    case 'combat': {
      doOp({ type: 'round', cid: c.id, action: c.state.inCombat ? 'combatOff' : 'combatOn' }, () => {
        const r = recs.find((x) => x.id === c.id);
        // Injuries noted by Evade start "after combat": ask once when combat ends (review R-B9)
        ui.injAsk = r && !r.state.inCombat && r.state.reminders.some((x) => x.pen && !x.on) ? c.id : null;
      });
      break;
    }
    case 'inj-start':
      c.state.reminders.forEach((x, i) => {
        if (x.pen && !x.on) doOp({ type: 'reminderToggle', cid: c.id, index: i, on: true });
      });
      ui.injAsk = null;
      break;
    case 'inj-skip':
      ui.injAsk = null;
      break;
    case 'new-round':
      doOp({ type: 'round', cid: c.id, action: 'newRound' });
      break;
    case 'extra':
      if (c.state.aiFavor < 1 || c.state.extraBought || cantAct(c)) return;
      doOp({ type: 'round', cid: c.id, action: 'extraAction' }, () => toast('+1 action: non-attack only'));
      break;
    case 'open-damage':
      ui.healMsg = '';
      openDamage();
      break;
    case 'open-heal':
    case 'open-rest':
      ui.healMsg = '';
      sheet = { type: 'heal', amount: '2', mana: '' };
      if (a === 'open-rest')
        setTimeout(() => {
          const h = $('rest-h');
          if (h) h.scrollIntoView({ block: 'start' });
        }, 0);
      break;
    case 'open-evade':
      rs.kind = 'evade';
      rs.name = 'Evade';
      rs.untr = '';
      ui.tab = 'roll';
      res = null;
      saveUi();
      break;
    case 'open-roll':
      ui.tab = 'roll';
      saveUi();
      break;
    case 'undo':
      undo();
      break;
    case 'attack-roll': {
      const s = c.skills.find((x) => x.n === ds.name);
      rs.kind = s && s.kind === 'Spell' ? 'spell' : 'attack';
      rs.name = ds.name;
      rs.untr = '';
      ui.tab = 'roll';
      res = null;
      saveUi();
      break;
    }
    case 'cast-heal':
      castHeal();
      break;
    case 'dying-tick':
      doOp({ type: 'dyingTick', cid: c.id });
      break;
    case 'fx-add':
      addEffect(c);
      break;
    case 'fx-remove': {
      const e = (c.state.effects || [])[+ds.i];
      if (!e) return;
      doOp({ type: 'effectRemove', cid: c.id, index: +ds.i }, () => toast('Removed: ' + fxName(e)));
      break;
    }
    case 'clean-up':
      if (c.state.dead) return;
      doOp({ type: 'cleanUp', cid: c.id }, (out) => {
        toast(
          cleanUpText(
            out.result || {},
            c,
            recs.find((x) => x.id === c.id),
          ),
        );
      });
      break;
    case 'show-toggle':
      if (ui.show[c.id]) delete ui.show[c.id];
      else ui.show[c.id] = true;
      break;
    case 'show-pick':
      showPick(ds.pick);
      break;
    case 'show-apply':
      if (res && res.degree) showPick(undefined);
      break;
    case 'roll-kind':
      rs.kind = ds.v;
      rs.name = null;
      rs.untr = '';
      rs.err = '';
      break;
    case 'roll-opt':
      rs.name = ds.name;
      rs.untr = '';
      rs.err = '';
      break;
    case 'roll-adv':
      rs.adv = !rs.adv;
      break;
    case 'roll-dis':
      rs.dis = !rs.dis;
      break;
    case 'roll-mod':
      rs.mod = String(clamp(toInt(rs.mod, 0) + +ds.d, -99, 99));
      break;
    case 'diff': {
      const F = c.state.floor;
      rs.target = String(ds.v === 'opposed' ? P.difficulty('opposed', F, toInt(rs.opp, 0)) : P.difficulty(ds.v, F));
      break;
    }
    case 'dice':
      rs.typed = ds.v === 'typed';
      rs.err = '';
      break;
    case 'roll-go':
      doRoll();
      if (res && !rs.err) setTimeout(() => window.scrollTo(0, 0), 0);
      break;
    case 'degree': {
      if (!res || el.disabled) return;
      if (res.show) {
        // A show check (P4): Success, Near Miss and Fail apply Table 10 at once; the big degrees wait for a pick
        if (res.pop) return;
        res.degree = ds.v;
        if (!needsPick(ds.v)) showPick(undefined);
        break;
      }
      const was = res.degree,
        at = res;
      res.degree = ds.v;
      afterDegree(() => {
        if (res === at) res.degree = was;
      });
      break;
    }
    case 'ai-reroll':
      aiReroll();
      break;
    case 'roll-done':
      res = null;
      rs.note = '';
      break;
    case 'dmg-typeswitch':
      if (res) {
        res.dmgTyping = true;
        res.dmgErr = '';
      }
      break;
    case 'dmg-typed-go':
      typedDamageGo();
      break;
    case 'noggin-lose': {
      res.noggin = 'done';
      // Exactly 1 slot: the slot value as damage with no DR (a Dying crawler's countdown drops by 1 instead)
      doOp({ type: 'damage', cid: c.id, amount: Math.max(1, P.derive(c).slotValue), mode: 'normal', dr: 0 });
      toast('Lost 1 slot (Noggin Nocker)');
      break;
    }
    case 'noggin-skip':
      res.noggin = 'skip';
      break;
    case 'evade-to-damage':
      openDamage(
        res && res.degree ? evadeChip(res.degree) : 'none',
        res ? res.logId : undefined,
        res && res.degree ? res.degree : undefined,
      );
      break;
    case 'sheet-close':
      sheet = null;
      ui.revive = null;
      break;
    case 'ov':
      if (el !== evTarget) return;
      sheet = null;
      break;
    case 'dmg-step':
      sheet.amount = String(clamp(toInt(sheet.amount, 0) + +ds.d, 0, 99999));
      break;
    case 'dmg-mode':
      sheet.mode = ds.v;
      break;
    case 'dmg-evade':
      sheet.evade = ds.v;
      break;
    case 'dmg-area':
      sheet.area = !sheet.area;
      break;
    case 'dmg-apply':
      applyDamageSheet();
      break;
    case 'heal-step':
      sheet.amount = String(clamp(toInt(sheet.amount, 0) + +ds.d, 0, 10));
      break;
    case 'heal-apply': {
      const n = clamp(toInt(sheet.amount, 0), 0, 10);
      if (n >= 1) healBy(n, 'Heal ' + n);
      break;
    }
    case 'mana-restore': {
      const n = clamp(toInt(sheet.mana, 0), 0, 9999);
      if (n > 0) manaBy(n, 'Restore ' + n + ' mana');
      break;
    }
    case 'mana-full':
      manaBy('full', 'Restore mana to full');
      break;
    case 'rest':
      doRest(ds.v);
      break;
    case 'edit-step':
      editField(ds.f, null, +ds.d);
      break;
    case 'skill-step': {
      const s = c.skills.find((x) => x.n === ds.name);
      if (s) rankTo(ds.name, s.rk + +ds.d);
      break;
    }
    case 'skill-tick': {
      const s = c.skills.find((x) => x.n === ds.name);
      if (s) doOp({ type: 'edit', cid: c.id, field: 'skillTick:' + ds.name, value: !s.tick });
      break;
    }
    case 'skill-remove':
      if (c.skills.some((x) => x.n === ds.name)) doOp({ type: 'skillRemove', cid: c.id, name: ds.name });
      break;
    case 'untried':
      ui.addSkill.name = ds.name;
      ui.addSkill.msg = '';
      break;
    case 'add-skill':
      addSkill();
      break;
    case 'export-copy':
      if (!exportOf(c)) {
        ui.exportMsg = TOO_BIG;
        render();
        return;
      }
      copyText(exportOf(c), $('exc')).then((m) => {
        ui.exportMsg = m;
        render();
      });
      return;
    case 'code-head-copy':
      copyHead(c);
      return;
    case 'code-head-ok':
      ui.headBlocked = false;
      break;
    case 'code-top-copy':
      copyText(exportOf(c), $('cct')).then((m) => {
        ui.codeMsg = m;
        render();
      });
      return;
    case 'banner-copy':
      if (!exportOf(c)) toast(TOO_BIG);
      else copyText(exportOf(c), $('sbc')).then((m) => toast(m));
      return;
    case 'remove':
      askRemove(c);
      return;
    case 'log-filter':
      ui.logFilter = ds.id;
      break;
    case 'recent-rolls-all':
      ui.rollsAll = !ui.rollsAll;
      break;
    case 'conflict-reload':
      location.reload();
      return;
    case 'revive-yes': {
      const rv = ui.revive;
      ui.revive = null;
      if (!rv) break;
      ui.reviveOk = true;
      try {
        act(rv.a, { dataset: { act: rv.a, v: rv.v } });
      } finally {
        ui.reviveOk = false;
      }
      return;
    }
    case 'revive-no':
      ui.revive = null;
      break;
    case 'notice-ok':
      loadNotes = [];
      break;
    default:
      return;
  }
  render();
}
let evTarget = null;
document.addEventListener('click', (e) => {
  evTarget = e.target;
  // Spec GC: the Floor clock tile's own buttons
  const ck = e.target.closest('[data-clk]');
  if (ck && clockT() && clockT().click(ck)) return;
  const el = e.target.closest('[data-act]');
  // A tap outside the open item menu (and its ⋯ button) closes it (spec K3b decision (2))
  const shut =
    kui.menu !== null &&
    !e.target.closest('[data-testid="kit-item-acts"], [data-act="kit-menu"], #sheet') &&
    e.target.isConnected;
  if (shut) kui.menu = null;
  if (el && !el.disabled) act(el.dataset.act, el);
  if (shut) render();
});
// V2-AC4: remember an open crawler-code fold (memory only) so re-renders keep it
document.addEventListener(
  'toggle',
  (e) => {
    const d = e.target;
    if (d && d.dataset && d.dataset.fold === 'invite' && pm) pm.inviteOpen = d.open;
    // ZF7: a fold drawn open also fires toggle; only a change from what was drawn is the player's
    if (d && d.dataset && d.dataset.sheetfold && String(d.open) !== d.dataset.drawn) {
      ui.folds[d.dataset.sheetfold] = d.open;
      d.dataset.drawn = String(d.open);
    }
    if (d && d.dataset && d.dataset.cid) {
      if (d.open) ui.codeOpen = d.dataset.cid;
      else if (ui.codeOpen === d.dataset.cid) ui.codeOpen = null;
    }
  },
  true,
);
// Live fields: update the model; redraw only the readouts that depend on them
document.addEventListener('input', (e) => {
  if (e.target.dataset && e.target.dataset.fight === 'junkName') {
    fui.junkName = e.target.value;
    return;
  }
  if (e.target.dataset && e.target.dataset.kv) {
    if (kitInput(e.target)) render();
    return;
  }
  const el = e.target,
    k = el.dataset && el.dataset.live;
  if (!k) return;
  const [a, b] = k.split('.');
  if (a === 'importText') {
    // Refuse an oversized paste at once and empty the box, so the browser never lays out megabytes of text (lead fix round 1)
    if (el.value.length > MAX_PASTE) {
      el.value = '';
      ui.importText = '';
      ui.oversize = true;
      importMsg = oversizeMsg();
      render();
      return;
    }
    ui.importText = el.value;
    ui.oversize = false;
  } else if (a === 'joinText') {
    if (!pm) return;
    // As the GM's box: an oversized paste is refused at once and the box emptied
    if (el.value.length > MAX_PASTE) {
      el.value = '';
      pm.joinText = '';
      pm.joinMsg = {
        kind: 'error',
        html: '<b>Not added.</b> That paste is too long to be a character code. The box was cleared. Nothing changed.',
      };
      render();
      return;
    }
    pm.joinText = el.value;
  } else if (a === 'rs') rs[b] = el.value;
  else if (a === 'sheet' && sheet) sheet[b] = el.value;
  else if (a === 'rem') {
    ui.rem[b] = el.value;
    if (b === 'kind') render();
  } else if (a === 'fx') {
    ui.fx[b] = el.value;
    if (b === 'kind') render();
  } else if (a === 'addSkill') {
    ui.addSkill[b] = el.value;
    ui.addSkill.msg = '';
  }
  const c = cur();
  if (a === 'sheet' && sheet && c) {
    const lv = $('live');
    if (lv) html(lv, sheet.type === 'damage' ? dmgLive(c) : healLive(c));
  }
  if (a === 'rs' && (b === 'mod' || b === 'target') && c && ui.tab === 'roll') {
    const keep = focusKey();
    html($('main'), `<div class="view" ${tid('view-roll')} id="view">${rollHtml(c)}</div>`);
    restoreFocus(keep);
  }
});
document.addEventListener('change', (e) => {
  const el = e.target,
    ds = el.dataset || {};
  if (ds.kitw) {
    kitWealthTo(ds.kitw, el.value);
    render();
  } else if (ds.kitsort) {
    kui.sort = KIT_SORTS.some(([v]) => v === el.value) ? el.value : 'name';
    kui.menu = null;
    render();
  } else if (ds.edit) {
    editField(ds.edit, el.value);
    render();
  } else if (ds.stat) {
    editStat(ds.stat, ds.which, el.value);
    render();
  } else if (ds.rank) {
    rankTo(ds.rank, clamp(toInt(el.value, 0), 0, 15));
    render();
  } else if (ds.cw) {
    const c = cur();
    const w = Object.assign({}, own(c.attacks, ds.name), { [ds.cw]: el.value });
    doOp({
      type: 'customWeapon',
      cid: c.id,
      name: ds.name,
      die: w.die || '',
      stat: w.stat || '',
      range: w.range === 'Ranged' ? 'Ranged' : 'Melee',
    });
    render();
  } else if (ds.change === 'untr') {
    rs.untr = el.value;
    rs.err = '';
    render();
  } else if (ds.live === 'addSkill.stat' || ds.live === 'sheet.dtype') {
    /* already stored on input */
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.dataset && e.target.dataset.fight === 'junkName') {
    // W2-C AC5: Enter in the Junk name box pulls the item out, like the button
    e.preventDefault();
    const b = document.querySelector('[data-act="fight-junk-go"]');
    if (b) b.click();
    return;
  }
  // Spec ZF AC-S2: Escape closes the phone header's menu; focus goes back to its button
  const hm = e.key === 'Escape' && ui.hdMenu && $('hdr').querySelector('.hd-menu');
  if (hm && hm.getClientRects().length && !document.querySelector('#sheet [role="dialog"], dialog[open]')) {
    ui.hdMenu = false;
    render();
    const b = $('hdr').querySelector('.hd-menu');
    if (b) b.focus({ preventScroll: true });
    return;
  }
  if (e.key === 'Escape' && sheet) {
    sheet = null;
    render();
  } else if (e.key === 'Escape' && (fui.item || fui.sel) && ui.tab === 'status') {
    fui.item = null;
    fui.sel = null;
    fui.picks = [];
    render();
  } else if (e.key === 'Escape' && (kui.preview || kui.pos) && ui.tab === 'kit') {
    kui.preview = null;
    kui.pos = null;
    render();
  } else if (e.key === 'Escape' && kui.menu && ui.tab === 'kit') {
    kui.menuFocus = kui.menu;
    kui.menu = null;
    render();
  }
});

// ---------------------------------------------------------------- party mode (spec F4, docs/TRACKER-UI.md "Party mode")
const PARTY_FINAL = ['signed-out', 'missing', 'busy', 'error'];
const isGm = () => {
  const y = pm && pm.store && pm.store.you();
  return !!pm && (y ? y.role : pm.role) === 'gm';
};
const myCrawler = () => {
  const y = pm && pm.store && pm.store.you();
  return y ? y.crawlerId : null;
};
// Spec W1: a player in a live party who has claimed a crawler gets four tabs (Fight, Roll, Gear, Sheet)
const claimedPlayer = () => !!pm && !pm.final && !isGm() && !!myCrawler() && recs.some((r) => r.id === myCrawler());
const partyLive = () => !!pm && !!pm.store && pm.store.status() === 'open' && !pm.final;
// Spec GC: the game clock. The header strip for everyone in a game; the player's Floor clock tile (DCCClockUI.tile),
// made on first use
let clockTile = null;
function clockT() {
  if (!clockTile && pm && typeof DCCClockUI !== 'undefined')
    clockTile = DCCClockUI.tile({
      role: 'player',
      getState: () => (pm && pm.store ? pm.store.state() : null),
      cid: () => myCrawler(),
      send: (op) =>
        partyLive()
          ? pm.store.send(op).then((out) => {
              sync();
              return out.result;
            })
          : Promise.reject(new Error('closed')),
      redraw: () => render(),
    });
  return clockTile;
}
function clockHeadHtml() {
  const s = pm && !pm.final && pm.store ? pm.store.state() : null;
  return s && typeof DCCClockUI !== 'undefined' ? DCCClockUI.headHtml(s.clock, s.fight) : '';
}
// The viewer may change this crawler: everyone in this-device mode; in a party the GM, or the player who claimed it
const mayAct = (c) => !pm || (!!c && (isGm() || myCrawler() === c.id));
// The table (GET /api/me answers there, or the page carries the table's meta); the demo otherwise
const onTableApp = () => (!!pm && !!pm.table) || tableMeta();
// Spec ZB4-AC1: on the table the DM board is the one place to run a fight, give loot and invite players
const boardRuns = () => !!pm && !pm.final && isGm() && onTableApp();
// Spec ZB4-AC3, ZC4-AC1: a sample is a crawler the server seeded as one (`sample: true`); DCCPanels.isSample holds
// the rule, with the fallback for records stored before the flag existed
const isSample = (r) => DCCPanels.isSample(r, recs);
const sampleChip = (r) => (isSample(r) ? `<span class="ch smp" ${tid('sample-chip')}>Sample</span>` : '');
const pEntry = (id) => {
  const st = pm && pm.store && pm.store.state();
  return st ? st.crawlers.find((x) => x.rec.id === id) || null : null;
};
function syncParty() {
  const st = pm.store && pm.store.state();
  recs = st ? st.crawlers.map((c) => c.rec) : [];
  logs = Object.create(null);
  undos = Object.create(null);
  recs.forEach((r) => {
    logs[r.id] = (own(st.logs, r.id) || []).slice().reverse();
    undos[r.id] = [];
  });
  if (ui.cur && !recs.some((r) => r.id === ui.cur)) {
    ui.cur = null;
    res = null;
    sheet = null;
  }
  // /p/<id>?crawler=<cid> (the DM board's roster-open, spec H4-AC6): open on that crawler's Status, once.
  // ?crawler=mine (the table home's Play, T2): the player's own crawler, as soon as it has one (assigned or claimed).
  // A GM who owns a crawler opens on it in the GM view; a GM who owns none sees no change (spec U8-AC5).
  if (st && pm.want === 'mine' && isGm() && !myCrawler()) pm.want = null;
  const wantId = pm.want === 'mine' && !recs.some((r) => r.id === 'mine') ? (st ? myCrawler() : null) : pm.want;
  const wanted = !!wantId && recs.some((r) => r.id === wantId);
  if (wanted) {
    ui.cur = wantId;
    ui.tab = pm.wantSheet ? 'edit' : 'status';
    pm.wantSheet = false;
    res = null;
    sheet = null;
    if (pm.wantDelete && pm.want === 'mine' && wantId === myCrawler()) {
      ui.tab = 'edit';
      const c = recs.find((r) => r.id === wantId);
      setTimeout(() => askRemove(c), 0);
    }
    pm.want = null;
  }
  if (st && pm.wantDelete && pm.want === null) {
    pm.wantDelete = false;
    dropDeleteParam();
  }
  // On the table a member the GM assigned a crawler to lands on it (spec H5-AC4): it is selected (its party-row is
  // current) on opening the party, and when the assign arrives while the join screen shows.
  const mine = st ? myCrawler() : null;
  const moved = !pm.landed || mine !== pm.mine;
  if (st && pm.table && !isGm() && mine && moved && !wanted && recs.some((r) => r.id === mine)) {
    ui.cur = mine;
    res = null;
    sheet = null;
  }
  if (st) {
    pm.landed = true;
    pm.mine = mine;
    // Spec W1-AC2: claiming lands on Fight; a release brings the Party tab back
    const cl = claimedPlayer();
    if (pm.cl !== undefined && cl !== pm.cl && !isGm()) {
      if (cl) {
        ui.cur = mine;
        if (!wanted) ui.tab = 'status';
      } else ui.tab = 'party';
    }
    pm.cl = cl;
    if (pm.char && !prompt) bringCharacter(); // a GM's own character too (spec U8-AC5)
  }
  if (!ui.cur && recs.length) ui.cur = myCrawler() || recs[0].id;
}
const PARTY_REFUSED = {
  taken: 'Someone else claimed that crawler first.',
  not_found: 'That crawler is no longer in the party.',
  forbidden: "That isn't yours to change.",
  invalid: "That can't be done right now.",
};
function partyOp(op, then, fail, quiet) {
  if (!partyLive()) {
    toast('Not connected: wait for Live, then try again.');
    if (fail) fail(null);
    return null;
  }
  pm.store.send(op).then(
    (out) => {
      sync();
      if (then) then(out);
      render();
    },
    (e) => {
      const code = e && e.message;
      if (code === 'stale') {
        const r = recs.find((x) => x.id === op.cid);
        pm.stale = { name: r ? sname(r) : 'That crawler' };
      } else if (code === 'rate') pm.rate = true;
      else if (!quiet && code !== 'dropped' && code !== 'closed' && code !== 'busy')
        // Spec ZC2-AC3: a refused edit on a player's own crawler is something only the DM raises
        toast(
          code === 'forbidden' && op.type === 'edit' && !isGm() && myCrawler() === op.cid
            ? 'Only your DM can raise that.'
            : own(PARTY_REFUSED, code) || own(REFUSED, code) || "That can't be done right now.",
        );
      if (fail) fail(quiet ? code || 'invalid' : e);
      render();
    },
  );
  return true;
}
// An event arriving while someone types in an edit field waits until the field is left, so the typing isn't lost
let renderLater = false;
function partyChanged() {
  const st = pm.store.status();
  if (PARTY_FINAL.indexOf(st) >= 0) partyFinal(st);
  sync();
  combatNotify();
  const a = document.activeElement;
  if (
    a &&
    a.dataset &&
    (a.dataset.edit || a.dataset.stat || a.dataset.rank || a.dataset.cw || a.dataset.kitw || a.dataset.kv)
  )
    renderLater = true;
  else render();
}
document.addEventListener('focusout', () => {
  if (!renderLater) return;
  renderLater = false;
  setTimeout(render, 0);
});
function partyFinal(kind, why) {
  pm.final = kind;
  if (why) pm.why = why;
  if (kind === 'missing') lsDel(INVITE_KEY + pm.id);
  if (pm.store) pm.store.stop();
  sheet = null;
  res = null;
}
// Opening /p/<id>: a link's fragment is removed straight away, then traded once; otherwise the cookie is asked about.
// With a fragment the page asks /me first: a device that is already this party's GM never trades an invite link
// (it would become a player and lose the GM seat); it shows a note instead (review-F4 decision 5).
async function partyBoot() {
  const m = /^#(gm|join)=([A-Za-z0-9_-]{1,128})$/.exec(location.hash);
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  pm.invite = pm.invite || lsGet(INVITE_KEY + pm.id);
  let r = m ? await PartyApi.me(pm.id) : null;
  if (m && m[1] === 'join' && r.status === 200 && r.json && r.json.role === 'gm') pm.gmNote = true;
  else if (m) r = await PartyApi.session(pm.id, m[1], m[2]);
  else r = await PartyApi.me(pm.id);
  if (r.status !== 200 || !r.json) {
    const s = r.status;
    if (s === 401 || s === 403) partyFinal('signed-out');
    else if (s === 404) {
      // On the table (GET /api/me answers only there) a 404 means "not a member": the party is not revealed, so the
      // page says signed-out, as the board does (spec H2-AC3, H4 table rule). On the demo it is a missing party.
      pm.table = await onTable();
      partyFinal(pm.table ? 'signed-out' : 'missing');
    } else if (s === 503) partyFinal('busy');
    else
      partyFinal(
        'error',
        s === 429
          ? 'Too many tries with a wrong link from here. Wait an hour, or ask the DM for a new link.'
          : s === 409
            ? 'This game has no free seats. Ask the DM.'
            : s === 0
              ? "The game server can't be reached right now. Check the connection and reload."
              : 'The game server had a problem. Try again later.',
      );
    render();
    return;
  }
  pm.role = r.json.role;
  // Spec ZA3-AC3: the front page's Continue card reads this ({ id, as }); Log out clears it (it starts dccParty.)
  lsSet(LAST_KEY, JSON.stringify({ id: pm.id, as: pm.role === 'gm' ? 'gm' : 'play' }));
  // A player on the table lands on the crawler the GM assigned (H5-AC4); GET /api/me answers only on the table
  pm.table = await onTable();
  if (pm.role === 'gm') loadCode();
  if (m && m[1] === 'gm') pm.gmLink = location.origin + location.pathname + '#gm=' + m[2];
  pm.store = PartyStore.create({ partyId: pm.id });
  pm.store.subscribe(partyChanged);
  pm.store.start();
  render();
}
// "Start a live party" on /tracker/ (F4-AC2): only the invite link is kept on this device
async function startParty() {
  ui.starting = true;
  ui.startMsg = '';
  render();
  const r = await PartyApi.create();
  ui.starting = false;
  if (r.status === 201 && r.json && /^[0-9a-f]{64}$/.test(r.json.partyId)) {
    // The GM secret never goes into a URL (review-F4 decision 6): this page moves to /p/<id> with no fragment and
    // runs the party in place, holding the GM link in memory only. This device already has the GM cookie.
    const id = r.json.partyId;
    const base = location.origin + '/p/' + id;
    const invite = base + '#join=' + r.json.inviteSecret;
    storeInvite(id, invite);
    history.pushState(null, '', '/p/' + id);
    rememberTracker();
    pm = newPm(id);
    pm.gmLink = base + '#gm=' + r.json.gmSecret;
    pm.invite = invite;
    recs = [];
    logs = Object.create(null);
    undos = Object.create(null);
    Object.assign(ui, { tab: 'party', cur: null, importText: '', removeAsk: false });
    importMsg = null;
    sheet = null;
    res = null;
    partyHook();
    render();
    partyBoot();
    return;
  }
  if (r.status === 503) ui.startBusy = true;
  else
    ui.startMsg =
      r.status === 429
        ? 'Too many new games from here in the last hour. Try again later.'
        : r.status === 0
          ? "Couldn't reach the game server. Check the connection and try again."
          : "Couldn't start a game right now. Try again later.";
  render();
}
async function resetLink(which) {
  pm.linkMsg = null;
  const call = PartyApi.reset(pm.id, which);
  const r = await (which === 'gm' && pm.store ? pm.store.expectReset(call) : call);
  if (r.status === 200 && r.json && typeof r.json.secret === 'string') {
    const link = location.origin + location.pathname + (which === 'gm' ? '#gm=' : '#join=') + r.json.secret;
    if (which === 'gm') pm.gmLink = link;
    else {
      pm.invite = link;
      storeInvite(pm.id, link);
    }
    pm.linkMsg = {
      kind: 'ok',
      t:
        which === 'gm'
          ? 'New DM link made. The old one no longer works.'
          : 'New invite link made. Players must open it again.',
    };
  } else pm.linkMsg = { kind: 'error', t: "Couldn't make a new link. Try again." }; // spec ZB1-AC1: never a notice
  render();
}
// Spec J2-AC1: the party code, fetched from the server each time the page opens the party; held in memory only
const PARTY_CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
async function loadCode() {
  const id = pm.id;
  const r = await PartyApi.code(id);
  if (!pm || pm.id !== id) return;
  if (r.status === 200 && r.json && PARTY_CODE.test(String(r.json.partyCode))) pm.code = r.json.partyCode;
  else pm.codeMsg = { kind: 'error', t: "Couldn't load the game code. Reload to try again." };
  render();
}
async function resetCode() {
  pm.codeAsk = false;
  pm.codeMsg = null;
  const r = await PartyApi.codeReset(pm.id);
  if (r.status === 200 && r.json && PARTY_CODE.test(String(r.json.partyCode))) {
    pm.code = r.json.partyCode;
    pm.codeMsg = { kind: 'ok', t: 'New game code made. The old code no longer works.' };
  } else if (r.status === 401) partyFinal('signed-out');
  else if (r.status === 404) partyFinal('missing');
  else pm.codeMsg = { kind: 'error', t: "Couldn't make a new code. Try again." };
  render();
}
async function copyCode() {
  if (!pm.code) return;
  let blocked = false;
  try {
    await navigator.clipboard.writeText(pm.code);
    pm.codeMsg = { kind: 'ok', t: 'Game code copied.' };
    pm.codeCopied = Date.now();
    setTimeout(() => {
      if (pm && pm.codeCopied && Date.now() - pm.codeCopied >= 2000) {
        pm.codeCopied = 0;
        render();
      }
    }, 2100);
  } catch (e) {
    blocked = true;
    if (phoneMq.matches) ui.hdMenu = true; // the code is behind the phone header's menu: show it, or it can't be selected
    pm.codeMsg = { kind: 'ok', t: 'Copying was blocked here. The code is selected: copy it yourself.' };
  }
  render();
  if (blocked) {
    // select after the render, which redraws the header
    const el =
      document.querySelector('[data-testid="invite-strip"][open] [data-testid="party-code"]') ||
      document.querySelector('[data-testid="header-code-value"]') ||
      document.querySelector('[data-testid="party-code"]');
    if (el) window.getSelection().selectAllChildren(el);
  }
  toast(pm.codeMsg.t);
}
// Spec Z3-AC3: the party card's Delete, through the approve pop-up (its lines: DCCConfirm.partyLines)
async function askDeleteParty() {
  if (pm.deleteBusy) return;
  const st = pm.store && pm.store.state();
  const party = (st && st.party && st.party.name) || 'this game';
  const list = recs.map((r) => {
    const e = pEntry(r.id);
    return { name: sname(r), claimed: !!(e && e.claimed) };
  });
  const ok = await DCCConfirm.ask({
    title: `Delete ${party}?`,
    lines: DCCConfirm.partyLines(list, onTableApp()),
    approveTid: 'party-delete-confirm',
    cancelTid: 'party-delete-cancel',
  });
  if (ok) deleteParty();
}
async function deleteParty() {
  pm.deleteAsk = false;
  pm.deleteBusy = true;
  pm.linkMsg = null;
  render();
  const r = await PartyApi.remove(pm.id);
  pm.deleteBusy = false;
  if (r.status === 204 || r.status === 404) partyFinal('missing');
  else if (r.status === 401) partyFinal('signed-out');
  else pm.linkMsg = { kind: 'error', t: "Couldn't delete the game. Nothing changed. Try again." };
  render();
}
async function copyLink(which) {
  const el = document.querySelector(
    which === 'invite'
      ? '[data-testid="invite-strip-link"],[data-testid="link-invite"]'
      : `[data-testid="link-${which}"]`,
  );
  const text = which === 'gm' ? pm.gmLink : pm.invite;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    pm.linkMsg = { kind: 'ok', t: which === 'gm' ? 'DM link copied. Keep it private.' : 'Invite link copied.' };
  } catch (e) {
    if (el) window.getSelection().selectAllChildren(el);
    pm.linkMsg = { kind: 'ok', t: 'Copying was blocked here. The link is selected: copy it yourself.' };
  }
  render();
}
// ---------------------------------------------------------------- join screen (spec H5, docs/TRACKER-UI.md "Join screen")
// A player who owns no crawler claims an unclaimed one or brings exactly one code of its own (H2-AC6): the code is
// checked here first (size, prefix, damage), so a bad one sends nothing and changes nothing.
const JOIN_REFUSED = {
  forbidden: 'You already have a crawler in this game, so this one was not added. Nothing changed.',
  invalid: 'The game server could not read that code. Copy it again. Nothing changed.',
  cap: 'This game is full. Ask the DM. Nothing changed.',
  rate: 'Too many changes at once. Wait a moment and try again.',
};
function joinRefused(code) {
  return esc(own(JOIN_REFUSED, code) || "Your crawler couldn't be added right now. Try again. Nothing changed.");
}
function joinImport() {
  pm.joinMsg = null;
  const fail = (html) => {
    pm.joinMsg = { kind: 'error', html };
  };
  const text = pm.joinText || '';
  if (text.length > MAX_PASTE) {
    pm.joinText = '';
    return fail(
      `<b>Not added.</b> That paste is too long to be a character code. The box was cleared. Nothing changed.`,
    );
  }
  const codes = splitCodes(text);
  if (!codes.length) return fail("Paste your character's code first (it starts DCC5. or DCT1.). Nothing changed.");
  if (codes.length > 1)
    return fail(
      `<b>Not added.</b> Paste one code only: your own crawler (that box held ${codes.length}). Nothing changed.`,
    );
  const code = codes[0];
  if (code.length > maxFor(code))
    return fail(
      `<b>Not added.</b> That code is too long to be a character code (over ${maxFor(code).toLocaleString('en')} characters). Nothing changed.`,
    );
  const r = readCode(code, 0);
  if (r.why) return fail(`<b>Not added.</b> That code ${r.why}. Nothing changed.`);
  // A player can't replace another crawler, so the duplicate prompt is skipped: a copy joins as the player's own
  r.dupDone = true;
  r.join = true;
  queue = [r];
  ui.done = { added: 0, replaced: 0, kept: 0, join: true };
  next();
}
// ?character=<id> (spec U4-AC3, U5-AC6): a player with no crawler here fetches the saved code, imports exactly that
// one code, and on the ack deletes the saved row and drops the parameter; one who has a crawler keeps the row
function dropCharParam() {
  const q = new URLSearchParams(location.search);
  q.delete('character');
  const s = q.toString();
  history.replaceState(null, '', location.pathname + (s ? '?' + s : ''));
}
async function bringCharacter() {
  const id = pm.char;
  pm.char = null;
  if (myCrawler()) {
    pm.charMsg = 'You already have a character in that game.';
    dropCharParam();
    return;
  }
  const r = await PartyApi.call('GET', '/api/characters/' + id);
  if (r.status === 200 && r.json && r.json.placing !== pm.id) {
    pm.charMsg = 'That character is not set to join this game. Go back to your characters and choose it again.';
    dropCharParam();
    render();
    return;
  }
  const code = r.status === 200 && r.json && typeof r.json.code === 'string' ? r.json.code : '';
  const q = code && code.length <= maxFor(code) ? readCode(code, 0) : { why: 'is not readable' };
  if (q.why) {
    pm.charMsg = "That character couldn't be brought in. Go back to your characters and try again.";
    render();
    return;
  }
  q.dupDone = true;
  q.join = true;
  q.charId = id;
  queue = [q];
  ui.done = { added: 0, replaced: 0, kept: 0, join: true };
  next();
  render();
}
function charMsgHtml() {
  return pm && pm.charMsg
    ? `<div class="msg" role="status" ${tid('char-msg')}>${esc(pm.charMsg)} <button class="btn" data-act="char-msg-ok" ${tid('char-msg-ok')}>OK</button></div>`
    : '';
}
// Spec ZB2-AC2: on the table the join screen lists the caller's characters not yet in a game (GET /api/characters),
// each a "Bring <name>" button; a pick is placed in this game with the request "Use in a game" sends on /play/
// (POST /api/characters/<id>/placing), then brought in and claimed as a ?character= link does (bringCharacter).
const CHAR_ID = /^[A-Za-z0-9_-]{1,64}$/;
const hasOwnToBring = () => !!pm && !!pm.bring && pm.bring.list.length > 0 && onTableApp();
async function loadBring() {
  pm.bring = { state: 'loading', list: [] };
  const r = await PartyApi.call('GET', '/api/characters');
  const rows = r.status === 200 && r.json && Array.isArray(r.json.unplaced) ? r.json.unplaced : [];
  pm.bring = {
    state: 'ready',
    list: rows
      .filter((c) => c && CHAR_ID.test(String(c.id)) && (!c.placing || c.placing === pm.id))
      .map((c) => ({ id: String(c.id), name: String(c.name || 'Character').slice(0, 60) })),
  };
  render();
}
const BRING_REFUSED = {
  has_crawler: 'You already have a character in this game.',
  placing: 'This character is already joining another game. Cancel that on Play a character first.',
};
async function bringPick(id) {
  const b = pm.bring;
  if (!b || b.busy || !b.list.some((x) => x.id === id) || !CHAR_ID.test(id)) return;
  b.busy = true;
  pm.joinMsg = null;
  render();
  const r = await PartyApi.call('POST', '/api/characters/' + encodeURIComponent(id) + '/placing', { partyId: pm.id });
  b.busy = false;
  if (r.status !== 200) {
    const code = r.status === 409 && r.json ? r.json.error : '';
    const t =
      r.status === 404
        ? "That character wasn't found, or you're not in this game."
        : r.status === 0
          ? "The game server can't be reached right now. Try again."
          : own(BRING_REFUSED, code) || "The character couldn't be placed. Try again.";
    pm.joinMsg = { kind: 'error', html: esc(t) };
    render();
    return;
  }
  b.list = b.list.filter((x) => x.id !== id);
  pm.char = id;
  bringCharacter();
}
function joinHtml() {
  const free = recs.filter((r) => {
    const e = pEntry(r.id);
    return !(e && e.claimed);
  });
  const jm = pm.joinMsg;
  const busy = !!prompt;
  // Spec ZA2-AC7: on the table a character joins a game from Play a character (one character, one game), so the
  // paste box is not here; the demo keeps it
  const table = pm.table || tableMeta();
  if (table && !pm.bring) setTimeout(() => pm && !pm.bring && loadBring(), 0);
  const toBring = table && pm.bring ? pm.bring.list : [];
  // Spec ZB4-AC3: with characters of their own to bring, the samples are not offered as "This is me"
  const offer = toBring.length ? free.filter((r) => !isSample(r)) : free;
  const picks = offer.length
    ? `<div class="join-picks">${offer.map((r) => `<button class="btn gold" data-act="claim" data-join="1" data-id="${esc(r.id)}" ${tid('join-claim')}>This is me: ${esc(sname(r))}</button>`).join('')}</div>`
    : `<p class="sm">${toBring.length ? 'Or pick a character of your own below.' : recs.length ? 'Every crawler here has a player already.' : 'No crawlers here yet.'}${table ? '' : ' Bring yours with its code.'}</p>`;
  const head = `<section class="card gold join" aria-labelledby="join-h" ${tid('join-screen')}><div class="h4"><h2 id="join-h">Join this game</h2></div>`;
  if (table) {
    const bb = pm.bring && pm.bring.busy;
    const bring = toBring.length
      ? `<div class="fld join-bring"><span class="lbl">Or bring a character you made</span><div class="join-picks">${toBring.map((x) => `<button class="btn pri" data-act="bring-pick" data-id="${esc(x.id)}" ${tid('join-bring-pick')} ${bb || busy ? 'disabled' : ''}>Bring ${esc(x.name)}</button>`).join('')}</div></div>`
      : `<p class="sm">To bring a character you made, use <a href="${FRONT}play/" ${tid('join-play-link')}>Play a character</a>.</p>`;
    return `${head}
  <p class="sm">Pick the crawler that is yours. Then you change only that one; the others are read-only.</p>
  ${picks}
  ${bring}
  ${jm ? `<div class="msg" id="jmsg" data-kind="${jm.kind}" role="alert" ${tid('join-msg')}>${jm.html}</div>` : ''}</section>`;
  }
  return `${head}
  <p class="sm">Pick the crawler that is yours, or bring your own with its code. Then you change only that one; the others are read-only.</p>
  ${picks}
  <div class="fld"><label for="jimp">Your character's code (DCC5 from the builder, or DCT1 from a tracker)</label><textarea class="inp${jm ? ' err' : ''}" id="jimp" data-live="joinText" ${tid('join-import')} placeholder="DCC5.…" spellcheck="false" autocomplete="off"${jm ? ' aria-describedby="jmsg"' : ''}>${esc(pm.joinText)}</textarea><small class="sm">One code: the character you made. It joins this game as yours.</small></div>
  ${jm ? `<div class="msg" id="jmsg" data-kind="${jm.kind}" role="alert" ${tid('join-msg')}>${jm.html}</div>` : ''}
  <button class="btn pri" data-act="join-import" ${tid('join-import-go')} ${busy ? 'disabled' : ''}>Bring my crawler</button></section>`;
}
function partyAct(a, ds) {
  switch (a) {
    case 'party-start':
      if (!ui.starting) startParty();
      return true;
    case 'char-msg-ok':
      pm.charMsg = '';
      return true;
    case 'bring-pick':
      bringPick(String(ds.id || ''));
      return true;
    case 'claim': {
      const id = ds.id;
      // Spec W1-AC2: a claim, from the join screen or the party row, lands on Fight
      doOp({ type: 'claim', cid: id }, () => {
        const r = recs.find((x) => x.id === id);
        if (pm) pm.want = null;
        ui.cur = id;
        ui.tab = 'status';
        res = null;
        if (r) toast(`You are ${sname(r)}`);
      });
      break;
    }
    case 'party-release':
      doOp({ type: 'release', cid: ds.id });
      break;
    case 'join-import':
      joinImport();
      break;
    case 'link-copy':
      copyLink(ds.v);
      return true;
    case 'link-reset':
      resetLink(ds.v);
      return true;
    case 'party-delete':
      askDeleteParty();
      return true;
    case 'code-copy':
      copyCode();
      return true;
    case 'code-reset':
      pm.codeAsk = true;
      break;
    case 'code-reset-cancel':
      pm.codeAsk = false;
      break;
    case 'code-reset-confirm':
      resetCode();
      return true;
    case 'party-delete-cancel':
      pm.deleteAsk = false;
      break;
    case 'party-delete-confirm':
      deleteParty();
      return true;
    case 'stale-ok':
      pm.stale = null;
      break;
    case 'rate-ok':
      pm.rate = false;
      break;
    case 'gm-note-ok':
      pm.gmNote = false;
      break;
    case 'conn-retry':
      if (pm.store) pm.store.reconnect();
      break;
    default:
      return false;
  }
  render();
  return true;
}
const CONN = { connecting: 'Connecting…', open: 'Live', reconnecting: 'Reconnecting…', closed: 'Offline' };
function partyBarHtml() {
  const st = pm.store ? pm.store.status() : 'connecting';
  const state = PARTY_FINAL.indexOf(st) >= 0 ? 'closed' : st;
  const s = pm.store && pm.store.state();
  // Spec ZA5-AC5: one live indicator in the header: save-state says Live; this pill shows only while not connected
  // Spec ZF AC-S2: on a phone the row waits in the header's menu while Live; not Live, its pill stays in view
  const live = state === 'open';
  return `<div class="r1 pbar${live ? ' hd-more' : ''}" ${tid('party-bar')}><small${live ? '' : ' class="hd-more"'}><b ${tid('party-name')}>${esc(s ? s.party.name : 'Live game')}</b> · <span ${tid('party-role')}>${isGm() ? 'DM' : 'Player'}</span></small>${state === 'open' ? '' : `<span class="sv conn ${state}" data-state="${state}" role="status" ${tid('conn-state')}>${CONN[state]}</span>`}${state === 'closed' && !pm.final ? `<button class="btn" data-act="conn-retry" ${tid('conn-retry')}>Reconnect</button>` : ''}</div>`;
}
const NOTICES = {
  'signed-out': [
    'signed-out',
    'This link no longer works',
    'The DM made a new link, or this device has no seat in this game. Ask the DM for the current link and open it here.',
  ],
  missing: ['party-missing', 'This game is gone', 'The DM deleted it, or the link is wrong. Nothing about it is kept.'],
  busy: [
    'party-busy',
    'The live games are busy today',
    "So many crawlers came through that the site has used up today's share. Your game is kept: come back after midnight UTC and open your link again.",
  ],
  error: ['party-error', 'Something went wrong', ''],
};
const LAST_KEY = 'dccParty.last';
// The table serves this page with <meta name="dcc-library" content="api"> (src/worker/table.js); the demo without it
const tableMeta = () => {
  const m = document.querySelector('meta[name="dcc-library"]');
  return !!m && m.getAttribute('content') === 'api';
};
// Spec ZA1-AC1: the table's own pages show Home and Log out, the device tracker (/tracker/) included
if (tableMeta()) {
  DCCLogout.known(true);
  if ($('hdr')) DCCLogout.place($('hdr'));
}
async function onTable() {
  const r = await PartyApi.call('GET', '/api/me');
  const yes = r.status === 200 && !!r.json && typeof r.json.email === 'string';
  DCCLogout.known(yes);
  return yes;
}
function noticeHtml() {
  const [id, title0, notice] = NOTICES[pm.final];
  const title = notInGame() ? "You're not in this game" : title0;
  const text =
    pm.final === 'signed-out' && pm.table
      ? "You aren't a member of this game, or it no longer exists. Ask the DM to add you."
      : notice;
  return `<div class="view"><div class="card warn notice" role="alert" ${tid(id)}><h2>${title}</h2><p>${esc(text || pm.why || 'Try again later.')}</p><a class="btn pri" href="${FRONT}" ${tid('party-home')}>Back to the front page</a></div></div>`;
}
// Spec V3-AC1: the GM's invite link, in view on every tab of the party page
// Spec ZB4-AC1: not on the table, where the DM board has it
function inviteStripHtml() {
  if (!pm || pm.final || !isGm() || onTableApp()) return '';
  const lm = ui.tab === 'party' ? null : pm.linkMsg;
  const cm = pm.codeMsg;
  const code = `<div class="pcode"><span class="lbl">Game code</span><b class="pcode-v" ${tid('party-code')} aria-live="polite">${pm.code ? esc(pm.code) : '····-····'}</b><p class="sm">Read it out: players type it on Play a character or at <b>${esc(location.host)}/join/</b>.</p>${
    pm.codeAsk
      ? `<p class="sm">The old code stops working. Players already in stay in.</p><div class="row"><button class="btn red" data-act="code-reset-confirm" ${tid('party-code-reset-confirm')}>Make a new code</button><button class="btn" data-act="code-reset-cancel" ${tid('party-code-reset-cancel')}>Keep this code</button></div>`
      : `<div class="row"><button class="btn" data-act="code-copy" ${tid('party-code-copy')} ${pm.code ? '' : 'disabled'}>Copy code</button><button class="btn" data-act="code-reset" ${tid('party-code-reset')}>New code</button></div>`
  }${cm ? `<div class="msg${cm.kind === 'ok' ? ' okm' : ''}" data-kind="${cm.kind}" role="status" ${tid('party-code-msg')}>${esc(cm.t)}</div>` : ''}</div>`;
  return `<details class="card gold invite-fold" ${tid('invite-strip')} data-fold="invite"${pm.inviteOpen ? ' open' : ''}><summary><span class="fold-mk" aria-hidden="true"><span class="mk-c">▸</span><span class="mk-o">▾</span></span> Invite players</summary>${code}<div class="pinv">${
    pm.invite
      ? `<span class="lbl">Or share the invite link</span><code class="lnk" ${tid('invite-strip-link')}>${esc(pm.invite)}</code><p class="sm">Players open this link to join.</p><div class="row"><button class="btn" data-act="link-copy" data-v="invite" ${tid('invite-strip-copy')}>Copy invite link</button></div>`
      : `<p class="sm">This device has no invite link. Make a new one to share it (players then open the new one).</p><div class="row"><button class="btn" data-act="link-reset" data-v="invite" ${tid('invite-strip-new')}>New invite link</button></div>`
  }</div>${lm ? `<div class="msg${lm.kind === 'ok' ? ' okm' : ''}" data-kind="${lm.kind}" role="status">${esc(lm.t)}</div>` : ''}</details>`;
}
// Spec W3-AC1, ZE1/ZE2: the DM's bar in the header, the same row as the DM board's: the game code (a tap copies it),
// DM board (table only), Character sheets (this page), a gap, then Home and Log out (DCCLogout puts them in the slot)
// (on a phone the code itself waits in the menu, so the button's words say what it copies: ZF3-AC1, ZF4-AC1)
const phoneMq = window.matchMedia('(max-width: 599px)');
phoneMq.addEventListener('change', () => pm && pm.store && !pm.final && isGm() && partyChanged());
function dmBarHtml() {
  if (!pm || pm.final || !isGm()) return '';
  const done = pm.codeCopied && Date.now() - pm.codeCopied < 2000;
  const code = `<button class="btn hbtn hcode2" data-act="code-copy" ${tid('header-code')} title="Game code: tap to copy" ${pm.code ? '' : 'disabled'}><b class="k hd-wide">Game code</b> <b class="v hd-more" ${tid('header-code-value')}>${pm.code ? esc(pm.code) : '····-····'}</b> <b class="k">${done ? 'Copied' : phoneMq.matches ? 'Copy code' : 'Copy'}</b></button>`;
  const board = boardRuns()
    ? `<a class="hbtn hd-more" href="${FRONT}b/${esc(pm.id)}" ${tid('run-on-board')}>DM board</a>`
    : '';
  return `<nav class="dm-bar" aria-label="DM pages" ${tid('dm-bar')}>${code}${board}<a class="hbtn on hd-more" href="${FRONT}p/${esc(pm.id)}" aria-current="page" ${tid('party-nav-sheets')}>Character sheets</a><span class="dm-sp"></span><span class="dm-acct hd-more" data-acct-slot></span></nav>`;
}
function partyBannerHtml() {
  let h = '';
  if (pm.gmNote)
    h += `<div class="ban" role="status" ${tid('gm-note')}><b>You're the DM of this game; share the invite link instead</b><p class="sm">This device stays the DM. The invite link is for the players' devices.</p><div class="row"><button class="btn" data-act="gm-note-ok" ${tid('gm-note-ok')}>OK</button></div></div>`;
  if (pm.stale)
    h += `<div class="ban" role="alert" ${tid('stale-banner')}><b>${esc(pm.stale.name)} changed on another device first</b><p class="sm">Your change was not made, so nothing was overwritten. This is the current state: check it and try again.</p><div class="row"><button class="btn pri" data-act="stale-ok" ${tid('stale-ok')}>OK</button></div></div>`;
  if (pm.rate)
    h += `<div class="ban" role="status" ${tid('rate-banner')}><b>Too many changes at once</b><p class="sm">The game server asked this device to slow down. Wait a moment, then carry on.</p><div class="row"><button class="btn" data-act="rate-ok">OK</button></div></div>`;
  return h;
}
// The this-device page's start card (F4-AC2)
function startHtml() {
  if (ui.startBusy)
    return `<div class="card warn" ${tid('party-busy')} role="status"><div class="h4"><h3>The live games are busy today</h3></div><p class="sm">The site has used up today's share. Live games open again after midnight UTC: come back then. This device's tracker still works.</p></div>`;
  return `<div class="card gold"><div class="h4"><h3>Play together, live</h3></div><p class="sm">Start a live game and every phone at the table shows the same crawlers; a change on one appears on all. You get a private DM link, a short game code players type at /join/, and an invite link for the players. Crawlers on this device stay here.</p><button class="btn pri" data-act="party-start" ${tid('party-start')} ${ui.starting ? 'disabled' : ''}>${ui.starting ? 'Starting…' : 'Start a live game'}</button>${ui.startMsg ? `<div class="msg" data-kind="error" role="alert" ${tid('party-start-msg')}>${esc(ui.startMsg)}</div>` : ''}</div>`;
}
function linksHtml() {
  const lm = pm.linkMsg;
  // Spec ZB1-AC1: the table has no DM link (Access signs the DM in); the demo keeps it
  const table = onTableApp();
  return `<div class="card" ${tid('party-links')}><div class="h4"><h3>Invite links</h3></div>
  ${
    table
      ? ''
      : `<div class="fld"><span class="lbl">DM link · Keep this private</span>${pm.gmLink ? `<code class="lnk" ${tid('link-gm')}>${esc(pm.gmLink)}</code>` : `<p class="sm mut" ${tid('link-gm-hidden')}>Shown only when it is made. Make a new one to see it here (the old one then stops working).</p>`}
  <div class="row">${pm.gmLink ? `<button class="btn" data-act="link-copy" data-v="gm" ${tid('link-gm-copy')}>Copy DM link</button>` : ''}<button class="btn" data-act="link-reset" data-v="gm" ${tid('link-reset-gm')}>New DM link</button></div></div>`
  }
  <div class="fld"><span class="lbl">Invite link for players</span>${pm.invite ? `<code class="lnk" ${tid('link-invite')}>${esc(pm.invite)}</code>` : `<p class="sm mut" ${tid('link-invite-hidden')}>Not on this device. Make a new one to share it (players then open the new one).</p>`}
  <div class="row">${pm.invite ? `<button class="btn" data-act="link-copy" data-v="invite" ${tid('link-invite-copy')}>Copy invite link</button>` : ''}<button class="btn" data-act="link-reset" data-v="invite" ${tid('link-reset-invite')}>New invite link</button></div></div>
  ${lm ? `<div class="msg${lm.kind === 'ok' ? ' okm' : ''}" data-kind="${lm.kind}" role="status" ${tid('link-msg')}>${esc(lm.t)}</div>` : ''}
  <p class="sm mut">${table ? '' : 'Anyone with the DM link runs the game. '}Players open the invite link, then tap This is me on their crawler.</p></div>
  <div class="card warn"><div class="h4"><h3>Delete this game</h3></div><p class="sm">Removes every crawler, roll and link, for everyone. It can't be undone.</p>
  <button class="btn red" data-act="party-delete" ${tid('party-delete')} ${pm.deleteBusy ? 'disabled aria-busy="true"' : pm.store && pm.store.state() ? '' : 'disabled'}>${pm.deleteBusy ? 'Deleting…' : 'Delete game…'}</button></div>`;
}
// Controls that change state: disabled while not Live, and on a crawler this player didn't claim (read-only)
const FREE_ACTS = new Set([
  'tab',
  'fight-more',
  'fight-hot-add',
  'fight-cancel',
  'fight-item-close',
  'ov-fight',
  'recent-rolls-all',
  'sel',
  'log-filter',
  'roll-kind',
  'roll-opt',
  'roll-adv',
  'roll-dis',
  'roll-mod',
  'diff',
  'dice',
  'roll-done',
  'sheet-close',
  'ov',
  'export-copy',
  'code-top-copy',
  'link-copy',
  'link-reset',
  'party-delete',
  'party-delete-confirm',
  'code-copy',
  'code-reset',
  'code-reset-cancel',
  'code-reset-confirm',
  'party-delete-cancel',
  'stale-ok',
  'rate-ok',
  'gm-note-ok',
  'conn-retry',
  'open-roll',
  'open-evade',
  'attack-roll',
  'imp-clear',
  'untried',
  'cw-die',
  'cw-stat',
  'cw-range',
  'show-toggle',
  'kit-cancel',
  'kit-add-open',
  'kit-ov',
  'kit-layout',
  'kit-pos',
  'kit-pos-close',
  'lvl-cancel',
]);
const PARTY_VIEW_OPS = new Set([
  'claim',
  'bring-pick',
  'join-import',
  'imp-add',
  'party-release',
  'dup-replace',
  'dup-keep',
  'cw-confirm',
  'kit-menu',
]);
function lockControls() {
  if (!pm || pm.final) return;
  const live = partyLive();
  const c = cur();
  const ro = !live || !mayAct(c);
  document
    .querySelectorAll(
      '#main button, #main input, #main select, #main textarea, #sheet button, #sheet input, #sheet select, #sheet textarea',
    )
    .forEach((el) => {
      const a = el.dataset.act || '';
      if (FREE_ACTS.has(a) || el.dataset.kitsort || el.readOnly || (el.dataset.live || '').indexOf('rs.') === 0) return;
      if (ui.tab === 'party' && !el.closest('#sheet')) {
        if (!live && PARTY_VIEW_OPS.has(a)) el.disabled = true;
        return;
      }
      if (ui.tab === 'log' && !el.closest('#sheet')) return;
      if (ro) el.disabled = true;
    });
}

// ---------------------------------------------------------------- combat (spec M3): the GM's board and the player's strip
// The board and the strip (src/combat/) mount with the panel contract: { role, getState, subscribe, send, dom, library }.
// This-device mode: the LocalStore state (DCCActions, fight included), ops applied and saved as every other change.
// Party mode: the party store's state (the server sends `fight` in snapshots and events), ops sent over the socket.
const combat = {
  open: false,
  board: null,
  strip: null,
  subs: [],
  library: undefined,
  preselect: null,
  pendingChecked: false,
};
// "Start fight" from the Library (spec M4-AC5). The Library can't know which party is open, so this page notes its
// own path on load (only /tracker/ or a party page: the single-file test page notes nothing), and the Library leaves
// { encounterId, at } under COMBAT_PENDING for the tracker to pick up: the board opens with it selected, nothing more.
const COMBAT_TRACKER = 'dcc.combat.tracker',
  COMBAT_PENDING = 'dcc.combat.pending',
  PENDING_MS = 10 * 60 * 1000;
function rememberTracker() {
  if (/^\/(tracker\/|p\/[0-9a-f]{64})$/.test(location.pathname)) lsSet(COMBAT_TRACKER, location.pathname);
}
// Once, as the GM (or on this device): a pending entry under 10 minutes old opens the Combat panel with it selected.
// The entry is removed whatever its age; a player's page leaves it for the GM's.
function combatPending() {
  if (combat.pendingChecked || !combatGm() || boardRuns() || (pm && (pm.final || !pm.store))) return;
  combat.pendingChecked = true;
  const raw = lsGet(COMBAT_PENDING);
  if (raw === null) return;
  lsDel(COMBAT_PENDING);
  let p = null;
  try {
    p = JSON.parse(raw);
  } catch (e) {}
  const age = p && typeof p.at === 'number' ? Date.now() - p.at : NaN;
  if (!p || typeof p.encounterId !== 'string' || !p.encounterId || p.encounterId.length > 64) return;
  if (!(age >= 0 && age < PENDING_MS)) return;
  combat.preselect = { encounterId: p.encounterId };
  combat.open = true;
}
function combatNotify() {
  combat.subs.slice().forEach((fn) => fn());
}
store.subscribe(() => combatNotify());
const combatGm = () => !pm || isGm();
function combatState() {
  const st = pm ? pm.store && pm.store.state() : store.state();
  const you = pm ? (st && st.you) || null : { role: 'gm', crawlerId: null };
  return st
    ? { fight: st.fight || null, crawlers: st.crawlers, logs: st.logs, you }
    : { fight: null, crawlers: [], logs: {}, you };
}
// The GM library: the API store on the table (<meta name="dcc-library" content="api">), else this device's store
function combatLibrary() {
  if (combat.library !== undefined) return combat.library;
  const S = window.DCCLibraryStores;
  const meta = document.querySelector('meta[name="dcc-library"]');
  let storage = null;
  try {
    storage = window.localStorage;
  } catch (e) {}
  combat.library = !S
    ? null
    : meta && meta.getAttribute('content') === 'api'
      ? S.apiStore(window.fetch.bind(window), '/api/library')
      : S.localStore(storage);
  return combat.library;
}
function combatSend(op) {
  if (pm) {
    if (!partyLive()) return Promise.reject(new Error('offline'));
    return pm.store.send(op).then((out) => {
      sync();
      render();
      return out.result;
    });
  }
  try {
    const out = localApply(op);
    render();
    return Promise.resolve(out.result);
  } catch (e) {
    render();
    return Promise.reject(e);
  }
}
function combatCtx(role) {
  return {
    role,
    getState: combatState,
    subscribe: (fn) => {
      combat.subs.push(fn);
      return () => {
        combat.subs = combat.subs.filter((x) => x !== fn);
      };
    },
    send: combatSend,
    dom: DCCDom,
    library: role === 'gm' ? combatLibrary() : null,
    openEvade: openEvadeFor,
    preselect: role === 'gm' ? combat.preselect : null,
  };
}
// "Evade" on a declared attack (M3-AC4): the crawler's Evade roll with the attack's hit as the target; the rolled
// damage then fills the damage sheet that "Enter the damage…" opens
function openEvadeFor(cid, info) {
  if (!recs.some((r) => r.id === cid)) return;
  ui.cur = cid;
  ui.tab = 'roll';
  ui.mobHit = { cid, amount: info.amount, type: info.type || '' };
  Object.assign(rs, { kind: 'evade', name: 'Evade', untr: '', target: String(info.hit), err: '', note: '' });
  res = null;
  sheet = null;
  saveUi();
  render();
  const v = $('main');
  if (v && v.scrollIntoView) v.scrollIntoView({ block: 'start' });
}
function combatButtonHtml() {
  if ((pm && pm.final) || !combatGm()) return '';
  // Spec ZB4-AC1: on the table the DM runs the fight on the board
  // Spec ZB4-AC1, ZE1: on the table the DM bar's "DM board" link takes its place
  if (boardRuns()) return '';
  const st = combatState();
  return `<button class="btn gold cbo" data-act="combat-open" aria-expanded="${combat.open}" aria-controls="combat" ${tid('combat-open')}>Combat${st.fight ? ` · Round ${esc(st.fight.round)}` : ''}</button>`;
}
function combatAct(a) {
  if (a !== 'combat-open' && a !== 'combat-close') return false;
  combat.open = a === 'combat-open';
  render();
  if (combat.open) {
    const el = $('combat');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' });
  }
  return true;
}
// Mounts or unmounts the panel and the strip to match the page: the board for the GM (and this-device mode) while
// open; the strip for a player in party mode (it shows itself whenever a fight runs)
function combatSync() {
  combatPending();
  const gone = pm && (pm.final || !pm.store);
  const wantBoard = combat.open && !gone && combatGm() && !boardRuns();
  const wantStrip = !!pm && !gone && !combatGm();
  if (!wantBoard && combat.board) {
    combat.board();
    combat.board = null;
    html($('combat'), '');
  }
  if (!wantBoard) combat.open = false;
  if (wantBoard && !combat.board) {
    html(
      $('combat'),
      `<section class="cpanel" aria-labelledby="cph" ${tid('combat-board')}><div class="cph"><h2 id="cph">Combat</h2><button class="btn" data-act="combat-close" ${tid('combat-close')}>Close</button></div><div id="cbm"></div></section>`,
    );
    combat.board = DCCCombatBoard.mount($('cbm'), combatCtx('gm'));
    combat.preselect = null;
  }
  if (!wantStrip && combat.strip) {
    combat.strip();
    combat.strip = null;
  }
  if (wantStrip && !combat.strip) combat.strip = DCCMobStrip.mount($('mobstrip'), combatCtx('player'));
  // GM 12 Dec 2026: the Fight tab has its own Enemies list, so a claimed player doesn't see the strip there too
  const ms = $('mobstrip');
  if (ms) ms.hidden = claimedPlayer() && ui.tab === 'status';
}

// ---------------------------------------------------------------- panels (spec P3-AC3, P5-AC3)
// Until the DM board lands the tracker mounts the Popularity panel itself, in the Party view from Floor 2, with a ctx
// over its own store: this-device mode is the GM (stage 1); in a party the viewer's role. The panel keeps its own node,
// which each render puts back into the Party view, so its open form and ticks survive a redraw.
// ---------------------------------------------------------------- panels (spec P3-AC3, P5-AC3, K2-AC3)
// Until the DM board lands the tracker hosts the panels itself, each `{ mount(container, ctx) → unmount }`, with a ctx
// over its own store: this-device mode is the GM (stage 1); in a party the viewer's role. The Popularity panel sits in
// the Party view from Floor 2, the GM loot panel (DCCKitPanel, src/kit/panel.js) in the GM's Party view. Each panel
// keeps its own node, which each render puts back into its host, so its open form, ticks and picks survive a redraw.
const panelSubs = new Set();
// `quiet`: the panel shows refusals in its own words (the loot panel), so no toast; a refusal then rejects with an
// Error whose message is the refusal code
function panelCtx(role, quiet) {
  return {
    role,
    getState: panelState,
    subscribe(cb) {
      panelSubs.add(cb);
      return () => panelSubs.delete(cb);
    },
    // Crawler ops carry cid and base as the page's own do (the stores fill base when it is missing)
    send(op) {
      return new Promise((resolve, reject) => {
        doOp(
          op,
          (out) => resolve((out && out.result) || {}),
          (e) => reject(e instanceof Error ? e : new Error(e || (pm ? 'offline' : quiet ? 'conflict' : 'refused'))),
          quiet,
        );
        if (!pm) render();
      });
    },
    dom: DCCDom,
  };
}
let panelLib = null; // a stores.js-shaped library store for the loot panel (test hook setLibrary), else its default
const HOSTED = [
  { key: 'pop', host: 'pop-host', mount: (el, role) => DCCPanels.popularity.mount(el, panelCtx(role)) },
  {
    key: 'kit',
    host: 'kit-slot',
    mount: (el, role) =>
      typeof DCCKitPanel === 'undefined'
        ? null
        : DCCKitPanel.mount(el, Object.assign(panelCtx(role, true), { library: panelLib || undefined })),
  },
];
const hosted = {}; // key → { el, role, unmount }
// Spec ZB1-AC6: /tracker/ on the table shows the loot card only to someone on the DM list (GET /api/me's gm); null
// until known. Spec ZB4-AC1: the table's party page has no loot card (the DM board gives loot).
let deviceDm = null;
if (!pm && tableMeta())
  PartyApi.call('GET', '/api/me').then((r) => {
    deviceDm = r.status === 200 && !!r.json && r.json.gm === true;
    render();
  });
const lootHere = () => (pm ? !boardRuns() : !tableMeta() || deviceDm === true);
function hostPanels() {
  const role = pm ? (isGm() ? 'gm' : 'player') : 'gm';
  HOSTED.forEach((p) => {
    const host = $(p.host);
    if (!host || (p.key === 'kit' && !lootHere())) return;
    let h = hosted[p.key];
    if (h && h.role !== role) {
      h.unmount();
      h = hosted[p.key] = null;
    }
    if (!h) {
      const el = document.createElement('div');
      const unmount = p.mount(el, role);
      if (typeof unmount !== 'function') return;
      h = hosted[p.key] = { el, role, unmount };
    }
    host.appendChild(h.el);
  });
  panelSubs.forEach((fn) => {
    try {
      fn();
    } catch (e) {}
  });
}
// The loot panel's unmount, which also carries refresh() and setLibrary(store); null until first hosted
const kitPanel = () => (hosted.kit ? hosted.kit.unmount : null);

// ---------------------------------------------------------------- test hook (docs/TRACKER-UI.md)
window.__dccTracker = {
  records: () => clone(recs),
  current: () => (cur() ? clone(cur()) : null),
  setRng: (fn) => {
    rng = typeof fn === 'function' ? fn : Math.random;
  },
  log: (id) => clone(logs[id || ui.cur] || []),
  undoDepth: () => (undos[ui.cur] || []).length,
  // A panel ctx over this page's store (role 'gm' in this-device mode), e.g. to mount DCCPanels.feed in a test
  panelCtx: () => panelCtx(pm ? (isGm() ? 'gm' : 'player') : 'gm'),
  // docs/KIT-UI.md: the crawler's kit (deep copy), and a stores.js-shaped library store for the loot panel
  kit: (id) => {
    const r = recs.find((x) => x.id === (id || ui.cur));
    return r ? clone(r.kit || DCCKit.empty()) : null;
  },
  // docs/KIT-UI.md "Equipment slots": the doll's layout shown for the current crawler
  kitLayout: () => (cur() ? kitLayout(cur()) : null),
  // docs/KIT-UI.md (K3b): the item ids of the kit-item rows, in the order shown
  kitOrder: () => (cur() ? kitSorted(cur()).map((x) => x.e.id) : []),
  // X4-AC5: the loot box opener's dice (the GM loot panel), null restores Math.random
  setBoxRng: (fn) => {
    if (typeof DCCKitPanel !== 'undefined') DCCKitPanel.setBoxRng(fn);
  },
  setLibrary: (lib) => {
    panelLib = lib || null;
    return kitPanel() ? kitPanel().setLibrary(panelLib) : undefined;
  },
};

// Party mode's hook (docs/TRACKER-UI.md), set when the page opens in party mode or switches to it
function partyHook() {
  window.__dccParty = {
    status: () => pm.final || (pm.store ? pm.store.status() : 'connecting'),
    version: () => (pm.store ? pm.store.version() : null),
    dropSocket: () => {
      if (pm.store) pm.store.dropSocket();
    },
    dropAfterNextSend: () => {
      if (pm.store) pm.store.dropAfterNextSend();
    },
    pending: () => (pm.store ? pm.store.pending() : 0),
  };
}
// Back (or forward) across the in-place switch to a party: load the page the address now names
window.addEventListener('popstate', () => {
  if (!!pm !== /^\/p\/[0-9a-f]{64}$/.test(location.pathname)) location.reload();
});
// A link opened over this party page (only the fragment changes, so the browser doesn't load the page): load it, so
// partyBoot reads the fragment as on any other opening
window.addEventListener('hashchange', () => {
  if (pm && /^#(gm|join)=/.test(location.hash)) location.reload();
});
rememberTracker();
if (pm) {
  partyHook();
  render();
  partyBoot();
} else {
  load();
  render();
}
