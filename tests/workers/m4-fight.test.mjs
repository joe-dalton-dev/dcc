// SPEC M4 in the Workers runtime (demo project): mob debuffs on the party server.
//   AC2/AC3/AC6  a player's frames never carry hitBase, penalty, or the stacks and rounds of mob debuffs: only the
//                lowered `hit` and `debuffs: [name]` (DCCCombat.playerView); the GM's carry them.
//   AC1          a Clean Up tick (server dice) is applied to the mob, its timers count down, and both persist in the
//                meta row `fight` and across an object restart.
// Server dice are crypto, so no test depends on a die: Burned 1d10 + 1 Floor at DR 0 on Test Mob (slot value 2) is
// 2..11 → 1..5 slots. Monsters are invented (tests/support/m2-readings.mjs). At most 20 frames on one connection.
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { describe, expect, test } from 'vitest';
import { DCCCombat } from '../../dist/lib/dcc-rules.mjs';
import { BRASS_DRONE, TEST_MOB, clone, fightOp, leaks, walkKeys } from '../support/m2-readings.mjs';
import { closeAll, connect, createParty, crawlerByName, join, pop, sleep, stubOf } from './helpers.mjs';

const MOB_HIDDEN = ['hitBase', 'penalty', 'stacks', 'rounds'];

async function fightRow(partyId) {
  const rows = await runInDurableObject(stubOf(partyId), (_i, state) =>
    state.storage.sql.exec("SELECT v FROM meta WHERE k = 'fight'").toArray(),
  );
  return rows.length ? JSON.parse(rows[0].v) : undefined;
}
const mobOf = (fight, letter) => {
  const m = fight && fight.mobs.find((x) => x.letter === letter);
  expect(m, `mob ${letter}`).toBeTruthy();
  return m;
};
/** Paths of the M4 hidden keys inside a player's fight. */
function hiddenIn(fight) {
  const out = [];
  walkKeys(fight, (k, p) => {
    if (MOB_HIDDEN.includes(k)) out.push(p);
  });
  return out;
}
function playerSees(frame, gmFight, what) {
  expect(frame, what).toHaveProperty('fight');
  expect(frame.fight, `${what}: DCCCombat.playerView of the GM's fight`).toEqual(DCCCombat.playerView(gmFight));
  expect(hiddenIn(frame.fight), `${what}: hitBase, penalty, stacks or rounds in the player's fight`).toEqual([]);
  expect(leaks(frame.fight), `${what}: M2 hidden keys or dice`).toEqual([]);
  const text = JSON.stringify(frame);
  expect(/"hitBase"|"penalty"/.test(text), `${what}: hitBase / penalty anywhere in the frame`).toBe(false);
}
async function applied(sender, op, listeners) {
  const ack = await sender.op(op);
  expect(ack.type, `${op.type}: ${JSON.stringify(ack)}`).toBe('ack');
  const events = [];
  for (const c of listeners)
    events.push(
      await c.next((m) => m.type === 'event' && m.version === ack.version, `event ${ack.version} (${op.type})`),
    );
  return { ack, events };
}
async function table() {
  const p = await createParty();
  const player = await join(p);
  const g = await connect(p.partyId, p.gm);
  const pl = await connect(p.partyId, player);
  const marcus = crawlerByName(g.snap, 'Marcus').rec.id;
  const claim = await pl.c.op(pop('claim', { cid: marcus }));
  expect(claim.type, JSON.stringify(claim)).toBe('ack');
  return { p, player, gc: g.c, pc: pl.c, marcus, all: [g.c, pl.c], done: () => closeAll(g.c, pl.c) };
}
const startFields = () => ({
  name: 'Vent Room Fight',
  floor: 1,
  surprise: 'none',
  entries: [
    { monster: clone(TEST_MOB), count: 1 },
    { monster: clone(BRASS_DRONE), count: 1 },
  ],
});
const step = () => fightOp('fightStep', { to: 'next' });

