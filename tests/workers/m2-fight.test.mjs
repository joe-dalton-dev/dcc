// SPEC M2-AC3..AC6 in the Workers runtime: the fight on the party server, over real WebSockets through the Worker.
//   AC3  a GM starts a fight, steps through a round with Clean Up, damages a mob from a crawler's damage entry and
//        ends the fight; every socket gets the events; the meta row `fight` holds the fight and is deleted at the end;
//        state survives an object restart.
//   AC4  a player's snapshot and events carry only DCCCombat.playerView; the GM's carry the whole fight.
//   AC5  Clean Up writes each changed crawler's record and a new undo step; at most 20 undo steps per crawler.
//   AC6  a party with no fight row loads with `fight: null`.
// Monsters are invented (tests/support/m2-readings.mjs). App dice are the object's (crypto), so no test depends on a
// die's value: a hit's damage is read from the server's own log entry, and expected mob numbers are worked out with
// DCCLibrary from the GM's fight. At most 20 frames are sent on one connection (the burst of review-F4 decision 2).
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { describe, expect, test } from 'vitest';
import { DCCCombat, DCCLibrary } from '../../dist/lib/dcc-rules.mjs';
import { ROLE } from '../support/f3-readings.mjs';
import { BRASS_DRONE, HIDDEN_KEYS, SECRET_TEXT, TEST_MOB, clone, fightOp, leaks } from '../support/m2-readings.mjs';
import {
  closeAll,
  connect,
  cop,
  createParty,
  crawlerByName,
  join,
  pop,
  recOf,
  sleep,
  stubOf,
  upgrade,
} from './helpers.mjs';

const sql = (partyId, q, ...args) =>
  runInDurableObject(stubOf(partyId), (_i, state) => state.storage.sql.exec(q, ...args).toArray());
/** The meta row `fight`, parsed, or undefined when there is no row. */
async function fightRow(partyId) {
  const rows = await sql(partyId, "SELECT v FROM meta WHERE k = 'fight'");
  expect(rows.length, 'at most one meta row fight').toBeLessThanOrEqual(1);
  return rows.length ? JSON.parse(rows[0].v) : undefined;
}
/**
 * The fight as the GM's frames carry it: the stored row keeps `undo`; frames leave it out and send `undoDepth`, the
 * number of undo steps, in its place (M2-AC4, lead decision review-M2 L3). Checks the row's stack is at most 20.
 */
function gmFrameOf(row) {
  if (row === undefined || row === null) return row;
  const { undo, ...rest } = row;
  expect(Array.isArray(undo), 'the stored fight keeps its undo stack').toBe(true);
  expect(undo.length, 'the fight undo stack keeps at most 20 steps').toBeLessThanOrEqual(20);
  return { ...rest, undoDepth: undo.length };
}
/** The meta row `fight` in the shape of the GM's frames (see gmFrameOf). */
const storedGmFight = async (partyId) => gmFrameOf(await fightRow(partyId));
/** A GM frame's fight carries no `undo` and an integer `undoDepth` 0..20. */
function gmShape(fight, what) {
  expect(fight, `${what}: the GM's fight has no undo stack`).not.toHaveProperty('undo');
  expect(Number.isInteger(fight.undoDepth), `${what}: undoDepth ${fight.undoDepth}`).toBe(true);
  expect(fight.undoDepth).toBeGreaterThanOrEqual(0);
  expect(fight.undoDepth).toBeLessThanOrEqual(20);
}
const undoCount = async (partyId, cid) =>
  (await sql(partyId, 'SELECT COUNT(*) AS n FROM undo WHERE cid = ?', cid))[0].n;
const storedRec = async (partyId, cid) => {
  const rows = await sql(partyId, 'SELECT ver, rec FROM crawlers WHERE id = ?', cid);
  expect(rows.length).toBe(1);
  return { ver: rows[0].ver, rec: JSON.parse(rows[0].rec) };
};

const startFields = (extra = {}) => ({
  name: 'Gear Room Fight',
  floor: 1,
  surprise: 'none',
  entries: [
    { monster: clone(TEST_MOB), count: 2 },
    { monster: clone(BRASS_DRONE), count: 1 },
  ],
  ...extra,
});
const step = () => fightOp('fightStep', { to: 'next' });

