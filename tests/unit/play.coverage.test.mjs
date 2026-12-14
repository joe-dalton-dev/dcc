// Coverage tests for the play rules module DCCPlay (src/rules/play.js), Phase 0 CI (95% lines and branches).
// Sources: docs/SPEC.md (workstream B, data model, N4, mockup-review decisions), docs/RULES.md,
// docs/ARCHITECTURE-TRACKER.md (play module contract) and docs/TRACKER-UI.md (record, import rules, limits).
// Every expected value comes from those docs; every test name starts with its requirement id
// ("N4" hostile input, "DM" data model: DCT1 export code, upgrades, field validation and caps).
// Dice go through an injected rng only; where a test checks the default rng (Math.random) it stubs it.
// There are no potions (spec C1, GM 10 Dec 2026): health and mana come back through heal and restoreMana (see content.c1.test.mjs).
// Run: node --test tests/unit/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const PLAY_PATH = process.env.DCC_PLAY_PATH
  ? path.resolve(process.cwd(), process.env.DCC_PLAY_PATH)
  : '../../src/rules/play.js';
const P = require(PLAY_PATH);
const Rules = require('../../src/rules/rules.js');

// ---------------------------------------------------------------- helpers
const clone = (o) => JSON.parse(JSON.stringify(o));
const GOLDEN = JSON.parse(readFileSync(path.join(here, '../golden/builder_golden.json'), 'utf8')).crawlers;
const draftOf = (id) => clone(GOLDEN.find((c) => c.id === id).draft);
const codeOf = (id) => Rules.encode(draftOf(id));
const NOW = '2026-12-09T20:00:00.000Z';
const rec = (id) => P.fromCode(codeOf(id), { now: NOW, id: 'test-' + id });
const constRng = (v) => () => v;
/** Run f with Math.random replaced by a constant, so the default rng is deterministic */
function withRandom(v, f) {
  const orig = Math.random;
  Math.random = () => v;
  try {
    return f();
  } finally {
    Math.random = orig;
  }
}
// A DCT1 code from a raw object, and the raw object behind an export code
const dct = (obj) => 'DCT1.' + Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
const dctRaw = (json) => 'DCT1.' + Buffer.from(json, 'utf8').toString('base64');
const rawOf = (r) => JSON.parse(Buffer.from(P.exportCode(r).slice(5), 'base64').toString('utf8'));
/** A full stored record (as the page saves it) for golden id, with a change applied */
const stored = (id, change) => {
  const o = clone(rec(id));
  if (change) change(o);
  return o;
};
const imp = (o) => P.importExport(dct(o));
const bad = (o, why) => assert.throws(() => imp(o), /bad/, why);
const note = (o) => ({ t: o, pen: 0, on: false });

// Golden values (tests/golden/builder_golden.json, hand-computed from docs/RULES.md):
// 1 Rex: CON 6 (+3, slot 3), INT 3, STR 5 (+2), Warhammer. 2 Marcus: INT 6, CON 4 (+2), Fire Fingers.
// 3 Sam: STR 6, INT 5, CON 2 (+1), own skills Tuba and Freerunning, custom weapon Tuba Swing, Handgun.
// 4 Whiskers: animal, Bite. 5 Dana: Pugilism.

// ---------------------------------------------------------------- module packaging
test('B1-AC1 (contract) in the browser DCCPlay builds on the global DCCRules', () => {
  // ARCHITECTURE-TRACKER: "It uses the global DCCRules in the browser"
  const file = require.resolve(PLAY_PATH);
  const saved = require.cache[file];
  let calls = 0;
  globalThis.DCCRules = Object.assign({}, Rules, {
    decode: (c) => {
      calls++;
      return Rules.decode(c);
    },
  });
  try {
    delete require.cache[file];
    const P2 = require(file);
    const r = P2.fromCode(codeOf(1), { now: NOW, id: 'g1' });
    assert.equal(calls, 1, 'fromCode went through the global DCCRules');
    assert.equal(r.identity.name, 'Rex');
  } finally {
    delete globalThis.DCCRules;
    require.cache[file] = saved;
  }
});

// ---------------------------------------------------------------- dice [01 §2]
test('B8-AC1 parseDie: a bare "d6" is one d6; upper case reads the same; empty or nonsense gives no dice', () => {
  assert.deepEqual([P.parseDie('d6').n, P.parseDie('d6').sides], [1, 6]);
  assert.deepEqual([P.parseDie(' 1D10 ').n, P.parseDie(' 1D10 ').sides], [1, 10]);
  for (const v of [null, undefined, '', 'abc', '1d', 'd']) {
    const d = P.parseDie(v);
    assert.equal(d.n, 0, String(v));
    assert.equal(d.sides, 0, String(v));
    assert.equal(d.flat || 0, 0, String(v));
  }
});

test('B8-AC1 (contract) rollDie without an rng uses Math.random, still 1..sides', () => {
  assert.equal(
    withRandom(0, () => P.rollDie(6)),
    1,
  );
  assert.equal(
    withRandom(0.99999, () => P.rollDie(6)),
    6,
  );
  assert.equal(
    withRandom(0.5, () => P.rollDie(20, 'not a function')),
    11,
  );
});

test('B8-AC2 validateTyped refuses a missing or empty list and numbers typed as text', () => {
  assert.equal(P.validateTyped(undefined, 20), false);
  assert.equal(P.validateTyped([], 20), false);
  assert.equal(P.validateTyped(7, 20), false);
  assert.equal(P.validateTyped(['7'], 20), false);
});

test('B5-AC1 d20 with no options rolls one plain d20 (default rng)', () => {
  const r = withRandom(0.5, () => P.d20());
  assert.equal(r.mode, 'normal');
  assert.deepEqual(r.dice, [11]);
  assert.equal(r.kept, 11);
  assert.equal(r.typed, false);
});

