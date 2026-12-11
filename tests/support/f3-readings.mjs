// SPEC F3 (party server): the test writer's readings where docs/SPEC.md leaves a shape open. Every F3 test
// (tests/unit/f3-*.test.mjs and tests/workers/*.test.mjs) takes these shapes from here, so if the lead pins a
// different one, this file is the one place to change. Each reading is listed in the F3 test report.
//
// R1  Client frames. The spec lists `op` (opId, type, cid, base, fields) and `resync`. An op's own `type` is the op
//     type, so the frame wraps it: { type: 'op', op: { opId, type, ... } } and { type: 'resync' }.
// R2  Server frames carry their kind in `type`: { type: 'snapshot' | 'event' | 'ack' | 'rejected', ... }, the other
//     fields as the spec lists them. A `rejected` for a frame whose opId can't be read has opId null or no opId.
// R3  Roles are 'gm' and 'player' (lead reading F2), in actors, X-DCC-Role, /me, session answers and `you.role`;
//     the cookie carries the letter g | p.
// R4  authorize(actor, op, view): actor = { role, seat, label }; view = the party state in DCCActions' shape
//     ({ version, crawlers: [{ rec, ver, owner }], logs, undo }), owner = the claiming seat or ''.
// R5  parseSessionBody(body) takes the request body as text (it can answer too_big, so it sees the bytes);
//     parseClientMessage(text) the frame text; parseOp(obj) an already parsed object.
// R6  Routes with no body (POST /api/parties, POST links/<gm|invite>, DELETE) are sent with Content-Type
//     application/json and no body.

import path from 'node:path';

export const ROLE = Object.freeze({ gm: 'gm', player: 'player' });
export const ROLE_LETTER = Object.freeze({ gm: 'g', player: 'p' });

export const opFrame = (op) => ({ type: 'op', op });
export const resyncFrame = () => ({ type: 'resync' });

/** A party state for authorize(): crawlers [{ id, owner, name? }]. */
export function view(crawlers, version = 7) {
  const s = { version, crawlers: [], logs: {}, undo: {} };
  for (const c of crawlers) {
    s.crawlers.push({ rec: { id: c.id, identity: { name: c.name || c.id } }, ver: c.ver ?? 3, owner: c.owner || '' });
    s.logs[c.id] = [];
    s.undo[c.id] = [];
  }
  return s;
}

// The op table (SPEC F "Message protocol"), word for word.
export const CRAWLER_OPS = Object.freeze([
  'roll',
  'degree',
  'damageTyped',
  'reroll',
  'evadeResult',
  'damage',
  'heal',
  'restoreMana',
  'rest',
  'dyingTick',
  'round',
  'adjust',
  'edit',
  'skillAdd',
  'skillRemove',
  'reminderAdd',
  'reminderToggle',
  'reminderClear',
  'customWeapon',
  'undo',
]);
export const PARTY_OPS = Object.freeze(['import', 'remove', 'release', 'claim', 'rename']);
export const OP_TYPES = Object.freeze([...CRAWLER_OPS, ...PARTY_OPS]);
export const REJECTED = Object.freeze([
  'stale',
  'forbidden',
  'invalid',
  'too_big',
  'rate',
  'cap',
  'taken',
  'mana',
  'dying',
  'not_found',
  'busy',
]);
export const DEGREE_IDS = Object.freeze(['crit', 'amazing', 'success', 'near', 'fail', 'major', 'critfail']);

/**
 * One well-formed example per op type, fields only (no opId, type, cid or base), from the op table and the lead
 * readings (F2: skillRemove by name; reroll may carry typed d20; import may carry replace; damageTyped's dice in
 * `typed: { base, rank }`).
 */
export const OP_FIELDS = Object.freeze({
  roll: { kind: 'skill', name: 'Survival', untrained: false, adv: false, dis: false, mod: 0, target: null },
  degree: { logId: 'l1-2-0', degree: 'success' },
  damageTyped: { logId: 'l1-2-0', typed: { base: [5], rank: [1] } },
  reroll: { logId: 'l1-2-0' },
  evadeResult: { logId: 'l1-2-0', degree: 'fail', amount: 4, area: false, mode: 'normal' },
  damage: { amount: 4, mode: 'normal' },
  heal: { slots: 1 },
  restoreMana: { amount: 2 },
  rest: { kind: 'hour' },
  dyingTick: {},
  round: { action: 'combatOn' },
  adjust: { field: 'popularity', delta: 1 },
  edit: { field: 'level', value: 2 },
  skillAdd: { name: 'Knitting', stat: 'DEX', rank: 1 },
  skillRemove: { name: 'Survival' },
  reminderAdd: { text: 'Held', on: false },
  reminderToggle: { index: 0, on: true },
  reminderClear: { index: 0 },
  customWeapon: { name: 'Tuba Swing', die: '1d6', stat: 'STR', range: 'Melee' },
  undo: {},
  import: { codes: ['DCC5.AAAA'] },
  remove: { cid: 'c1' },
  release: { cid: 'c1' },
  claim: { cid: 'c1' },
  rename: { name: 'Night Shift' },
});

let seq = 0;
/** A fresh opId: 8..40 characters of [A-Za-z0-9_-]. */
export const newOpId = (tag = 'op') => `${tag}-${String(++seq).padStart(6, '0')}-t`;

/** A whole op: opId, type, then cid and base for crawler ops, then the fields. */
export function makeOp(type, fields = OP_FIELDS[type], { cid = 'c1', base = 3, opId = newOpId() } = {}) {
  if (CRAWLER_OPS.includes(type)) return { opId, type, cid, base, ...fields };
  return { opId, type, ...fields };
}

/** Split a Set-Cookie value into its name, value and attributes (names lowercased). */
export function parseSetCookie(header) {
  const [pair, ...rest] = header.split(';').map((s) => s.trim());
  const i = pair.indexOf('=');
  const attrs = {};
  for (const a of rest) {
    if (!a) continue;
    const j = a.indexOf('=');
    attrs[(j < 0 ? a : a.slice(0, j)).toLowerCase()] = j < 0 ? true : a.slice(j + 1);
  }
  return { name: pair.slice(0, i), value: pair.slice(i + 1), attrs };
}

/**
 * URL of a Worker module (path relative to src/worker/). DCC_F3_WORKER_DIR points the unit tests at another copy
 * (as DCC_ACTIONS_PATH does for F2), so the tests can be checked against a reference before the build exists.
 */
export function workerModule(rel) {
  const dir = process.env.DCC_F3_WORKER_DIR;
  const base = dir
    ? new URL(`file://${path.resolve(process.cwd(), dir)}/`)
    : new URL('../../src/worker/', import.meta.url);
  return new URL(rel, base).href;
}