/** Send an op on a socket; it must be acked; then every listed socket must get its event. Returns { ack, events }. */
async function applied(sender, op, listeners) {
  const ack = await sender.op(op);
  expect(ack.type, `${op.type}: ${JSON.stringify(ack)}`).toBe('ack');
  const events = [];
  for (const c of listeners) {
    events.push(
      await c.next((m) => m.type === 'event' && m.version === ack.version, `event ${ack.version} (${op.type})`),
    );
  }
  return { ack, events };
}

/** A party with two GM sockets and a player socket; the player has claimed Marcus. */
async function table() {
  const p = await createParty();
  const player = await join(p);
  const g = await connect(p.partyId, p.gm);
  const g2 = await connect(p.partyId, p.gm);
  const pl = await connect(p.partyId, player);
  const dana = crawlerByName(g.snap, 'Dana').rec.id;
  const marcus = crawlerByName(g.snap, 'Marcus').rec.id;
  const sam = crawlerByName(g.snap, 'Sam').rec.id;
  const claim = await pl.c.op(pop('claim', { cid: marcus }));
  expect(claim.type, JSON.stringify(claim)).toBe('ack');
  return {
    p,
    player,
    gc: g.c,
    g2c: g2.c,
    pc: pl.c,
    gsnap: g.snap,
    psnap: pl.snap,
    dana,
    marcus,
    sam,
    ids: [dana, marcus, sam],
    all: [g.c, g2.c, pl.c],
    done: () => closeAll(g.c, g2.c, pl.c),
  };
}

/**
 * The GM makes Dana hit with her Warhammer (roll + degree on the GM socket, out of combat): returns the damage entry.
 * The degree must agree with the natural die (20 crit only, 1 critfail only); a natural 1 misses, so roll again.
 */
async function danaHit(t) {
  for (let i = 0; i < 6; i++) {
    const snap = await t.gc.resync();
    const roll = cop(snap, 'roll', t.dana, {
      kind: 'attack',
      name: 'Warhammer',
      untrained: false,
      adv: false,
      dis: false,
      mod: 0,
      target: null,
    });
    const r = await t.gc.op(roll);
    expect(r.type, JSON.stringify(r)).toBe('ack');
    const logId = r.result && r.result.logId;
    expect(typeof logId).toBe('string');
    const after = await t.gc.resync();
    const entry = (after.logs[t.dana] || []).find((e) => e.id === logId);
    expect(entry, 'the attack roll is in Dana’s log').toBeTruthy();
    if (entry.kept === 1) continue;
    const degree = entry.kept === 20 ? 'crit' : 'success';
    const d = await t.gc.op(cop(after, 'degree', t.dana, { logId, degree }));
    expect(d.type, JSON.stringify(d)).toBe('ack');
    const done = await t.gc.resync();
    const dmg = (done.logs[t.dana] || []).find((e) => e.kind === 'damage' && e.of === logId);
    expect(dmg, 'a hit adds a damage entry').toBeTruthy();
    return dmg;
  }
  throw new Error('six natural 1s in a row');
}

/** The mob with this letter in a (GM) fight. */
const mobOf = (fight, letter) => {
  const m = fight && fight.mobs.find((x) => x.letter === letter);
  expect(m, `mob ${letter} in the fight`).toBeTruthy();
  return m;
};

/** The player's fight in a frame equals DCCCombat.playerView of the GM's fight, and leaks nothing. */
function playerSees(frame, gmFight, what) {
  expect(frame, what).toHaveProperty('fight');
  expect(frame.fight, `${what}: the player's fight is DCCCombat.playerView`).toEqual(DCCCombat.playerView(gmFight));
  expect(leaks(frame.fight), `${what}: hidden keys or dice text in the player's fight`).toEqual([]);
}

// ================================================================ AC6
describe('M2-AC6 a party with no fight', () => {
  test('M2-AC6 a new party has no fight row and loads with fight: null for the GM and the player', async () => {
    const p = await createParty();
    const player = await join(p);
    const g = await connect(p.partyId, p.gm);
    const pl = await connect(p.partyId, player);
    expect(g.snap).toHaveProperty('fight', null);
    expect(pl.snap).toHaveProperty('fight', null);
    expect(await fightRow(p.partyId)).toBeUndefined();
    // the rest of the snapshot is as F3 made it
    expect(g.snap.crawlers.length).toBe(3);
    expect(g.snap.you).toEqual({ role: ROLE.gm, crawlerId: null });
    expect((await g.c.resync()).fight).toBeNull();
    closeAll(g.c, pl.c);
  });

  test('M2-AC6 a party with no fight row still loads with fight: null after a restart; crawler ops unchanged', async () => {
    const p = await createParty();
    let g = await connect(p.partyId, p.gm);
    const dana = crawlerByName(g.snap, 'Dana').rec.id;
    expect((await g.c.op(cop(g.snap, 'damage', dana, { amount: 3, mode: 'normal' }))).type).toBe('ack');
    const ev = await g.c.next('event', 'the damage event');
    expect(ev.fight === undefined || ev.fight === null, 'a crawler op does not invent a fight').toBe(true);
    const before = await g.c.resync();
    closeAll(g.c);
    await sleep(20);
    await evictDurableObject(stubOf(p.partyId), { webSockets: 'close' });
    g = await connect(p.partyId, p.gm);
    expect(g.snap).toEqual(before);
    expect(g.snap.fight).toBeNull();
    expect(await fightRow(p.partyId)).toBeUndefined();
    closeAll(g.c);
  });
});