test('B8-AC1 B8-AC2 d20 takes one typed value on its own or as text, and is marked typed; blank text is refused', () => {
  const a = P.d20({ typed: 17 });
  assert.equal(a.kept, 17);
  assert.equal(a.typed, true);
  const b = P.d20({ adv: true, typed: ['15', '4'] });
  assert.equal(b.kept, 15);
  assert.equal(b.typed, true);
  assert.throws(() => P.d20({ typed: ' ' }));
  assert.throws(() => P.d20({ typed: '21' }));
  assert.equal(P.d20({ typed: null, rng: constRng(0) }).typed, false, 'null means roll');
});

// ---------------------------------------------------------------- checks and degrees [01 §3-5]
test('B6-AC1 difficulty reads a Floor typed as text; opposed with no mod is 10 + F', () => {
  assert.equal(P.difficulty('stat', '3'), 13);
  assert.equal(P.difficulty('unopposed', '2'), 14);
  assert.equal(P.difficulty('opposed', 2), 12);
  assert.equal(P.difficulty('opposed', 2, '3'), 15);
});

test('B6-AC1 difficulty refuses an unknown kind', () => {
  assert.throws(() => P.difficulty('sideways', 1));
});

test('B6-AC2 degreeLabel names each degree from the rules summary; isHit is true only for the success degrees', () => {
  const want = { crit: 'Critical Hit', amazing: 'Amazing Success', critfail: 'Critical Fail', major: 'Major Fail' };
  for (const [id, label] of Object.entries(want)) assert.equal(P.degreeLabel(id), label, id);
  assert.equal(P.degreeLabel('nonsense'), '');
  for (const id of ['crit', 'amazing', 'success']) assert.equal(P.isHit(id), true, id);
  for (const id of ['near', 'fail', 'major', 'critfail', undefined]) assert.equal(P.isHit(id), false, String(id));
});

test('B7-AC4 check with no options is a plain d20 + 0', () => {
  const c = withRandom(0.5, () => P.check());
  assert.equal(c.total, 11);
  assert.equal(c.natural, 11);
  assert.equal(c.untrained, false);
  assert.equal(c.rank, 0);
});

test('B5-AC1 B14-AC1 check reads rank, stat mod and modifier typed as text', () => {
  const c = P.check({ rank: '2', statMod: '3', mod: '-1', typed: [10] });
  assert.equal(c.total, 14);
});

// ---------------------------------------------------------------- damage [02 §6; 03 §3; 12]
test('B16-AC2 damage with no die set rolls nothing and adds only the stat mod', () => {
  assert.equal(P.damage().total, 0);
  const d = P.damage({ baseDie: '', rankDie: '', statMod: 2 });
  assert.deepEqual(d.parts, []);
  assert.equal(d.total, 2);
});

test('B5-AC3 a natural 20 doubles a flat base die too, and a flat rank die is added once', () => {
  const d = P.damage({ baseDie: '2', rankDie: '1', statMod: 1, crit: true });
  assert.equal(d.total, 2 * 2 + 1 + 1);
});

test('B8-AC1 typed damage dice may be entered as text', () => {
  const d = P.damage({ baseDie: '1d10', rankDie: '1d2', statMod: 3, typed: { base: ['7'], rank: ['2'] } });
  assert.equal(d.total, 7 + 2 + 3);
  assert.throws(() => P.damage({ baseDie: '1d10', rankDie: '1d2', typed: { base: ['11'] } }));
});

test('B5-AC2 damage without an rng rolls with Math.random (rank die through the default too)', () => {
  const d = withRandom(0.5, () => P.damage({ baseDie: '1d10', rankDie: '1d2', statMod: 3 }));
  assert.equal(d.total, 6 + 2 + 3);
});

// ---------------------------------------------------------------- taking damage [04 §1]
test('B3-AC1 applyDamage with no options takes nothing; no mode means normal damage', () => {
  const z = P.applyDamage();
  assert.equal(z.slots, 0);
  assert.equal(z.afterDR, 0);
  const n = P.applyDamage({ amount: 14, slotValue: 3, dr: 0, mode: 'sideways' });
  assert.equal(n.slots, 4, 'an unknown mode is not a resistance');
  assert.equal(P.applyDamage({ amount: 14, slotValue: 3 }).slots, 4);
});

test('B3-AC3 the working line says "1 slot" for exactly one slot', () => {
  const w = P.applyDamage({ amount: 3, slotValue: 3, dr: 0 }).working;
  assert.match(w, /3/);
  assert.match(w, /→ 1 slot$/);
});

test('B13-AC2 evadeDamage with no options changes nothing', () => {
  const e = P.evadeDamage();
  assert.equal(e.amount, 0);
  assert.equal(e.avoided, false);
  assert.equal(e.injury, null);
  assert.equal(e.advantageNext, false);
});

test('B13-AC3 B13-AC4 (lead decision) an Amazing Evade against an area attack halves the damage and still gives Advantage next', () => {
  const e = P.evadeDamage({ degree: 'amazing', amount: 15, area: true, floor: 1 });
  assert.equal(e.amount, 7);
  assert.equal(e.avoided, false);
  assert.equal(e.advantageNext, true);
});

// ---------------------------------------------------------------- records [data model]
test('DM fromCode makes a random id at import through the injected rng; the id survives export and import', () => {
  const a = P.fromCode(codeOf(1), { now: NOW, rng: constRng(0.1) });
  const b = P.fromCode(codeOf(1), { now: NOW, rng: constRng(0.1) });
  const c = P.fromCode(codeOf(1), { now: NOW, rng: constRng(0.7) });
  assert.match(a.id, /^c[a-z0-9]+$/, 'TRACKER-UI record: id "c…"');
  assert.equal(a.id, b.id, 'same rng, same id');
  assert.notEqual(a.id, c.id, 'other rng, other id');
  assert.equal(P.importExport(P.exportCode(a)).id, a.id);
  const d = withRandom(0.3, () => P.fromCode(codeOf(2)));
  assert.match(d.id, /^c[a-z0-9]+$/);
  assert.match(P.newId(constRng(0)), /^c[a-z0-9]+$/);
});

