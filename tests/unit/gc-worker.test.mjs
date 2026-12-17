// SPEC GC "The game clock", Worker side: the op frames (src/worker/schema.js) and who may send them
// (src/worker/party/authz.js). Only the DM moves the clock; a crawler's owner (or the DM) starts and stops its rest.
// Run: node --test tests/unit/gc-worker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOp } from '../../src/worker/schema.js';
import { authorize } from '../../src/worker/party/authz.js';

const OPID = 'gcop-12345678';
const ok = (o) => assert.equal(parseOp({ opId: OPID, ...o }).ok, true, JSON.stringify(o));
const bad = (o) => assert.equal(parseOp({ opId: OPID, ...o }).ok, false, JSON.stringify(o));

test('GC-AC2 schema: clockMove takes by or to (not both, not neither), why and how from their lists', () => {
  ok({ type: 'clockMove', by: 600 });
  ok({ type: 'clockMove', by: -3600, how: 'undo' });
  ok({ type: 'clockMove', by: 7200, why: 'short' });
  ok({ type: 'clockMove', to: 0, why: 'set', how: 'flash' });
  bad({ type: 'clockMove' });
  bad({ type: 'clockMove', by: 1, to: 1 });
  bad({ type: 'clockMove', by: 108001 });
  bad({ type: 'clockMove', to: 30 * 108000 + 1 });
  bad({ type: 'clockMove', by: 1, why: 'nap' });
  bad({ type: 'clockMove', by: 1, how: 'maybe' });
  bad({ type: 'clockMove', by: 1, extra: 1 });
  ok({ type: 'clockFlash', on: true });
  bad({ type: 'clockFlash', on: 'yes' });
  ok({ type: 'clockDays', days: 6 });
  bad({ type: 'clockDays', days: 0 });
  bad({ type: 'clockDays', days: 31 });
});

test('GC-AC4 schema: restStart and restStop are crawler ops (cid and base)', () => {
  ok({ type: 'restStart', cid: 'ca', base: 0, kind: 'short' });
  ok({ type: 'restStart', cid: 'ca', base: 3, kind: 'long', away: true });
  bad({ type: 'restStart', cid: 'ca', base: 0, kind: 'hour' });
  bad({ type: 'restStart', cid: 'ca', base: 0, kind: 'long', away: false });
  bad({ type: 'restStart', kind: 'short' });
  ok({ type: 'restStop', cid: 'ca', base: 0 });
  bad({ type: 'restStop', cid: 'ca', base: 0, kind: 'short' });
});

test('GC-AC2 GC-AC4 authz: the DM alone moves the clock; rests are the owner’s and the DM’s', () => {
  const view = {
    crawlers: [
      { rec: { id: 'ca' }, owner: 'seat-p' },
      { rec: { id: 'cb' }, owner: '' },
    ],
  };
  const gm = { role: 'gm', seat: 'seat-gm' };
  const pl = { role: 'player', seat: 'seat-p' };
  for (const type of ['clockMove', 'clockFlash', 'clockDays']) {
    assert.deepEqual(authorize(gm, { type }, view), { ok: true });
    assert.deepEqual(authorize(pl, { type }, view), { ok: false, code: 'forbidden' });
  }
  for (const type of ['restStart', 'restStop']) {
    assert.deepEqual(authorize(pl, { type, cid: 'ca' }, view), { ok: true });
    assert.deepEqual(authorize(pl, { type, cid: 'cb' }, view), { ok: false, code: 'forbidden' });
    assert.deepEqual(authorize(gm, { type, cid: 'cb' }, view), { ok: true });
  }
});