describe('M4 mob debuffs on the party server', () => {
  test('M4-AC2 M4-AC3 M4-AC6 player frames carry debuff names and the lowered hit, never hitBase, penalty, stacks or rounds', async () => {
    const t = await table();
    await applied(t.gc, fightOp('fightStart', startFields()), t.all);
    const ops = [
      fightOp('mobEffectAdd', { letter: 'A', effect: 'sore' }),
      fightOp('mobEffectAdd', { letter: 'A', effect: 'staggered' }),
      fightOp('mobEffectAdd', { letter: 'A', effect: 'bleed' }),
      fightOp('mobEffectAdd', { letter: 'A', effect: 'bleed' }),
      fightOp('mobEffectAdd', { letter: 'B', effect: 'enraged', rounds: 3 }),
      fightOp('mobEffectAdd', { letter: 'B', effect: 'custom', text: 'Glue Trap', rounds: 2 }),
      fightOp('mobDeclare', { letter: 'A', attack: 0, targets: [t.marcus] }),
      fightOp('mobEffectRemove', { letter: 'A', index: 2 }),
    ];
    let gm = null;
    for (const op of ops) {
      const r = await applied(t.gc, op, t.all);
      gm = r.events[0].fight;
      playerSees(r.events[1], gm, `${op.type} event`);
    }
    // the GM sees everything
    const a = mobOf(gm, 'A');
    expect(a.declared[0]).toMatchObject({ hitBase: 13, hit: 7, penalty: { dis: true, minus: 1 } });
    expect(a.debuffs.map((d) => d.id)).toEqual(['sore', 'staggered']);
    expect(mobOf(gm, 'B').debuffs).toEqual([
      { id: 'enraged', stacks: 1, rounds: 3 },
      { id: 'custom', stacks: 1, rounds: 2, text: 'Glue Trap' },
    ]);
    // the player: names and the lowered hit
    const ps = await t.pc.resync();
    playerSees(ps, gm, 'player snapshot');
    const pa = ps.fight.mobs.find((m) => m.letter === 'A');
    expect(pa.debuffs).toEqual(['Sore as Shit', 'Staggered']);
    expect(pa.declared[0].hit).toBe(7);
    expect(ps.fight.mobs.find((m) => m.letter === 'B').debuffs).toEqual(['Enraged', 'Glue Trap']);
    // players may not change mob debuffs
    for (const op of [
      fightOp('mobEffectAdd', { letter: 'A', effect: 'held' }),
      fightOp('mobEffectRemove', { letter: 'A', index: 0 }),
      fightOp('bossDone', { letter: 'A' }),
    ])
      expect(await t.pc.op(op)).toMatchObject({ type: 'rejected', code: 'forbidden' });
    t.done();
  });

  test('M4-AC1 a Clean Up tick hurts the mob and counts timers down, persisted and kept across a restart', async () => {
    const t = await table();
    await applied(t.gc, fightOp('fightStart', startFields()), t.all);
    await applied(t.gc, fightOp('mobEffectAdd', { letter: 'A', effect: 'burned' }), t.all);
    await applied(t.gc, fightOp('mobEffectAdd', { letter: 'B', effect: 'enraged', rounds: 3 }), t.all);
    for (let i = 0; i < 3; i++) await applied(t.gc, step(), t.all);
    const clean = await applied(t.gc, step(), t.all);
    const gm = clean.events[0].fight;
    expect(gm.step).toBe(5);
    const ticks = clean.ack.result && clean.ack.result.mobTicks;
    expect(Array.isArray(ticks), `mobTicks in the GM's result: ${JSON.stringify(clean.ack.result)}`).toBe(true);
    const ta = ticks.find((x) => x.letter === 'A');
    expect(ta.hits.length).toBe(1);
    expect(ta.hits[0].name).toBe('Burned');
    expect(ta.hits[0].total).toBeGreaterThanOrEqual(2);
    expect(ta.hits[0].total).toBeLessThanOrEqual(11);
    const lost = mobOf(gm, 'A').slotsLost;
    expect(lost, 'Burned at DR 0 on slot value 2: 1..5 slots').toBeGreaterThanOrEqual(1);
    expect(lost).toBeLessThanOrEqual(5);
    expect(lost).toBe(Math.floor(ta.hits[0].total / 2));
    expect(mobOf(gm, 'B').debuffs).toEqual([{ id: 'enraged', stacks: 1, rounds: 2 }]);
    playerSees(clean.events[1], gm, 'Clean Up event');
    // stored in the meta row
    const row = await fightRow(t.p.partyId);
    expect(mobOf(row, 'A').slotsLost).toBe(lost);
    expect(mobOf(row, 'B').debuffs).toEqual([{ id: 'enraged', stacks: 1, rounds: 2 }]);
    const gBefore = await t.gc.resync();
    const pBefore = await t.pc.resync();
    t.done();
    await sleep(20);
    await evictDurableObject(stubOf(t.p.partyId), { webSockets: 'close' });
    const g = await connect(t.p.partyId, t.p.gm);
    const pl = await connect(t.p.partyId, t.player);
    expect(g.snap).toEqual(gBefore);
    expect(pl.snap).toEqual(pBefore);
    expect(mobOf(g.snap.fight, 'A').slotsLost).toBe(lost);
    playerSees(pl.snap, g.snap.fight, 'player snapshot after restart');
    closeAll(g.c, pl.c);
  });
});