test('DM fromCode stamps "updated" from a Date, a time number or the clock', () => {
  const at = Date.parse(NOW);
  assert.equal(P.fromCode(codeOf(1), { id: 'x', now: new Date(at) }).updated.at, NOW);
  assert.equal(P.fromCode(codeOf(1), { id: 'x', now: at }).updated.at, NOW);
  const t = P.fromCode(codeOf(1), { id: 'x' }).updated;
  assert.ok(!Number.isNaN(Date.parse(t.at)), t.at);
  assert.equal(t.by, 'this device');
});

test('B1-AC2 N4 fromCode rejects a code that is not text or is over 20,000 characters', () => {
  for (const v of [undefined, null, 42, {}, ['DCC5.']]) assert.throws(() => P.fromCode(v), /bad/, String(v));
  assert.throws(() => P.fromCode('DCC5.' + 'A'.repeat(20001)), /bad/);
});

test('B1-AC2 N4 fromCode rejects bad base64, bad JSON and missing fields as "bad"; an old prefix as "old"', () => {
  assert.throws(() => P.fromCode('DCC5.!!!!'), /bad/);
  assert.throws(() => P.fromCode('DCC5.' + Buffer.from('{not json').toString('base64')), /bad/);
  assert.throws(() => P.fromCode('DCC5.' + Buffer.from('[1,2]').toString('base64')), /bad/);
  const d = Rules.pick(draftOf(1));
  delete d.lp;
  assert.throws(() => P.fromCode('DCC5.' + Buffer.from(JSON.stringify(d)).toString('base64')), /bad/);
  assert.throws(() => P.fromCode('DCC4.' + codeOf(1).slice(5)), /old/);
});

test('B16-AC2 DM a custom weapon ("GM sets the damage") gets an empty attacks entry to fill in once', () => {
  const r = rec(3);
  assert.deepEqual(r.attacks, { 'Tuba Swing': { die: '', stat: '' } });
  assert.deepEqual(rec(1).attacks, {}, 'book weapons need nothing stored');
});

// attackInfo is the module's helper behind the attack chips (no contract row names it; see the report)
test('B5-AC2 B19-AC2 attackInfo: book weapons and spells carry their base die, damage stat and AI Favor tag', () => {
  const sk = (r, n) => r.skills.find((s) => s.n === n);
  const ff = P.attackInfo(rec(2), sk(rec(2), 'Fire Fingers'));
  assert.equal(ff.kind, 'spell');
  assert.equal(ff.baseDie, '1d4');
  assert.equal(ff.dmgStat, 'INT');
  assert.equal(ff.mana, 3);
  assert.equal(ff.aiText, 'AI Favor 1');
  const wh = P.attackInfo(rec(1), sk(rec(1), 'Warhammer'));
  assert.equal(wh.kind, 'weapon');
  assert.equal(wh.baseDie, '1d10');
  assert.equal(wh.dmgStat, 'STR');
  assert.equal(wh.aiText, '');
  const hg = P.attackInfo(rec(3), sk(rec(3), 'Handgun'));
  assert.equal(hg.baseDie, '1d8');
  assert.equal(hg.dmgStat, '', 'B5-AC2 Handgun has no damage stat');
  const pg = P.attackInfo(rec(5), sk(rec(5), 'Pugilism'));
  assert.equal(pg.ai, 2);
  assert.equal(pg.aiText, 'AI Favor 2 if no Damage Effect');
  const uc = P.attackInfo(rec(1), sk(rec(1), 'Unarmed Combat'));
  assert.equal(uc.aiText, 'AI Favor 1');
});

test('B16-AC2 attackInfo: a custom weapon is unset until its die and stat are chosen, then rolls like any attack', () => {
  const r = rec(3);
  const tuba = r.skills.find((s) => s.n === 'Tuba Swing');
  const u = P.attackInfo(r, tuba);
  assert.equal(u.kind, 'custom');
  assert.equal(u.unset, true);
  assert.equal(u.range, 'Melee');
  const set = clone(r);
  set.attacks['Tuba Swing'] = { die: '1d6', stat: 'STR', range: 'Ranged' };
  const s = P.attackInfo(set, tuba);
  assert.equal(s.unset, false);
  assert.equal(s.baseDie, '1d6');
  assert.equal(s.dmgStat, 'STR');
  assert.equal(s.range, 'Ranged');
  const none = clone(r);
  none.attacks = {};
  assert.equal(P.attackInfo(none, tuba).unset, true, 'no entry at all is unset too');
});

test('B7-AC1 attackInfo: skills that are not attacks (Utility, Passive, Heal) have no attack data', () => {
  const r = rec(1);
  for (const n of ['Perception', 'Heal'])
    assert.equal(
      P.attackInfo(
        r,
        r.skills.find((s) => s.n === n),
      ),
      null,
      n,
    );
  assert.equal(P.attackInfo(r, { n: 'Mystery Bolt', kind: 'Spell' }), null, 'a spell not in the book');
});

test('B14-AC2 derive: the standing modifier adds the hand-set value and every injury that is on', () => {
  const r = clone(rec(1));
  r.state.standing = { v: -1, note: 'bad knee' };
  r.state.reminders = [{ t: 'Minor Injury', pen: -2, on: true }, { t: 'Fatigued', pen: -1, on: false }, note('Held')];
  const d = P.derive(r);
  assert.equal(d.standing, -3);
  assert.deepEqual(
    d.standingParts.map((x) => x.v),
    [-1, -2],
  );
  assert.equal(d.standingParts[0].t, 'bad knee');
  r.state.standing = { v: 2, note: '' };
  assert.deepEqual(
    P.derive(r).standingParts.map((x) => x.v),
    [2, -2],
  );
  r.state.reminders = undefined;
  assert.equal(P.derive(r).standing, 2, 'no reminders list: only the hand-set value');
});