// ================================================================ AC3 and AC5
describe('M2-AC3 a fight from start to end', () => {
  test('M2-AC3 M2-AC5 start, a round with Clean Up, a hit from a damage entry, end; every socket gets the events', async () => {
    const t = await table();
    const hit = await danaHit(t);
    for (const c of t.all) c.drain();

    // ---- fightStart
    const undo0 = {};
    for (const cid of t.ids) undo0[cid] = await undoCount(t.p.partyId, cid);
    const start = await applied(t.gc, fightOp('fightStart', startFields()), t.all);
    const [gev, g2ev, pev] = start.events;
    const fight = gev.fight;
    expect(fight && fight.v).toBe(1);
    expect(fight.mobs.map((m) => m.letter)).toEqual(['A', 'B', 'C']);
    expect(fight.mobs.map((m) => m.name)).toEqual(['Test Mob', 'Test Mob', 'Brass Drone']);
    expect([fight.round, fight.step]).toEqual([1, 1]);
    expect(mobOf(fight, 'C').actions, 'an Elite has one action per crawler').toBe(3);
    expect(g2ev.fight).toEqual(fight);
    gmShape(fight, 'fightStart event');
    expect(fight.undoDepth, 'fightStart pushes no undo step').toBe(0);
    playerSees(pev, fight, 'fightStart event');
    // combat on for every crawler: changed crawlers in the event, written to storage, one undo step each
    expect(gev.crawlers.map((x) => x.rec.id).sort()).toEqual([...t.ids].sort());
    for (const x of gev.crawlers) {
      expect(x.rec.state.inCombat).toBe(true);
      expect(x.ver).toBe(start.ack.version);
      const s = await storedRec(t.p.partyId, x.rec.id);
      expect(s.ver).toBe(start.ack.version);
      expect(s.rec.state.inCombat).toBe(true);
      expect(await undoCount(t.p.partyId, x.rec.id)).toBe(Math.min(20, undo0[x.rec.id] + 1));
    }
    expect(pev.crawlers.map((x) => x.rec.id).sort()).toEqual([...t.ids].sort());
    expect(await storedGmFight(t.p.partyId), 'the meta row fight holds the fight').toEqual(fight);

    // ---- a player may not run the fight
    const refused = await t.pc.op(step());
    expect(refused).toMatchObject({ type: 'rejected', code: 'forbidden' });
    expect(await t.gc.sees((m) => m.type === 'event' && m.version > start.ack.version)).toBe(false);

    // ---- steps 1 -> 4; the player's crawler spends an action at step 4
    let last = start;
    for (const want of [2, 3, 4]) {
      last = await applied(t.gc, step(), t.all);
      expect(last.events[0].fight.step).toBe(want);
      expect(last.events[1].fight).toEqual(last.events[0].fight);
      playerSees(last.events[2], last.events[0].fight, `step ${want} event`);
    }
    let psnap = await t.pc.resync();
    const statRoll = { kind: 'stat', name: 'STR', untrained: false, adv: false, dis: false, mod: 0, target: null };
    const spent = await applied(t.pc, cop(psnap, 'roll', t.marcus, statRoll), t.all);
    expect(recOf(spent.events[0], t.marcus).rec.state.actions).toBe(1);
    const gsnap = await t.gc.resync();
    const danaSpent = await applied(t.gc, cop(gsnap, 'roll', t.dana, statRoll), t.all);
    expect(recOf(danaSpent.events[0], t.dana).rec.state.actions).toBe(1);

    // ---- 4 -> 5: Clean Up for every crawler in combat
    const undo1 = {};
    for (const cid of t.ids) undo1[cid] = await undoCount(t.p.partyId, cid);
    const clean = await applied(t.gc, step(), t.all);
    const cev = clean.events[0];
    expect(cev.fight.step).toBe(5);
    // Clean Up runs for every crawler in combat; a crawler it changes (Dana and Marcus spent an action) is in the
    // event with the new ver, its record written and one new undo step; Sam, already at 2 actions, is unchanged
    // (the reducer lists only changed crawlers: "each changed crawler", M2-AC5)
    const spentIds = [t.dana, t.marcus];
    expect(cev.crawlers.map((x) => x.rec.id).sort(), 'Clean Up changes the crawlers that spent actions').toEqual(
      [...spentIds].sort(),
    );
    for (const [i, ev] of clean.events.entries()) {
      for (const cid of spentIds) {
        const x = recOf(ev, cid);
        expect(x, `socket ${i}: crawler ${cid} in the Clean Up event`).toBeTruthy();
        expect(x.rec.state.actions, 'actions back to 2').toBe(2);
        expect(x.ver).toBe(clean.ack.version);
      }
    }
    for (const cid of t.ids) {
      const s = await storedRec(t.p.partyId, cid);
      expect(s.rec.state.actions, `${cid}: 2 actions after Clean Up`).toBe(2);
      if (spentIds.includes(cid)) {
        expect(s.ver, 'Clean Up writes the record').toBe(clean.ack.version);
        expect(await undoCount(t.p.partyId, cid), 'one new undo step').toBe(Math.min(20, undo1[cid] + 1));
      } else {
        expect(s.ver, 'an unchanged crawler keeps its ver').toBeLessThan(clean.ack.version);
        expect(await undoCount(t.p.partyId, cid)).toBe(undo1[cid]);
      }
    }
    playerSees(clean.events[2], cev.fight, 'Clean Up event');

    // ---- 5 -> 1: round 2
    const r2 = await applied(t.gc, step(), t.all);
    expect([r2.events[0].fight.round, r2.events[0].fight.step]).toEqual([2, 1]);

    // ---- damage mob A from Dana's damage entry
    const a0 = mobOf(r2.events[0].fight, 'A');
    const want = DCCLibrary.damageMob(a0, hit.total, '');
    const dmg = await applied(t.gc, fightOp('mobDamage', { letter: 'A', cid: t.dana, logId: hit.id }), t.all);
    expect(dmg.ack.result).toMatchObject({ slots: want.slots, down: want.mob.slotsLost >= a0.slots });
    expect(dmg.ack.result.working).toEqual(want.working);
    const a1 = mobOf(dmg.events[0].fight, 'A');
    expect(a1.slotsLost).toBe(want.mob.slotsLost);
    expect(dmg.events[0].fight.applied).toContain(hit.id);
    expect(dmg.events[1].fight).toEqual(dmg.events[0].fight);
    playerSees(dmg.events[2], dmg.events[0].fight, 'mobDamage event');
    expect(dmg.events[0].crawlers, 'a hit on a mob changes no crawler').toEqual([]);
    gmShape(dmg.events[0].fight, 'mobDamage event');
    expect(await storedGmFight(t.p.partyId)).toEqual(dmg.events[0].fight);
    // the same entry cannot be applied twice
    const again = await t.gc.op(fightOp('mobDamage', { letter: 'B', cid: t.dana, logId: hit.id }));
    expect(again).toMatchObject({ type: 'rejected', code: 'invalid' });

    // ---- snapshots by role
    const gs = await t.gc.resync();
    psnap = await t.pc.resync();
    expect(gs.fight).toEqual(dmg.events[0].fight);
    playerSees(psnap, gs.fight, 'player snapshot');

    // ---- fightEnd
    const end = await applied(t.gc, fightOp('fightEnd', {}), t.all);
    expect(end.ack.result).toMatchObject({ rounds: expect.any(Number) });
    expect(Array.isArray(end.ack.result.defeated)).toBe(true);
    for (const ev of end.events) {
      expect(ev, 'the end event carries fight: null').toHaveProperty('fight', null);
      expect(ev.crawlers.map((x) => x.rec.id).sort()).toEqual([...t.ids].sort());
      for (const x of ev.crawlers) expect(x.rec.state.inCombat).toBe(false);
    }
    expect(await fightRow(t.p.partyId), 'the meta row fight is deleted at the end').toBeUndefined();
    expect((await t.gc.resync()).fight).toBeNull();
    expect((await t.pc.resync()).fight).toBeNull();
    t.done();
  });

  test('M2-AC3 the fight survives an object restart: snapshots unchanged, undo and steps carry on', async () => {
    const t = await table();
    await applied(t.gc, fightOp('fightStart', startFields({ floor: 2 })), t.all);
    await applied(t.gc, step(), t.all);
    const dmg = await applied(t.gc, fightOp('mobDamage', { letter: 'C', amount: 2, damageType: 'Acid' }), t.all);
    const beforeFight = dmg.events[0].fight;
    expect(mobOf(beforeFight, 'C').slotsLost).toBeGreaterThan(0);
    const gBefore = await t.gc.resync();
    const pBefore = await t.pc.resync();
    t.done();
    await sleep(20);

    await evictDurableObject(stubOf(t.p.partyId), { webSockets: 'close' });

    const g = await connect(t.p.partyId, t.p.gm);
    const pl = await connect(t.p.partyId, t.player);
    expect(g.snap).toEqual(gBefore);
    expect(pl.snap).toEqual(pBefore);
    expect(g.snap.fight).toEqual(beforeFight);
    expect(beforeFight.undoDepth, 'a step and a hit: two undo steps').toBe(2);
    playerSees(pl.snap, beforeFight, 'player snapshot after restart');
    // the undo stack was kept: undo the damage, then the step
    const u1 = await applied(g.c, fightOp('fightUndo', {}), [g.c, pl.c]);
    expect(mobOf(u1.events[0].fight, 'C').slotsLost).toBe(0);
    expect(u1.events[0].fight.step).toBe(2);
    const u2 = await applied(g.c, fightOp('fightUndo', {}), [g.c, pl.c]);
    expect(u2.events[0].fight.step).toBe(1);
    expect(u2.ack.version).toBe(gBefore.version + 2);
    expect(u2.events[0].fight.undoDepth, 'two undone, none left').toBe(0);
    expect(await storedGmFight(t.p.partyId)).toEqual(u2.events[0].fight);
    closeAll(g.c, pl.c);
  });
});

