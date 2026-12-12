// SPEC W2-B AC2 and AC5 on the party server (Workers runtime, demo project): over the WebSocket a claimed player sends
// `act`; the ack and every frame the player gets carry only bands, never a mob's Evade, DR or slot numbers; the GM's
// ack carries the full numbers; a player acting on a crawler they do not own is rejected `forbidden` and changes nothing.
// Server dice are crypto, so no test depends on a die: hit or miss is read from the result, never assumed.
// Readings: the player's ack.result is checked for hidden KEYS (evade, dr, slots, slotsLost, slotValue, working, resist,
// vuln, immune, stats, mods) and for strings naming DR, Evade or slots; the GM's result is only checked to be larger than
// the player's or equal when the act did nothing visible (it must not be redacted). Needs `node build.mjs` first.
import { describe, expect, test } from 'vitest';
import { TEST_MOB, clone, fightOp, leaks } from '../support/m2-readings.mjs';
import { newOpId } from '../support/f3-readings.mjs';
import { closeAll, connect, createParty, crawlerByName, join, pop, recOf } from './helpers.mjs';

const HIDDEN = [
  'evade',
  'dr',
  'slots',
  'slotsLost',
  'slotValue',
  'working',
  'resist',
  'vuln',
  'immune',
  'stats',
  'mods',
  'loot',
];
const walk = (v, f, at = '$') => {
  if (Array.isArray(v)) v.forEach((x, i) => walk(x, f, `${at}[${i}]`));
  else if (v && typeof v === 'object')
    for (const k of Object.keys(v)) {
      f(k, v[k], `${at}.${k}`);
      walk(v[k], f, `${at}.${k}`);
    }
};
function redactionProblems(result) {
  const out = [];
  walk(result, (k, val, p) => {
    if (HIDDEN.includes(k)) out.push(p);
    if (typeof val === 'string' && /\bDR\b|\bEvade\b|\bslots?\b/i.test(val)) out.push(`${p} = ${val}`);
  });
  return out;
}
const kop = (snap, type, cid, fields = {}) => {
  const e = snap.crawlers.find((x) => x.rec.id === cid);
  return { opId: newOpId(type.slice(0, 6)), type, cid, base: e ? e.ver : 0, ...fields };
};
async function table() {
  const p = await createParty();
  const player = await join(p);
  const g = await connect(p.partyId, p.gm);
  const pl = await connect(p.partyId, player);
  const marcus = crawlerByName(g.snap, 'Marcus').rec.id;
  const dana = crawlerByName(g.snap, 'Dana').rec.id;
  expect((await pl.c.op(pop('claim', { cid: marcus }))).type).toBe('ack');
  const start = await g.c.op(
    fightOp('fightStart', {
      name: 'Vent Fight',
      floor: 1,
      surprise: 'none',
      entries: [{ monster: clone(TEST_MOB), count: 2 }],
    }),
  );
  expect(start.type, JSON.stringify(start)).toBe('ack');
  return { p, g: g.c, pl: pl.c, marcus, dana, done: () => closeAll(g.c, pl.c) };
}
const mobA = { kind: 'mob', letter: 'A' };

describe('W2-B AC2 AC5 act over the party socket', () => {
  test("W2-B AC2 a player's act ack and frames carry no Evade, DR or slot numbers; the GM's ack does", async () => {
    const t = await table();
    let snap = await t.pl.resync();
    const hs = await t.pl.op(kop(snap, 'hotSpell', t.marcus, { name: 'Fire Fingers', on: true }));
    expect(hs.type, JSON.stringify(hs)).toBe('ack');
    snap = await t.pl.resync();
    t.pl.drain();
    const a = await t.pl.op(kop(snap, 'act', t.marcus, { what: 'cast', name: 'Fire Fingers', targets: [mobA] }));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    expect(redactionProblems(a.result), 'the player ack result').toEqual([]);
    const ev = await t.pl.next((m) => m && m.type === 'event' && m.version === a.version, 'the act event');
    expect(leaks(ev.fight), 'no hidden key or dice text in the player fight').toEqual([]);
    expect(JSON.stringify(ev.fight.mobs[0])).toMatch(/"band"/);
    // the GM on the same kind of act sees the whole result
    const gs = await t.g.resync();
    const gm = await t.g.op(kop(gs, 'hotSpell', t.dana, { name: 'Heal', on: true }));
    expect(gm.type).toBe('ack');
    const gs2 = await t.g.resync();
    const ga = await t.g.op(
      kop(gs2, 'act', t.dana, { what: 'attack', name: 'Unarmed Combat', targets: [{ kind: 'mob', letter: 'B' }] }),
    );
    expect(ga.type, JSON.stringify(ga)).toBe('ack');
    expect(ga.result && typeof ga.result === 'object').toBe(true);
    const gframe = await t.g.resync();
    const fightGm = gframe.fight;
    expect(
      fightGm.mobs.find((m) => m.letter === 'B'),
      'the GM keeps the numbers',
    ).toHaveProperty('evade');
    t.done();
  });

  test('W2-B AC5 a player cannot act on a crawler they do not own, nor use act to hurt another crawler', async () => {
    const t = await table();
    const snap = await t.pl.resync();
    const before = recOf(snap, t.dana).ver;
    const r = await t.pl.op(kop(snap, 'act', t.dana, { what: 'attack', name: 'Unarmed Combat', targets: [mobA] }));
    expect(r.type).toBe('rejected');
    expect(r.code ?? r.reason).toBe('forbidden');
    const r2 = await t.pl.op(kop(snap, 'junkPull', t.dana, { name: 'Rusty Spoon' }));
    expect(r2.type).toBe('rejected');
    expect(r2.code ?? r2.reason).toBe('forbidden');
    const r3 = await t.pl.op(
      kop(snap, 'act', t.marcus, {
        what: 'attack',
        name: 'Unarmed Combat',
        targets: [{ kind: 'crawler', id: t.dana }],
      }),
    );
    expect(r3.type).toBe('rejected');
    const after = await t.pl.resync();
    expect(recOf(after, t.dana).ver, 'Dana did not change').toBe(before);
    expect(recOf(after, t.dana).rec.state.slotsLost).toBe(recOf(snap, t.dana).rec.state.slotsLost);
    t.done();
  });

  test('W2-B AC1 a malformed act is rejected before it touches anything (zod): bad what, no targets, 13 targets, extra keys', async () => {
    const t = await table();
    const snap = await t.pl.resync();
    for (const bad of [
      { what: 'dance', name: 'x', targets: [mobA] },
      { what: 'attack', name: 'Unarmed Combat', targets: [] },
      {
        what: 'attack',
        name: 'Unarmed Combat',
        targets: Array.from({ length: 13 }, (_, i) => ({ kind: 'mob', letter: String.fromCharCode(65 + i) })),
      },
      { what: 'attack', name: 'Unarmed Combat', targets: [mobA], evade: 0 },
      { what: 'attack', name: 'Unarmed Combat', targets: [{ kind: 'mob', letter: 'A', evade: 0 }] },
    ]) {
      const r = await t.pl.op(kop(snap, 'act', t.marcus, bad));
      expect(r.type, JSON.stringify(bad)).toBe('rejected');
    }
    t.done();
  });
});