test('B4-AC1 healing 0 slots changes nothing and does not end Dying', () => {
  const dy = P.takeSlots(rec(1), 10);
  const h = P.heal(dy, 0);
  assert.equal(h.state.slotsLost, 10);
  assert.equal(h.state.dying, 3);
  assert.notEqual(h, dy, 'still a new record');
});

test('B3-AC4 taking 0 slots changes nothing', () => {
  const r = P.takeSlots(rec(1), 0);
  assert.equal(r.state.slotsLost, 0);
  assert.equal(r.state.dying, null);
});

test('B15-AC1 setSlots: health edited by hand; 0 starts Dying (countdown = CON mod), more than 0 ends it; never over 10', () => {
  const r = rec(1); // CON 6 -> mod 3
  assert.equal(P.setSlots(r, 4).state.slotsLost, 6);
  const z = P.setSlots(r, 0);
  assert.equal(z.state.slotsLost, 10);
  assert.equal(z.state.dying, 3);
  const ticked = P.tickDying(z);
  assert.equal(P.setSlots(ticked, 0).state.dying, 2, 'already Dying: the countdown is kept');
  const dead = P.tickDying(P.tickDying(ticked));
  assert.equal(dead.state.dead, true);
  const back = P.setSlots(dead, 2);
  assert.equal(back.state.dying, null);
  assert.equal(back.state.dead, false);
  assert.equal(back.state.slotsLost, 8);
  assert.equal(P.setSlots(r, 15).state.slotsLost, 0, 'never over 10 slots');
});

test('B3-AC4 the Dying tick does nothing to a crawler who is not Dying', () => {
  const t = P.tickDying(rec(1));
  assert.equal(t.state.dying, null);
  assert.equal(t.state.dead, false);
});

test('B4-AC2 rest refuses an unknown kind of rest', () => {
  assert.throws(() => P.rest(rec(1), 'nap'));
});

test('B20-AC2 B4-AC3 restoreMana: an amount or full, never over max (INT) or below 0', () => {
  const empty = P.spendMana(rec(2), 6); // INT 6
  assert.equal(empty.state.mana, 0);
  assert.equal(P.restoreMana(empty, 2).state.mana, 2);
  assert.equal(P.restoreMana(empty, '4').state.mana, 4);
  assert.equal(P.restoreMana(empty, 99).state.mana, 6);
  assert.equal(P.restoreMana(empty, 'full').state.mana, 6);
  assert.equal(P.restoreMana(empty, -5).state.mana, 0);
});

test('B7-AC2 B15-AC2 addUntried: a case-insensitive set; blanks ignored; at most 60, oldest dropped', () => {
  let r = P.addUntried(rec(1), 'Lockpicking');
  assert.deepEqual(r.state.untried, ['Lockpicking']);
  assert.deepEqual(P.addUntried(r, 'lockpicking').state.untried, ['Lockpicking']);
  assert.deepEqual(P.addUntried(r, '   ').state.untried, ['Lockpicking']);
  assert.deepEqual(P.addUntried(r, undefined).state.untried, ['Lockpicking']);
  for (let i = 0; i < 64; i++) r = P.addUntried(r, 'Skill ' + i);
  assert.equal(r.state.untried.length, 60);
  assert.equal(r.state.untried[59], 'Skill 63');
  assert.ok(!r.state.untried.includes('Lockpicking'), 'oldest dropped');
});

test('B13-AC2 B14-AC2 addReminder: injuries carry their penalty and may stack; a note is kept once; blanks ignored', () => {
  let r = P.addReminder(rec(1), 'Minor Injury', true);
  r = P.addReminder(r, 'Minor Injury', true);
  assert.equal(r.state.reminders.length, 2, 'injuries stack');
  assert.equal(P.derive(r).standing, -4, 'two Minor Injuries, -2 each');
  r = P.addReminder(r, 'Held');
  r = P.addReminder(r, 'Held', true);
  const held = r.state.reminders.filter((x) => x.t === 'Held');
  assert.equal(held.length, 1, 'a note is kept once');
  assert.equal(held[0].on, false, 'a note has no penalty to switch on');
  assert.equal(P.addReminder(r, '  ').state.reminders.length, 3);
  assert.equal(P.addReminder(r, null).state.reminders.length, 3);
  const off = P.addReminder(rec(1), 'Major Injury', false);
  assert.equal(P.derive(off).standing, 0, 'added with the penalty off');
});

test('DM addReminder: at most 40 reminders; the oldest notes without a penalty go first', () => {
  let r = P.addReminder(rec(1), 'Fatigued', true);
  for (let i = 0; i < 45; i++) r = P.addReminder(r, 'Note ' + i);
  const ts = r.state.reminders.map((x) => x.t);
  assert.equal(ts.length, 40);
  assert.ok(ts.includes('Fatigued'), 'the injury stays');
  assert.equal(ts[ts.length - 1], 'Note 44');
  assert.ok(!ts.includes('Note 0') && !ts.includes('Note 5') && ts.includes('Note 6'), ts.slice(0, 3).join());
});

test('B1-AC4 sameCrawler is false when either side or its identity is missing', () => {
  const r = rec(1);
  assert.equal(P.sameCrawler(null, r), false);
  assert.equal(P.sameCrawler(r, undefined), false);
  assert.equal(P.sameCrawler(r, { id: 'x' }), false);
  const a = clone(r);
  a.identity.name = '  REX ';
  a.identity.no = undefined;
  const b = clone(r);
  b.identity.no = null;
  assert.equal(P.sameCrawler(a, b), true, 'trimmed, any case; a missing number matches a missing number');
});

test('N4 own() looks up own properties only, never inherited names', () => {
  assert.equal(P.own({ a: 1 }, 'a'), 1);
  assert.equal(P.own({}, 'constructor'), undefined);
  assert.equal(P.own({}, '__proto__'), undefined);
  assert.equal(P.own(null, 'a'), undefined);
  assert.equal(P.own({ 5: 'x' }, 5), undefined, 'names only');
});