// ================================================================ AC4
describe('M2-AC4 players see less', () => {
  test('M2-AC4 a player’s snapshot and events carry only playerView; the GM’s carry the whole fight', async () => {
    const t = await table();
    const all = t.all;
    const ops = [
      fightOp('fightStart', startFields()),
      fightOp('mobEdit', { letter: 'A', field: 'note', value: 'Hidden plan for the GM' }),
      fightOp('mobDeclare', { letter: 'A', attack: 1, targets: [t.marcus], note: 'Aimed at the tall one' }),
      fightOp('mobRoll', { letter: 'A', index: 0 }),
      fightOp('mobDamage', { letter: 'C', amount: 3, damageType: 'Acid' }),
      fightOp('mobDamage', { letter: 'B', amount: 5, damageType: 'Cold', mode: 'vuln' }),
      fightOp('mobHeal', { letter: 'B', slots: 1 }),
      fightOp('mobAdd', { monster: clone(BRASS_DRONE), count: 1 }),
      step(),
    ];
    const gmFights = [];
    for (const op of ops) {
      const r = await applied(t.gc, op, all);
      const [gev, g2ev, pev] = r.events;
      gmFights.push(gev.fight);
      expect(g2ev.fight, `${op.type}: both GM sockets get the whole fight`).toEqual(gev.fight);
      playerSees(pev, gev.fight, `${op.type} event`);
      gmShape(gev.fight, `${op.type} event`);
      expect(await storedGmFight(t.p.partyId), `${op.type}: the meta row holds the GM's fight`).toEqual(gev.fight);
    }
    const gm = gmFights[gmFights.length - 1];

    // the GM's fight is the whole fight
    const a = mobOf(gm, 'A');
    for (const k of ['slots', 'slotsLost', 'slotValue', 'dr', 'evade', 'stats', 'resist', 'vuln', 'immune', 'loot'])
      expect(a, `the GM's mob has ${k}`).toHaveProperty(k);
    expect(a.note).toBe('Hidden plan for the GM');
    expect(a.attacks[1].damage).toBe('2d4');
    expect(a.special).toEqual([{ name: 'Hum', text: 'It hums before it moves.' }]);
    expect(a.declared[0].rolled && Number.isInteger(a.declared[0].rolled.total)).toBe(true);
    expect(Array.isArray(gm.log) && gm.log.length > 0).toBe(true);
    expect(gm, 'the GM gets undoDepth, not the undo stack').not.toHaveProperty('undo');
    expect(gm.undoDepth, 'eight undoable ops after fightStart').toBe(ops.length - 1);
    expect(mobOf(gm, 'D').name).toBe('Brass Drone');

    // the player's view: bands, declarations against Marcus, nothing hidden
    const ps = await t.pc.resync();
    playerSees(ps, gm, 'player snapshot');
    const pa = ps.fight.mobs.find((m) => m.letter === 'A');
    expect(pa.declared[0]).toMatchObject({ name: 'Spark', hit: 9, type: 'Shock', shape: 'cone', targets: [t.marcus] });
    // Brass Drone: 6 slots of 1, no DR; 3 lost leaves half: `low` (1-50%)
    expect(ps.fight.mobs.find((m) => m.letter === 'C').band).toBe('low');

    // nothing secret anywhere in any frame the player received (whole frame text)
    const playerText = JSON.stringify(t.pc.all);
    const secrets = [...SECRET_TEXT, 'Hidden plan for the GM', 'Aimed at the tall one'];
    for (const s of secrets) expect(playerText.includes(s), `player frames contain "${s}"`).toBe(false);
    for (const e of gm.log.filter((x) => x.kind === 'damage' || x.kind === 'roll')) {
      expect(playerText.includes(e.text), `player frames contain the fight log text "${e.text}"`).toBe(false);
    }
    // and in every player frame with a fight, the fight walk finds no hidden key
    for (const f of t.pc.all.filter((m) => m && typeof m === 'object' && m.fight)) {
      const found = [];
      const walk = (v, at) => {
        if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`));
        else if (v && typeof v === 'object')
          for (const k of Object.keys(v)) {
            if (HIDDEN_KEYS.includes(k)) found.push(`${at}.${k}`);
            walk(v[k], `${at}.${k}`);
          }
      };
      walk(f.fight, `${f.type}.fight`);
      expect(found).toEqual([]);
    }

    // the GM's snapshot is the whole fight
    expect((await t.gc.resync()).fight).toEqual(gm);
    t.done();
  });

  test('M2-AC4 a player who connects during a fight gets playerView in the first snapshot', async () => {
    const t = await table();
    const r = await applied(t.gc, fightOp('fightStart', startFields()), t.all);
    const u = await upgrade(t.p.partyId, t.player);
    expect(u.status).toBe(101);
    const snap = await u.client.next('snapshot', 'snapshot on connect');
    playerSees(snap, r.events[0].fight, 'connect snapshot');
    const g = await connect(t.p.partyId, t.p.gm);
    expect(g.snap.fight).toEqual(r.events[0].fight);
    closeAll(u.client, g.c);
    t.done();
  });
});

// ================================================================ AC5
/** Connect, retrying while closed sockets are still being let go (the 20-connection cap). */
async function connectRetry(partyId, cookie) {
  for (let i = 0; i < 50; i++) {
    const u = await upgrade(partyId, cookie);
    if (u.status === 101) return { c: u.client, snap: await u.client.next('snapshot', 'snapshot') };
    expect(u.status, u.text).toBe(429);
    await sleep(50);
  }
  throw new Error('could not reconnect: the connection cap never freed');
}

describe('M2-AC5 Clean Up and the undo table', () => {
  test('M2-AC5 25 rounds of Clean Up leave at most 20 undo rows per crawler; every record written', async () => {
    // Each round every crawler spends an action at step 4 (a stat roll), so each Clean Up changes all three.
    const p = await createParty();
    let { c, snap } = await connectRetry(p.partyId, p.gm);
    const ids = snap.crawlers.map((x) => x.rec.id);
    const vers = Object.fromEntries(snap.crawlers.map((x) => [x.rec.id, x.ver]));
    let sent = 0;
    const send = async (op) => {
      if (sent > 0 && sent % 20 === 0) {
        c.close();
        ({ c, snap } = await connectRetry(p.partyId, p.gm));
      }
      sent++;
      const ack = await c.op(op);
      expect(ack.type, `${op.type} #${sent}: ${JSON.stringify(ack)}`).toBe('ack');
      const ev = await c.next((m) => m.type === 'event' && m.version === ack.version, `event ${ack.version}`);
      for (const x of ev.crawlers) vers[x.rec.id] = x.ver;
      return { ack, ev };
    };
    const statRoll = { kind: 'stat', name: 'DEX', untrained: false, adv: false, dis: false, mod: 0, target: null };
    const roll = (cid) => ({
      opId: `roll-${cid.slice(-4)}-${sent}-m2`,
      type: 'roll',
      cid,
      base: vers[cid],
      ...statRoll,
    });
    await send(fightOp('fightStart', startFields()));
    let cleanUps = 0;
    for (let round = 1; round <= 25; round++) {
      for (let s = 1; s <= 5; s++) {
        const { ack, ev } = await send(step());
        if (ev.fight.step === 4) for (const cid of ids) await send(roll(cid));
        if (ev.fight.step === 5) {
          cleanUps++;
          expect(ev.crawlers.map((x) => x.rec.id).sort()).toEqual([...ids].sort());
          for (const x of ev.crawlers) {
            expect(x.ver).toBe(ack.version);
            expect(x.rec.state.actions).toBe(2);
          }
          expect(ev.fight.round).toBe(round);
        }
      }
    }
    expect(cleanUps).toBe(25);
    const final = await c.resync();
    expect([final.fight.round, final.fight.step]).toEqual([26, 1]);
    gmShape(final.fight, 'final snapshot');
    expect(final.fight.undoDepth, 'the fight undo stack keeps 20').toBe(20);
    for (const cid of ids) {
      expect(await undoCount(p.partyId, cid), `undo rows for ${cid}`).toBe(20);
      const s = await storedRec(p.partyId, cid);
      expect(s.ver).toBe(recOf(final, cid).ver);
      expect(s.rec).toEqual(recOf(final, cid).rec);
    }
    expect(await storedGmFight(p.partyId)).toEqual(final.fight);
    c.close();
  }, 120000);
});

// ================================================================ the fight row's size (review-M2 L1)
const FIGHT_CAP = 1.5 * 1024 * 1024; // SPEC M object.js: "a fight over 1.5 MiB drops its oldest undo steps"
const bytesOf = (v) => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v)).length;
/**
 * A valid invented monster just under the 16 KiB a monster in an op may be (M2-R5): eight special rules of 500
 * three-byte characters, long names and texts, then loot trimmed until the JSON text fits.
 */
