// Unit tests for SPEC C1-AC2 (workstream C, "No potions in the tracker"): DCCPlay exports no potion table and
// no drink function; heal(record, slots) and restoreMana(record, amount | 'full') bring health and mana back,
// with the same caps as before (B4): slots never above 10, mana never above max (INT) or below 0,
// and at least 1 slot healed ends Dying. Expected values are hand-computed from docs/RULES.md and the golden crawlers:
// Rex (golden 1) CON 6, mana 3; Marcus (golden 2) INT 6, mana 6.
// Every test name starts with the AC id it checks. No dice are rolled here.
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

const clone = (o) => JSON.parse(JSON.stringify(o));
const GOLDEN = JSON.parse(readFileSync(path.join(here, '../golden/builder_golden.json'), 'utf8')).crawlers;
const codeOf = (id) => Rules.encode(clone(GOLDEN.find((c) => c.id === id).draft));
const NOW = '2026-12-09T20:00:00.000Z';
const rec = (id) => P.fromCode(codeOf(id), { now: NOW, id: 'c1-' + id });
const slotsLeft = (r) => 10 - r.state.slotsLost;
const isDying = (r) => r.state.dying !== null && r.state.dying !== undefined;
const POTION_WORD = /potion|drink/i;

test('C1-AC2 DCCPlay exports no potion table and no drink function: no exported key matches /potion|drink/i', () => {
  const keys = Object.keys(P);
  assert.ok(keys.length > 0, 'DCCPlay exports something');
  const bad = keys.filter((k) => POTION_WORD.test(k));
  assert.deepEqual(bad, [], `exported keys naming potions or drinking: ${bad.join(', ')}`);
});

test('C1-AC2 no exported table holds potions (no exported value serialises with "potion")', () => {
  const bad = Object.keys(P).filter((k) => {
    const v = P[k];
    if (typeof v === 'function' || v === null || typeof v !== 'object') return false;
    return /potion/i.test(JSON.stringify(v));
  });
  assert.deepEqual(bad, [], `exported tables mentioning potions: ${bad.join(', ')}`);
});

test('C1-AC2 heal and restoreMana are the ways health and mana come back', () => {
  assert.equal(typeof P.heal, 'function', 'DCCPlay.heal must be a function');
  assert.equal(typeof P.restoreMana, 'function', 'DCCPlay.restoreMana must be a function');
});

test('C1-AC2 B4-AC1 heal(record, slots) is in slots and never goes over 10', () => {
  const hurt = P.takeSlots(rec(1), 5); // 5 of 10 left
  assert.equal(slotsLeft(P.heal(hurt, 3)), 8);
  assert.equal(slotsLeft(P.heal(hurt, 9)), 10);
  assert.equal(P.heal(hurt, 9).state.slotsLost, 0);
  assert.equal(slotsLeft(P.heal(rec(1), 2)), 10, 'healing a crawler at full stays at 10');
  assert.equal(slotsLeft(hurt), 5, 'heal returns a new record and leaves the old one alone');
});

test('C1-AC2 B4-AC1 healing at least 1 slot ends Dying', () => {
  const dying = P.takeSlots(rec(1), 10);
  assert.ok(isDying(dying), 'at 0 slots the crawler is Dying');
  const r = P.heal(dying, 1);
  assert.ok(!isDying(r), 'no longer Dying');
  assert.equal(slotsLeft(r), 1);
});

test('C1-AC2 B4-AC3 restoreMana(record, amount) adds that much, never over max (INT)', () => {
  const empty = P.spendMana(rec(2), 6); // Marcus: INT 6, so max mana 6
  assert.equal(empty.state.mana, 0);
  assert.equal(P.restoreMana(empty, 2).state.mana, 2);
  assert.equal(P.restoreMana(empty, 6).state.mana, 6);
  assert.equal(P.restoreMana(empty, 50).state.mana, 6, 'capped at max mana');
  assert.equal(P.restoreMana(P.spendMana(rec(2), 1), 3).state.mana, 6, '5 + 3 is capped at 6');
  assert.equal(empty.state.mana, 0, 'restoreMana returns a new record and leaves the old one alone');
});

test("C1-AC2 B4-AC3 restoreMana(record, 'full') restores to max (INT), and mana never goes below 0", () => {
  const empty = P.spendMana(rec(2), 6);
  assert.equal(P.restoreMana(empty, 'full').state.mana, 6);
  assert.equal(P.restoreMana(P.spendMana(rec(2), 2), 'full').state.mana, 6);
  const neg = P.restoreMana(empty, -5).state.mana;
  assert.ok(neg >= 0 && neg <= 6, `mana stays within 0..max, got ${neg}`);
  assert.equal(neg, 0);
});

test('C1-AC2 B4-AC3 restoreMana follows the enhanced INT: 15 on max 20 gives 15, full gives 20', () => {
  const r = rec(2);
  r.stats.INT.enh = 20;
  const empty = P.spendMana(r, 6);
  assert.equal(P.restoreMana(empty, 15).state.mana, 15);
  assert.equal(P.restoreMana(empty, 'full').state.mana, 20);
  assert.equal(P.restoreMana(empty, 99).state.mana, 20);
});