// ---------------------------------------------------------------- DCT1 export / import [B11-AC3, data model]
test('B11-AC3 DM export and import keep every skill field: rank, stat, kind, check text, tick, source, own-skill flag', () => {
  for (const id of [1, 2, 3, 4, 5]) {
    const r = clone(rec(id));
    r.skills[0].tick = true;
    r.skills[1].ck = "GM: opposed by the mob's DEX";
    const back = P.importExport(P.exportCode(r));
    assert.deepEqual(back.skills, r.skills, 'golden ' + id);
  }
  const sam = P.importExport(P.exportCode(rec(3)));
  const tuba = sam.skills.find((s) => s.n === 'Tuba');
  assert.equal(tuba.bk, 0);
  assert.equal(tuba.st, 'CON');
});

test('B11-AC3 DM export and import keep reminders (with penalties), tried-untrained, custom weapons and every state field', () => {
  let r = rec(3);
  r = P.addReminder(r, 'Major Injury', true);
  r = P.addReminder(r, 'Held');
  r = P.addUntried(r, 'Lockpicking');
  r = clone(r);
  r.attacks['Tuba Swing'] = { die: '1d8', stat: 'DEX', range: 'Ranged' };
  Object.assign(r.state, {
    slotsLost: 4,
    aiFavor: 3,
    popularity: 12,
    level: 2,
    floor: 2,
    dr: 1,
    evadeBuff: 1,
    standing: { v: -1, note: 'cold' },
    actions: 1,
    extraBought: true,
    evaded: true,
    inCombat: true,
  });
  const back = P.importExport(P.exportCode(r));
  for (const k of ['identity', 'stats', 'skills', 'attacks', 'state', 'origin', 'owner'])
    assert.deepEqual(back[k], r[k], k);
  assert.equal(P.derive(back).standing, -1 - 5);
});

test('DM export and import work where btoa/atob are missing (Node Buffer path)', () => {
  const { btoa: b, atob: a } = globalThis;
  const r = P.addReminder(rec(1), 'Ünïcödé note ✓');
  let code;
  try {
    globalThis.btoa = undefined;
    globalThis.atob = undefined;
    code = P.exportCode(r);
    assert.deepEqual(P.importExport(code).state.reminders, r.state.reminders);
  } finally {
    globalThis.btoa = b;
    globalThis.atob = a;
  }
  assert.deepEqual(P.importExport(code).identity, r.identity, 'the same code reads with btoa/atob present');
});

test('N4 importExport refuses a code that is not text or is over 60,000 characters, and names old prefixes', () => {
  for (const v of [undefined, null, 7, {}, ['DCT1.']]) assert.throws(() => P.importExport(v), /bad/, String(v));
  assert.throws(() => P.importExport('DCT1.' + 'A'.repeat(60000)), /bad/);
  assert.throws(() => P.importExport('DCT2.' + P.exportCode(rec(1)).slice(5)), /old/);
  assert.throws(() => P.importExport('DCC3.abc'), /old/);
  assert.throws(() => P.importExport('hello'), /bad/);
  assert.equal(P.importExport('  ' + P.exportCode(rec(1)) + '\n').id, 'test-1', 'surrounding blanks are fine');
});

test('N4 DM importExport: a payload that is not a record is "bad"; a missing or unknown schema is "schema"', () => {
  for (const j of ['5', '"text"', 'null', '[]', 'true']) assert.throws(() => P.importExport(dctRaw(j)), /bad/, j);
  const o = rawOf(rec(1));
  for (const s of [undefined, 0, 2, '1', 1.5]) {
    const x = clone(o);
    if (s === undefined) delete x.schema;
    else x.schema = s;
    assert.throws(() => imp(x), /schema/, String(s));
  }
  assert.throws(() => P.upgrade('not a record'), /bad/);
  assert.throws(() => P.upgrade(null), /bad/);
});

test('N4 DM importExport: id must be 1-40 letters, digits, "-" or "_"', () => {
  const o = rawOf(rec(1));
  for (const id of ['', 'a b', 'x'.repeat(41), 42, null, '<script>']) bad({ ...clone(o), id }, String(id));
  assert.equal(imp({ ...clone(o), id: 'A_z-9' }).id, 'A_z-9');
});

test('N4 DM importExport: every stat needs whole-number unenhanced and enhanced scores in range', () => {
  const o = rawOf(rec(1));
  bad({ ...clone(o), stats: 'high' }, 'stats not a group');
  for (const t of ['STR', 'CHA']) {
    const a = clone(o);
    delete a.stats[t];
    bad(a, 'missing ' + t);
    const b = clone(o);
    b.stats[t] = 6;
    bad(b, t + ' not a group');
    const c = clone(o);
    c.stats[t].base = 5.5;
    bad(c, t + ' base not whole');
    const d = clone(o);
    d.stats[t].enh = '6';
    bad(d, t + ' enh as text');
    const e = clone(o);
    e.stats[t].enh = 1000;
    bad(e, t + ' enh out of range');
    const f = clone(o);
    f.stats[t].base = -1;
    bad(f, t + ' base below 0');
  }
});

