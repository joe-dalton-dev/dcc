// SPEC K1-AC7 (party server part): over the party WebSocket, the GM applies itemAdd, equip, itemGive and levelUp;
// each gets an ack, every open socket gets the event, and the snapshot after a reconnect carries the kit (Dana's
// equipped Tin Visor with its numbers, Marcus's given Brass Ladle, both levels). A player is refused levelUp and
// lootRoll (forbidden) and may manage only their own crawler's gear. Item names are invented for the tests.
// Reading: the ack's `result` carries the reducer result ({ itemId } for itemAdd; { levels, level } for levelUp).
// Runs in the Workers runtime (vitest project `demo`); needs `node build.mjs` first.
import { describe, expect, test } from 'vitest';
import { newOpId } from '../support/f3-readings.mjs';
import { closeAll, connect, createParty, crawlerByName, join, needExports, pop, recOf, sleep } from './helpers.mjs';

const VISOR = {
  v: 1,
  name: 'Tin Visor',
  kind: 'armour',
  tier: 'silver',
  slot: 'head',
  dr: 1,
  benefits: [{ kind: 'stat', stat: 'CON', x: 2, when: 'equipped' }],
};
const LADLE = { v: 1, name: 'Brass Ladle', kind: 'gear', tier: 'bronze' };

/** A K crawler op (helpers.cop only knows the F op types). */
function kop(snap, type, cid, fields = {}) {
  const entry = snap.crawlers.find((x) => x.rec.id === cid);
  return { opId: newOpId(type.slice(0, 6)), type, cid, base: entry ? entry.ver : 0, ...fields };
}
const kitItem = (snap, cid, name) => recOf(snap, cid).rec.kit.items.find((e) => e.item.name === name);

describe('K1-AC7 kit over the party WebSocket', () => {
  test('K1-AC7 itemAdd, equip, itemGive and levelUp apply over the socket; the snapshot after reconnect carries the kit', async () => {
    needExports();
    const p = await createParty();
    let g = await connect(p.partyId, p.gm);
    const dana = crawlerByName(g.snap, 'Dana').rec.id;
    const marcus = crawlerByName(g.snap, 'Marcus').rec.id;
    const d0 = recOf(g.snap, dana).rec;
    const lv0 = { dana: d0.state.level, marcus: recOf(g.snap, marcus).rec.state.level };

    let snap = g.snap;
    let a = await g.c.op(kop(snap, 'itemAdd', dana, { item: VISOR }));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    const visorId = a.result.itemId;
    expect(visorId).toMatch(/^k[a-z0-9-]{1,30}$/);

    snap = await g.c.resync();
    a = await g.c.op(kop(snap, 'equip', dana, { itemId: visorId, slot: 'head' }));
    expect(a.type, JSON.stringify(a)).toBe('ack');

    snap = await g.c.resync();
    a = await g.c.op(kop(snap, 'itemAdd', dana, { item: LADLE, qty: 3, note: 'dented' }));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    const ladleId = a.result.itemId;

    snap = await g.c.resync();
    g.c.drain();
    a = await g.c.op(kop(snap, 'itemGive', dana, { itemId: ladleId, to: marcus, qty: 2 }));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    const ev = await g.c.next((m) => m && m.type === 'event' && m.version === a.version, 'the itemGive event');
    expect(ev.crawlers.map((x) => x.rec.id).sort()).toEqual([dana, marcus].sort());
    for (const x of ev.crawlers) expect(x.ver).toBe(a.version);

    a = await g.c.op(pop('levelUp', { cids: [dana, marcus], reason: 'quest', n: 2 }));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    expect(a.result.level[dana]).toBe(lv0.dana + 2);

    const before = await g.c.resync();
    closeAll(g.c);
    await sleep(20);

    g = await connect(p.partyId, p.gm);
    expect(g.snap).toEqual(before);
    const dr = recOf(g.snap, dana).rec;
    const visor = kitItem(g.snap, dana, 'Tin Visor');
    expect(visor.at).toBe('head');
    expect(visor.applied.stats.CON).toBe(2);
    expect(dr.stats.CON.enh).toBe(d0.stats.CON.enh + 2);
    expect(dr.state.dr).toBe(d0.state.dr + 1);
    expect(kitItem(g.snap, dana, 'Brass Ladle').qty).toBe(1);
    const given = kitItem(g.snap, marcus, 'Brass Ladle');
    expect(given.qty).toBe(2);
    expect(given.at).toBe('pack');
    expect(dr.state.level).toBe(lv0.dana + 2);
    expect(recOf(g.snap, marcus).rec.state.level).toBe(lv0.marcus + 2);
    closeAll(g.c);
  });

  test('K1-AC7 a player manages only their own crawler gear and is refused levelUp and lootRoll', async () => {
    needExports();
    const p = await createParty();
    const player = await join(p);
    const g = await connect(p.partyId, p.gm);
    const pl = await connect(p.partyId, player);
    const dana = crawlerByName(g.snap, 'Dana').rec.id;
    const marcus = crawlerByName(g.snap, 'Marcus').rec.id;
    expect((await pl.c.op(pop('claim', { cid: marcus }))).type).toBe('ack');
    let snap = await pl.c.resync();
    let a = await pl.c.op(kop(snap, 'itemAdd', marcus, { item: LADLE }));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    a = await pl.c.op(kop(snap, 'itemAdd', dana, { item: LADLE }));
    expect(a).toMatchObject({ type: 'rejected', code: 'forbidden' });
    a = await pl.c.op(pop('levelUp', { cids: [marcus], reason: 'hours' }));
    expect(a).toMatchObject({ type: 'rejected', code: 'forbidden' });
    snap = await pl.c.resync();
    const table = { v: 1, name: 'Junk Drawer', tier: '', entries: [{ text: 'A bent fork', weight: 1 }] };
    a = await pl.c.op(kop(snap, 'lootRoll', marcus, { table }));
    expect(a).toMatchObject({ type: 'rejected', code: 'forbidden' });
    a = await g.c.op(kop(snap, 'lootRoll', marcus, { table }));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    expect(a.result.pick.text).toBe('A bent fork');
    const after = await pl.c.resync();
    expect(kitItem(after, marcus, 'A bent fork')).toBeTruthy();
    closeAll(g.c, pl.c);
  });
});