function hugeMonster() {
  const m = clone(TEST_MOB);
  const wide = (tag, n) => `${tag}${'€'.repeat(n)}`.slice(0, n);
  m.name = wide('Huge Mob ', 60);
  m.where = wide('Vault ', 40);
  m.move.note = wide('grinds ', 40);
  m.special = Array.from({ length: 8 }, (_, i) => ({ name: wide(`Rule ${i} `, 60), text: wide(`${i}:`, 500) }));
  m.loot = wide('Loot ', 500);
  while (bytesOf(m) > 16 * 1024 - 64) m.loot = m.loot.slice(0, -1);
  return m;
}

describe('M2 the fight row stays under its size limit (review-M2 L1)', () => {
  test('M2 40 mobs of a near-16 KiB monster: every op applies (never cap), the row stays under 1.5 MiB, undo steps drop', async () => {
    const monster = hugeMonster();
    const size = bytesOf(monster);
    expect(size, 'the monster is near 16 KiB').toBeGreaterThan(15 * 1024);
    expect(size).toBeLessThanOrEqual(16 * 1024);
    expect(DCCLibrary.validateMonster(clone(monster)).ok, 'the monster is a valid library record').toBe(true);

    const p = await createParty();
    let { c, snap } = await connectRetry(p.partyId, p.gm);
    const ids = snap.crawlers.map((x) => x.rec.id);
    let sent = 0;
    const fresh = async () => {
      if (sent > 0 && sent % 18 === 0) {
        c.close();
        ({ c, snap } = await connectRetry(p.partyId, p.gm));
      }
      sent++;
    };
    const rowBytes = async () =>
      (await sql(p.partyId, "SELECT length(CAST(v AS BLOB)) AS n FROM meta WHERE k = 'fight'"))[0].n;

    // ---- a refused op is not kept for dedupe: fightUndo with no fight is refused, and the same opId is evaluated
    //      again later (F3 lead decision: only applied ops are kept for opId dedupe)
    const undoOp = fightOp('fightUndo', {});
    await fresh();
    expect(await c.op(undoOp)).toMatchObject({ type: 'rejected', code: 'invalid' });

    await fresh();
    const startAck = await c.op(
      fightOp('fightStart', {
        name: 'Vault of Huge Mobs',
        floor: 1,
        surprise: 'none',
        entries: [
          { monster: clone(monster), count: 20 },
          { monster: clone(monster), count: 20 },
        ],
      }),
    );
    expect(startAck.type, JSON.stringify(startAck).slice(0, 300)).toBe('ack');
    let ev = await c.next((m) => m.type === 'event' && m.version === startAck.version, 'the fightStart event');
    const letters = ev.fight.mobs.map((m) => m.letter);
    expect(letters.length).toBe(40);
    expect(ev.fight.undoDepth).toBe(0);
    const startBytes = await rowBytes();
    expect(startBytes, 'the stored fight starts large').toBeGreaterThan(40 * 15 * 1024);

    let pushes = 0; // undoable fight ops applied
    let dropped = false;
    const send = async (op) => {
      await fresh();
      const ack = await c.op(op);
      expect(ack.type, `${op.type} #${sent}: ${JSON.stringify(ack).slice(0, 300)}`).toBe('ack');
      ev = await c.next((m) => m.type === 'event' && m.version === ack.version, `event ${ack.version} (${op.type})`);
      if (op.type !== 'fightUndo') pushes++;
      gmShape(ev.fight, `${op.type} #${sent}`);
      const row = await fightRow(p.partyId);
      const n = await rowBytes();
      expect(n, `${op.type} #${sent}: the stored fight is within 1.5 MiB`).toBeLessThanOrEqual(FIGHT_CAP);
      expect(n).toBeLessThan(2 * 1000 * 1000);
      expect(gmFrameOf(row), `${op.type} #${sent}: the row minus undo, plus undoDepth, is the GM's fight`).toEqual(
        ev.fight,
      );
      return { ack, row, n };
    };

    // the refused opId, resent now there is something to undo, is evaluated again: it applies (no dup)
    await send(fightOp('mobEdit', { letter: 'A', field: 'evade', value: 30 }));
    const again = await send(undoOp);
    expect(again.ack.dup, 'a refused op was not remembered').toBeFalsy();
    expect(ev.fight.undoDepth).toBe(0);
    expect(ev.fight.mobs[0].evade).not.toBe(30);
    // and now that it applied, a third send is a dup with the stored outcome
    await fresh();
    const dup = await c.op(undoOp);
    expect(dup).toMatchObject({ type: 'ack', dup: true, version: again.ack.version });
    pushes = 0;

    // ---- fill every mob's note (200 three-byte chars) and declaration note (120), then keep editing
    const ops = [];
    for (const [i, letter] of letters.entries())
      ops.push(fightOp('mobEdit', { letter, field: 'note', value: `${letter}${i}:${'¤'.repeat(200)}`.slice(0, 200) }));
    for (const [i, letter] of letters.entries())
      ops.push(
        fightOp('mobDeclare', {
          letter,
          attack: i % 2,
          targets: ids,
          note: `${letter}${i}:${'§'.repeat(120)}`.slice(0, 120),
        }),
      );
    for (let k = 0; k < 30; k++)
      ops.push(fightOp('mobEdit', { letter: letters[k % 40], field: 'evade', value: 10 + (k % 50) }));
    let minDepth = 20;
    for (const op of ops) {
      const { row, n } = await send(op);
      const depth = ev.fight.undoDepth;
      expect(depth, 'at most one step per undoable op, at most 20').toBeLessThanOrEqual(Math.min(20, pushes));
      if (depth < Math.min(20, pushes)) {
        // steps were dropped only because the next older one did not fit: older steps are no larger than the
        // largest kept one here (notes only accumulate), so the row plus that step would pass the limit
        dropped = true;
        const largest = Math.max(0, ...row.undo.map((s) => bytesOf(s)));
        expect(n + largest + 1, `${op.type} #${sent}: undo steps dropped while one more would fit`).toBeGreaterThan(
          FIGHT_CAP,
        );
      }
      if (pushes >= 20) minDepth = Math.min(minDepth, depth);
    }
    expect(dropped, 'the fight grew past the limit and its oldest undo steps were dropped').toBe(true);
    expect(minDepth, 'undoDepth fell below 20').toBeLessThan(20);
    expect(ev.fight.undoDepth).toBeGreaterThan(0);

    // the GM can still undo what is left, and the fight keeps going after it
    const depth = ev.fight.undoDepth;
    await send(fightOp('fightUndo', {}));
    expect(ev.fight.undoDepth).toBe(depth - 1);
    await send(fightOp('mobHeal', { letter: 'B', slots: 1 }));
    await fresh();
    const end = await c.op(fightOp('fightEnd', {}));
    expect(end.type).toBe('ack');
    expect(await fightRow(p.partyId)).toBeUndefined();
    c.close();
  }, 300000);
});