test('N4 DM importExport: skills must be a list of at most 100 named, unique, well-typed entries', () => {
  const o = rawOf(rec(1));
  const s = (f) => {
    const x = clone(o);
    f(x.skills, x);
    return x;
  };
  bad(
    s((k, x) => {
      delete x.skills;
    }),
    'skills missing',
  );
  bad(
    s((k, x) => {
      x.skills = { n: 'Axe' };
    }),
    'skills not a list',
  );
  bad(
    s((k) => {
      for (let i = 0; i < 101; i++) k.push({ n: 'Own ' + i, rk: 1, st: 'INT' });
    }),
    'over 100',
  );
  bad(
    s((k) => {
      k.push('Axe');
    }),
    'entry not a group',
  );
  bad(
    s((k) => {
      k.push({ rk: 1, st: 'STR' });
    }),
    'no name',
  );
  bad(
    s((k) => {
      k.push({ n: '   ', rk: 1 });
    }),
    'blank name',
  );
  bad(
    s((k) => {
      k.push({ n: k[0].n.toUpperCase(), rk: 1, st: 'STR' });
    }),
    'same name twice, any case',
  );
  bad(
    s((k) => {
      k[0].rk = 16;
    }),
    'rank over 15',
  );
  bad(
    s((k) => {
      k[0].rk = '3';
    }),
    'rank as text',
  );
  bad(
    s((k) => {
      k[0].st = 'LUCK';
    }),
    'unknown stat',
  );
  bad(
    s((k) => {
      k[0].kind = 'Magic';
    }),
    'unknown kind',
  );
  bad(
    s((k) => {
      k[0].tick = 'yes';
    }),
    'tick not true/false',
  );
  bad(
    s((k) => {
      k[0].ck = 12;
    }),
    'check text not text',
  );
  bad(
    s((k) => {
      k[0].src = { x: 1 };
    }),
    'source not text',
  );
  bad(
    s((k) => {
      k[0].bk = 'yes';
    }),
    'own-skill flag not 0/1',
  );
  bad(
    s((k) => {
      k[0].n = 99;
    }),
    'name not text',
  );
  const ok = imp(
    s((k) => {
      k[0].bk = true;
      k[1].bk = false;
      k.push({ n: 'Juggling', rk: 1, st: 'DEX' });
    }),
  );
  assert.equal(ok.skills[0].bk, 1);
  assert.equal(ok.skills[1].bk, 0);
  const j = ok.skills.find((x) => x.n === 'Juggling');
  assert.equal(j.kind, 'Utility');
  assert.equal(j.tick, false);
  assert.equal(j.src, '');
  assert.equal(
    imp(
      s((k) => {
        k[0].n = 'N'.repeat(100);
      }),
    ).skills[0].n.length,
    60,
    'skill name capped',
  );
});

test('N4 DM importExport: custom weapons are at most 20, with a die from d2-d12, a stat or none, Melee or Ranged', () => {
  const o = rawOf(rec(3));
  const a = (f) => {
    const x = clone(o);
    f(x.attacks, x);
    return x;
  };
  bad(
    a((w, x) => {
      x.attacks = [];
    }),
    'attacks not a group',
  );
  bad(
    a((w) => {
      for (let i = 0; i < 21; i++) w['Gun ' + i] = { die: '1d6', stat: 'DEX' };
    }),
    'over 20',
  );
  bad(
    a((w) => {
      w['Tuba Swing'] = '1d6';
    }),
    'entry not a group',
  );
  bad(
    a((w) => {
      w['Tuba Swing'] = { die: '1d20', stat: 'STR' };
    }),
    'd20 is not a damage die choice',
  );
  bad(
    a((w) => {
      w['Tuba Swing'] = { die: '1d6', stat: 'LUCK' };
    }),
    'unknown stat',
  );
  bad(
    a((w) => {
      w['Tuba Swing'] = { die: '1d6', stat: 'STR', range: 'Far' };
    }),
    'unknown range',
  );
  bad(
    a((w) => {
      w.constructor = { die: '1d6', stat: 'STR' };
    }),
    'reserved name',
  );
  for (const die of ['1d2', '1d4', '1d6', '1d8', '1d10', '1d12']) {
    assert.equal(
      imp(
        a((w) => {
          w['Tuba Swing'] = { die, stat: '' };
        }),
      ).attacks['Tuba Swing'].die,
      die,
    );
  }
  const m = imp(
    a((w) => {
      w['Tuba Swing'] = { die: '1d6', stat: 'STR', range: 'Melee' };
    }),
  );
  assert.deepEqual(
    m.attacks['Tuba Swing'],
    { die: '1d6', stat: 'STR' },
    'Melee is the default, stored only when Ranged',
  );
  bad(
    JSON.parse(JSON.stringify(o).replace('"attacks":{', '"attacks":{"__proto__":{"die":"1d6","stat":"STR"},')),
    '__proto__ key',
  );
});

test('N4 DM importExport: state numbers out of range or of the wrong type are refused (TRACKER-UI examples first)', () => {
  const o = rawOf(rec(1)); // INT 3 -> max mana 3
  const cases = {
    slotsLost: ['lots', 99, 11, -1, 2.5],
    mana: [4, -1, '1'],
    aiFavor: [-1, 'x'],
    popularity: [-1, 1e7],
    level: [0, 100],
    floor: [0, 100],
    dr: [-1, 1000],
    evadeBuff: [100, -100],
    actions: [10, -1],
    dying: ['x', 100, -1, 1.5],
    dead: ['yes', 1],
    extraBought: ['no'],
    evaded: [0],
    inCombat: ['true'],
  };
  for (const [k, vals] of Object.entries(cases))
    for (const v of vals) bad({ ...clone(o), state: { ...clone(o).state, [k]: v } }, `${k} = ${v}`);
  bad({ ...clone(o), state: 'fine' }, 'state not a group');
  bad({ ...clone(o), state: { ...clone(o).state, standing: 3 } }, 'standing not a group');
  bad({ ...clone(o), state: { ...clone(o).state, standing: { v: 100, note: '' } } }, 'standing over 99');
  bad({ ...clone(o), state: { ...clone(o).state, standing: { v: 0, note: 7 } } }, 'standing note not text');
  const dy = imp({ ...clone(o), state: { ...clone(o).state, slotsLost: 10, dying: 2 } });
  assert.equal(dy.state.dying, 2);
  assert.equal(imp({ ...clone(o), state: { ...clone(o).state, dying: null } }).state.dying, null);
});

test('N4 DM importExport: missing state fields take the starting values of a new crawler', () => {
  const o = rawOf(rec(1));
  const x = clone(o);
  x.state = {};
  delete x.attacks;
  delete x.identity;
  delete x.updated;
  delete x.origin;
  delete x.owner;
  const r = imp(x);
  assert.equal(r.state.slotsLost, 0);
  assert.equal(r.state.mana, 3, 'full mana (INT 3)');
  assert.equal(r.state.level, 1);
  assert.equal(r.state.floor, 1);
  assert.equal(r.state.dr, 0);
  assert.equal(r.state.actions, 2);
  assert.equal(r.state.dying, null);
  assert.deepEqual(r.attacks, {});
  assert.equal(r.origin, '');
});