// Review-K1 lead decision 5 (gifts; replaces the K1-build paired undo): only the giver gets an undo step, stored as
// { rec, pair } and read back after a reconnect. The giving player's undo restores the giver and takes the item back
// out of the receiver's kit; the receiving player's own undo stays theirs after a gift.
// Reading: when the receiving player undoes their own change made before a gift, what happens to the gifted item is
// not pinned (that undo step is a snapshot from before the gift); only the undone change (gold) is checked.
describe('K1 review decision 5: gift undo over the party WebSocket', () => {
  test('K1-RK5 a gift is undone by the giver after a reconnect; the receiver can still undo their own change', async () => {
    needExports();
    const p = await createParty();
    const giver = await join(p);
    const getter = await join(p);
    let g = await connect(p.partyId, p.gm);
    let a1 = await connect(p.partyId, giver);
    let b1 = await connect(p.partyId, getter);
    const dana = crawlerByName(g.snap, 'Dana').rec.id;
    const marcus = crawlerByName(g.snap, 'Marcus').rec.id;
    expect((await a1.c.op(pop('claim', { cid: dana }))).type).toBe('ack');
    expect((await b1.c.op(pop('claim', { cid: marcus }))).type).toBe('ack');

    let snap = await b1.c.resync();
    const gold0 = recOf(snap, marcus).rec.kit.gold;
    let a = await b1.c.op(kop(snap, 'wealth', marcus, { field: 'gold', delta: 5 }));
    expect(a.type, JSON.stringify(a)).toBe('ack');

    snap = await a1.c.resync();
    a = await a1.c.op(kop(snap, 'itemAdd', dana, { item: LADLE, qty: 3 }));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    const ladleId = a.result.itemId;
    snap = await a1.c.resync();
    a = await a1.c.op(kop(snap, 'itemGive', dana, { itemId: ladleId, to: marcus, qty: 2 }));
    expect(a.type, JSON.stringify(a)).toBe('ack');

    closeAll(g.c, a1.c, b1.c);
    await sleep(20);
    g = await connect(p.partyId, p.gm);
    a1 = await connect(p.partyId, giver);
    b1 = await connect(p.partyId, getter);
    expect(kitItem(a1.snap, marcus, 'Brass Ladle').qty).toBe(2);
    expect(kitItem(a1.snap, dana, 'Brass Ladle').qty).toBe(1);

    // The giving player undoes the gift: Dana has all 3 back, Marcus no longer has the ladles, his gold stays
    a = await a1.c.op(kop(a1.snap, 'undo', dana));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    snap = await a1.c.resync();
    expect(kitItem(snap, dana, 'Brass Ladle').qty).toBe(3);
    expect(kitItem(snap, marcus, 'Brass Ladle')).toBeUndefined();
    expect(recOf(snap, marcus).rec.kit.gold).toBe(gold0 + 5);

    // A second gift; the receiving player's own earlier change (+5 gold) is still theirs to undo
    a = await a1.c.op(kop(snap, 'itemGive', dana, { itemId: ladleId, to: marcus, qty: 1 }));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    snap = await b1.c.resync();
    expect(kitItem(snap, marcus, 'Brass Ladle').qty).toBe(1);
    a = await b1.c.op(kop(snap, 'undo', marcus));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    snap = await b1.c.resync();
    expect(recOf(snap, marcus).rec.kit.gold).toBe(gold0);
    closeAll(g.c, a1.c, b1.c);
  });
});