test('N4 DM importExport: tried-untrained is a list of at most 60 unique names; blanks are dropped', () => {
  const o = rawOf(rec(1));
  const u = (list) => ({ ...clone(o), state: { ...clone(o).state, untried: list } });
  bad(u('Lockpicking'), 'not a list');
  bad(u([7]), 'entry not text');
  bad(u(['Lockpicking', 'LOCKPICKING']), 'same name twice');
  bad(u(Array.from({ length: 61 }, (_, i) => 'Skill ' + i)), 'over 60');
  assert.deepEqual(imp(u(['Lockpicking', '  ', ''])).state.untried, ['Lockpicking']);
  assert.equal(imp(u(['L'.repeat(80)])).state.untried[0].length, 60, 'capped');
});

test('N4 DM importExport: reminders are at most 40 readable, non-empty entries; a repeated note is kept once', () => {
  const o = rawOf(rec(1));
  const rm = (list) => ({ ...clone(o), state: { ...clone(o).state, reminders: list } });
  bad(rm('Held'), 'not a list');
  bad(rm(['Held']), 'entry not a group');
  bad(rm([{ t: '   ' }]), 'empty text');
  bad(rm([{ t: 5 }]), 'text not text');
  bad(rm([{ t: 'Minor Injury', on: 'yes' }]), 'on not true/false');
  bad(rm(Array.from({ length: 41 }, () => ({ t: 'Minor Injury', on: true }))), 'over 40');
  const r = imp(rm([{ t: 'Held' }, { t: 'Held', on: true }, { t: 'Minor Injury', on: true }, { t: 'Minor Injury' }]));
  assert.deepEqual(r.state.reminders, [
    { t: 'Held', pen: 0, on: false },
    { t: 'Minor Injury', pen: -2, on: true },
    { t: 'Minor Injury', pen: -2, on: false },
  ]);
  assert.equal(imp(rm([{ t: 'R'.repeat(200) }])).state.reminders[0].t.length, 120, 'capped');
});

test('N4 DM importExport: identity, owner, updated and origin are checked by type; strings are capped (names 40, notes 400, origin 8000)', () => {
  const o = rawOf(rec(1));
  bad({ ...clone(o), identity: 'Rex' }, 'identity not a group');
  bad({ ...clone(o), identity: { ...clone(o).identity, baggage: [] } }, 'baggage not a group');
  bad({ ...clone(o), identity: { ...clone(o).identity, gear: 'x' } }, 'gear not a group');
  bad({ ...clone(o), identity: { ...clone(o).identity, name: 7 } }, 'name not text');
  bad({ ...clone(o), identity: { ...clone(o).identity, animal: 'no' } }, 'animal not true/false');
  bad({ ...clone(o), owner: 3 }, 'owner not text');
  bad({ ...clone(o), updated: 'now' }, 'updated not a group');
  bad({ ...clone(o), origin: 'DCC5.<script>' }, 'origin must look like a DCC5 code');
  bad({ ...clone(o), origin: 'javascript:alert(1)' }, 'origin must look like a DCC5 code');
  const big = clone(o);
  big.identity.name = 'N'.repeat(100);
  big.identity.pronouns = 'p'.repeat(100);
  big.identity.baggage.trauma = 't'.repeat(1000);
  big.identity.gear.odd = 'o'.repeat(1000);
  big.state.standing = { v: 0, note: 's'.repeat(1000) };
  big.origin = 'DCC5.' + 'A'.repeat(9000);
  const r = imp(big);
  assert.equal(r.identity.name.length, 40);
  assert.equal(r.identity.pronouns.length, 40);
  assert.equal(r.identity.baggage.trauma.length, 400);
  assert.equal(r.identity.gear.odd.length, 400);
  assert.equal(r.state.standing.note.length, 400);
  assert.equal(r.origin.length, 8000);
  const nm = clone(o);
  nm.identity.name = '';
  const decoded = Rules.decode(Rules.encode({ ...draftOf(1), n: '' }));
  assert.equal(imp(nm).identity.name, decoded.n, 'an empty name reads as the builder reads it');
  const nul = clone(o);
  nul.identity.no = null;
  nul.owner = null;
  assert.equal(imp(nul).identity.no, '');
  assert.equal(imp(nul).owner, '');
});

// ---------------------------------------------------------------- stored records (trusted) [TRACKER-UI fix round 2]
test('DM loadStored: a clean stored record loads unchanged with no notes', () => {
  const r = rec(2);
  const out = P.loadStored(clone(r));
  assert.deepEqual(out.notes, []);
  assert.deepEqual(out.rec, r);
});

test('DM loadStored: out-of-range numbers are clamped and reported, never discarded', () => {
  const r = stored(1, (o) =>
    Object.assign(o.state, { slotsLost: 99, mana: 50, level: 0, dying: 500, evadeBuff: -500 }),
  );
  const { rec: x, notes } = P.loadStored(r);
  assert.equal(x.state.slotsLost, 10);
  assert.equal(x.state.mana, 3);
  assert.equal(x.state.level, 1);
  assert.equal(x.state.dying, 99);
  assert.equal(x.state.evadeBuff, -99);
  assert.ok(notes.length >= 5, notes.join('; '));
  const s = stored(1, (o) => {
    o.stats.STR.enh = 5000;
  });
  assert.equal(P.loadStored(s).rec.stats.STR.enh, 999);
});

test('DM loadStored: wrong types are defaulted and reported', () => {
  const r = stored(1, (o) => {
    Object.assign(o.state, {
      slotsLost: 'lots',
      mana: 'x',
      aiFavor: 1.5,
      dead: 'yes',
      dying: 'soon',
      untried: 'Lockpicking',
      reminders: 'Held',
    });
    o.state.standing = 'meh';
    o.identity.name = 42;
    o.identity.baggage = 'none';
    o.attacks = ['x'];
    o.updated = 7;
    o.skills[0].kind = 'Magic';
    o.skills[1].st = 'LUCK';
    o.skills[2].tick = 'yes';
    o.skills[3].bk = 'maybe';
    o.skills[4].rk = 'high';
  });
  const { rec: x, notes } = P.loadStored(r);
  assert.equal(x.state.slotsLost, 0);
  assert.equal(x.state.mana, 3, 'full mana');
  assert.equal(x.state.aiFavor, 0);
  assert.equal(x.state.dead, true, 'a truthy mark is kept as true');
  assert.equal(x.state.dying, null);
  assert.deepEqual(x.state.untried, []);
  assert.deepEqual(x.state.reminders, []);
  assert.deepEqual(x.state.standing, { v: 0, note: '' });
  assert.equal(x.identity.name, Rules.decode(Rules.encode({ ...draftOf(1), n: '' })).n);
  assert.deepEqual(x.attacks, {});
  assert.equal(x.skills[0].kind, 'Utility');
  assert.equal(x.skills[1].st, '?');
  assert.equal(x.skills[2].tick, true);
  assert.equal(x.skills[3].bk, 0);
  assert.equal(x.skills[4].rk, 0);
  assert.ok(notes.length >= 12, notes.join('; '));
});

test('DM loadStored: over-long lists are trimmed to the limits (skills 100, custom weapons 20, tried-untrained newest 60)', () => {
  assert.deepEqual(P.LIMITS, { skills: 100, reminders: 40, untried: 60, attacks: 20 });
  const r = stored(1, (o) => {
    for (let i = 0; i < 120; i++)
      o.skills.push({
        n: 'Own ' + i,
        rk: 1,
        st: 'INT',
        kind: 'Utility',
        ck: 'GM decides',
        tick: false,
        src: '',
        bk: 0,
      });
    for (let i = 0; i < 25; i++) o.attacks['Gun ' + i] = { die: '1d6', stat: 'DEX' };
    o.state.untried = Array.from({ length: 70 }, (_, i) => 'Try ' + i);
  });
  const { rec: x, notes } = P.loadStored(r);
  assert.equal(x.skills.length, 100);
  assert.equal(Object.keys(x.attacks).length, 20);
  assert.equal(x.state.untried.length, 60);
  assert.equal(x.state.untried[0], 'Try 10', 'oldest dropped');
  assert.equal(x.state.untried[59], 'Try 69');
  assert.ok(notes.length >= 3, notes.join('; '));
});

test('DM loadStored: unreadable, nameless and repeated entries are dropped or merged, and reported', () => {
  const r = stored(1, (o) => {
    o.skills.push(null, { n: '' }, { n: o.skills[0].n.toLowerCase(), rk: 1 });
    o.attacks = { ok: { die: '1d4', stat: 'STR' }, broken: 'x', prototype: { die: '1d4', stat: 'STR' } };
    o.state.untried = ['Lockpicking', 'lockpicking', ''];
    o.state.reminders = [null, { t: '' }, { t: 'Held' }, { t: 'Held' }, { t: 'Held' }, { t: 'Minor Injury', on: true }];
    o.origin = 'DCC5.%%%';
  });
  const n0 = r.skills.length - 3;
  const { rec: x, notes } = P.loadStored(r);
  assert.equal(x.skills.length, n0);
  assert.deepEqual(Object.keys(x.attacks), ['ok']);
  assert.deepEqual(x.state.untried, ['Lockpicking']);
  assert.deepEqual(
    x.state.reminders.map((y) => y.t),
    ['Held', 'Minor Injury'],
  );
  assert.equal(x.origin, '', 'a damaged origin is cleared');
  assert.ok(notes.length >= 8, notes.join('; '));
  assert.ok(
    notes.some((t) => /2 repeated reminders/.test(t)),
    notes.join('; '),
  );
  const one = stored(1, (o) => {
    o.state.reminders = [{ t: 'Held' }, { t: 'Held' }];
  });
  assert.ok(P.loadStored(one).notes.some((t) => /1 repeated reminder\b/.test(t)));
});

test('DM loadStored: over 40 reminders keeps 40, dropping the oldest notes without a penalty first', () => {
  const r = stored(1, (o) => {
    o.state.reminders = [{ t: 'Major Injury', on: true }].concat(
      Array.from({ length: 45 }, (_, i) => ({ t: 'Note ' + i })),
    );
  });
  const { rec: x, notes } = P.loadStored(r);
  const ts = x.state.reminders.map((y) => y.t);
  assert.equal(ts.length, 40);
  assert.equal(ts[0], 'Major Injury');
  assert.equal(ts[1], 'Note 6');
  assert.ok(notes.length >= 1);
  const all = stored(1, (o) => {
    o.state.reminders = Array.from({ length: 45 }, () => ({ t: 'Fatigued', on: true }));
  });
  assert.equal(P.loadStored(all).rec.state.reminders.length, 40, 'all injuries: still capped at 40');
});

test('DM loadStored: a record that cannot be read or upgraded is reported, not loaded', () => {
  assert.throws(() => P.loadStored(null), /bad/);
  assert.throws(
    () =>
      P.loadStored(
        stored(1, (o) => {
          o.schema = 7;
        }),
      ),
    /schema/,
  );
  assert.throws(
    () =>
      P.loadStored(
        stored(1, (o) => {
          o.id = '';
        }),
      ),
    /bad/,
  );
});

test('ZC4-AC1 sanitize keeps a boolean sample mark and drops any other value', () => {
  const base = rec(1);
  assert.equal(P.sanitize({ ...clone(base), sample: true }).sample, true);
  assert.equal(P.sanitize({ ...clone(base), sample: false }).sample, false);
  assert.equal('sample' in P.sanitize({ ...clone(base), sample: 'yes' }), false);
  assert.equal('sample' in P.sanitize(clone(base)), false);
});
