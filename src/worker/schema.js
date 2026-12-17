// Every client message and request body is checked here (spec F3-AC12), with zod strict objects: unknown keys,
// wrong types and out-of-range values are refused. Size is checked before JSON.parse (F3-AC14). The ranges are the
// op table's (spec F "Message protocol"); ranges the op table leaves to the reducer ("range-checked per field" for
// edit, skill and log names) are checked again by DCCActions.applyOp on the stored record.
// Each parser returns { ok: true, value } or { ok: false, code: 'invalid' | 'too_big' } and never throws.
import { z } from 'zod';

export const MAX_MESSAGE_BYTES = 128 * 1024; // client frames (spec F "Caps")
export const MAX_BODY_BYTES = 4 * 1024; // request bodies (spec F "HTTP routes")
const MAX_DCC5 = 20000;
const MAX_DCT1 = 60000;
const MAX_MONSTER_BYTES = 16 * 1024; // one monster record inside fightStart or mobAdd (spec M "Interfaces")
const MAX_RECORD_BYTES = 16 * 1024; // an item or loot table carried by a K op (spec K "Interfaces")
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const invalid = { ok: false, code: 'invalid' };
const tooBig = { ok: false, code: 'too_big' };

// ---------------------------------------------------------------- field types
const int = (lo, hi) => z.number().int().min(lo).max(hi);
const bool = z.boolean();
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/); // crawler ids and log ids
const name = z.string().max(60);
const opId = z.string().regex(/^[A-Za-z0-9_-]{8,40}$/);
const degree = z.enum(['crit', 'amazing', 'success', 'near', 'fail', 'major', 'critfail']);
const mode = z.enum(['normal', 'resist', 'vuln', 'immune']);
const amount = int(0, 9999);
const dr = int(0, 99);
const d20 = z.strictObject({ d20: z.array(int(1, 20)).min(1).max(2) });
const dice = z.array(int(0, 999)).max(20);
const email = z.string().min(3).max(254);
const code = z.string().refine((c) => {
  const t = c.trim();
  return (t.startsWith('DCC5.') && c.length <= MAX_DCC5) || (t.startsWith('DCT1.') && c.length <= MAX_DCT1);
});

// ---------------------------------------------------------------- fight fields (spec M "Fight ops")
// A monster record travels inside the op (the Party object has no D1): here only an object of at most 16 KiB of
// JSON, passed on as is; the reducer checks its content with DCCLibrary.validateMonster. Prototype keys at any depth
// are already refused by parseJson.
function jsonBytes(v) {
  try {
    return new TextEncoder().encode(JSON.stringify(v)).length;
  } catch {
    return Infinity; // a cycle or a BigInt: not JSON (only parseOp's callers could pass one)
  }
}
const monster = z.custom(
  (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && jsonBytes(v) <= MAX_MONSTER_BYTES,
);
const letter = z.string().regex(/^[A-Z]{1,2}$/);
const count = int(1, 20);
const MOB_EDIT = {
  slotsLost: int(0, 40),
  evade: int(0, 99),
  dr: int(0, 99),
  actionsLeft: int(0, 99),
  note: z.string().max(200),
  down: bool,
};
// mobDamage: either a typed amount, or a crawler's damage entry (cid and logId together)
const oneSource = (o) =>
  o.amount !== undefined ? o.cid === undefined && o.logId === undefined : o.cid !== undefined && o.logId !== undefined;

// Workstream K: a library record travels inside the op as a plain object of at most 16 KiB of JSON; DCCLibrary
// checks its fields in the reducer.
const record = z
  .record(z.string(), z.unknown())
  .refine((o) => new TextEncoder().encode(JSON.stringify(o)).length <= MAX_RECORD_BYTES);
const itemId = z.string().regex(/^k[a-z0-9-]{1,30}$/);
const qty = int(1, 999);
const slot = z.enum([
  'head',
  'torso',
  'arms',
  'hands',
  'held1',
  'held2',
  'legs',
  'feet',
  'back',
  'face',
  'eyes',
  'ears',
  'neck',
  'cape',
  'wrist',
  'ring',
  'nipple',
  'piercing',
  'waist',
  'knees',
  'tail',
  'other',
]);

// ---------------------------------------------------------------- ops (the op table)
// Crawler ops carry cid and base; party ops are checked on meaning and carry neither (except the crawler they name).
const crawlerOp = (type, fields) =>
  z.strictObject({ opId, type: z.literal(type), cid: id, base: z.number().int().min(0), ...fields });
const partyOp = (type, fields) => z.strictObject({ opId, type: z.literal(type), ...fields });

const OP = z.discriminatedUnion('type', [
  crawlerOp('roll', {
    kind: z.enum(['skill', 'attack', 'spell', 'stat', 'evade']),
    name,
    untrained: bool.optional(),
    adv: bool.optional(),
    dis: bool.optional(),
    mod: int(-99, 99),
    target: int(0, 99).nullable(),
    typed: d20.optional(),
    show: bool.optional(),
  }),
  crawlerOp('degree', { logId: id, degree, pick: z.enum(['self', 'party', 'two', 'one']).optional() }),
  crawlerOp('damageTyped', { logId: id, typed: z.strictObject({ base: dice, rank: dice }) }),
  crawlerOp('reroll', { logId: id, typed: d20.optional() }),
  crawlerOp('evadeResult', { logId: id.optional(), degree, amount, area: bool, mode, dr: dr.optional() }),
  crawlerOp('damage', { amount, mode, dr: dr.optional() }),
  crawlerOp('heal', { slots: int(1, 10) }),
  crawlerOp('restoreMana', { amount: z.union([int(1, 999), z.literal('full')]) }),
  crawlerOp('rest', { kind: z.enum(['hour', 'short', 'long', 'day']) }),
  crawlerOp('dyingTick', {}),
  crawlerOp('round', { action: z.enum(['combatOn', 'combatOff', 'newRound', 'extraAction']) }),
  crawlerOp('adjust', { field: z.enum(['aiFavor', 'popularity']), delta: z.union([z.literal(1), z.literal(-1)]) }),
  crawlerOp('edit', {
    field: z.string().max(80),
    value: z.union([z.string().max(400), z.number().int().min(-999999).max(999999), bool]),
  }),
  crawlerOp('skillAdd', { name, stat: z.string().max(8), rank: int(0, 15) }),
  crawlerOp('skillRemove', { name }),
  crawlerOp('reminderAdd', { text: z.string().max(120), on: bool }),
  crawlerOp('reminderToggle', { index: int(0, 999), on: bool }),
  crawlerOp('reminderClear', { index: int(0, 999) }),
  crawlerOp('customWeapon', { name, die: z.string().max(8), stat: z.string().max(8), range: z.string().max(8) }),
  crawlerOp('undo', {}),
  // Gear, advancement and loot (spec K "Op types")
  crawlerOp('itemAdd', {
    item: record.optional(),
    code: z.string().max(8192).optional(),
    qty: qty.optional(),
    note: z.string().max(120).optional(),
  }),
  crawlerOp('itemEdit', { itemId, qty: qty.optional(), note: z.string().max(120).optional() }),
  crawlerOp('itemRemove', { itemId, qty: qty.optional() }),
  crawlerOp('itemGive', { itemId, to: id, qty: qty.optional() }),
  crawlerOp('equip', { itemId, slot }),
  crawlerOp('stow', { itemId, to: z.enum(['pack', 'hot']) }),
  crawlerOp('hotSpell', { name, on: bool }),
  crawlerOp('itemUse', { itemId }),
  // The player's Fight tab (spec W2-B AC1, AC4): act on 1 to 12 targets, no target twice; what each thing may target
  // and every rule cost is checked by the reducer on the stored records and fight
  crawlerOp('act', {
    what: z.enum(['attack', 'cast', 'item']),
    name: name.min(1).optional(),
    itemId: itemId.optional(),
    targets: z
      .array(
        z.discriminatedUnion('kind', [
          z.strictObject({ kind: z.literal('mob'), letter }),
          z.strictObject({ kind: z.literal('crawler'), id }),
        ]),
      )
      .min(1)
      .max(12)
      .refine((t) => new Set(t.map((g) => (g.kind === 'mob' ? 'm:' + g.letter : 'c:' + g.id))).size === t.length),
  }).refine((o) =>
    o.what === 'item' ? o.itemId !== undefined && o.name === undefined : o.name !== undefined && o.itemId === undefined,
  ),
  crawlerOp('junkPull', { name: z.string().trim().min(1).max(60) }),
  crawlerOp('wealth', { field: z.enum(['gold', 'junk']), delta: int(-999999999, 999999999) }),
  crawlerOp('advance', {
    when: z.enum(['session', 'floor']),
    learn: name.optional(),
    typed: z
      .record(name, int(1, 20))
      .refine((t) => Object.keys(t).length <= 100)
      .optional(),
  }),
  crawlerOp('lootRoll', { table: record, items: z.array(record).max(50).optional() }),
  partyOp('levelUp', {
    cids: z.array(id).min(1).max(12),
    reason: z.enum(['hours', 'quest', 'boss', 'kill', 'grind', 'other']),
    n: int(1, 15).optional(),
    adjust: int(-15, 15).optional(),
    d2: bool.optional(),
  }),
  // The party Floor (spec H8-AC1): the GM sets every crawler's Floor, the per-crawler edit's range
  partyOp('floorSet', { floor: int(1, 99) }),
  // The game clock (spec GC): the DM moves it by up to a day, or sets it (to: seconds since the floor began, at most
  // 30 days); `how` answers what to do with what the clock did when it goes back. The reducer checks the rest.
  partyOp('clockMove', {
    by: int(-108000, 108000).optional(),
    to: int(0, 30 * 108000).optional(),
    why: z.enum(['time', 'short', 'long', 'day', 'set']).optional(),
    how: z.enum(['undo', 'keep', 'flash']).optional(),
  }).refine((o) => (o.by === undefined) !== (o.to === undefined)),
  partyOp('clockFlash', { on: bool }),
  partyOp('clockDays', { days: int(1, 30) }),
  // A crawler's own rest (spec GC): its owner or the DM; away (the player leaves the game) is a long rest only
  crawlerOp('restStart', { kind: z.enum(['short', 'long', 'day']), away: z.literal(true).optional() }),
  crawlerOp('restStop', {}),
  // Spending a level (spec U6-AC3): the crawler's owner and the GM; the reducer refuses it at 0 unspent
  crawlerOp('levelSpend', {}),
  // `own` (spec U8-AC3): the importer's own crawler, one code and no `replace`; authz checks the rest
  partyOp('import', { codes: z.array(code).min(1).max(4), replace: id.optional(), own: z.literal(true).optional() }),
  partyOp('remove', { cid: id }),
  partyOp('release', { cid: id }),
  partyOp('claim', { cid: id }),
  partyOp('rename', { name: z.string().min(1).max(40) }),
  // Table only (spec H2-AC6): give a crawler to a member's email, or '' to unassign. `{ cid, base, email }` as the
  // spec writes it: `base` is required (the board's party store adds the crawler's ver) and a stale one is refused.
  // Membership is the object's check.
  partyOp('assign', { cid: id, base: z.number().int().min(0), email: z.union([z.literal(''), email]) }),
  // Fight ops (spec M): GM only, party ops; mobDamage's cid names the crawler whose damage entry is applied.
  partyOp('fightStart', {
    name: z.string().min(1).max(60),
    floor: int(1, 99),
    surprise: z.enum(['none', 'mobs', 'crawlers']).optional(),
    encounterId: z.string().max(64).optional(),
    entries: z
      .array(z.strictObject({ monster, count }))
      .min(1)
      .max(12)
      .refine((list) => list.reduce((n, e) => n + e.count, 0) <= 40),
  }),
  partyOp('fightStep', { to: z.literal('next') }),
  partyOp('fightEnd', {}),
  partyOp('fightUndo', {}),
  partyOp('mobAdd', { monster, count }),
  partyOp('mobDamage', {
    letter,
    amount: amount.optional(),
    cid: id.optional(),
    logId: id.optional(),
    damageType: z.string().max(40).optional(),
    mode: mode.optional(),
  }).refine(oneSource),
  partyOp('mobHeal', { letter, slots: int(1, 40) }),
  partyOp('mobEdit', {
    letter,
    field: z.enum(Object.keys(MOB_EDIT)),
    value: z.union([z.number(), z.string(), bool]),
  }).refine((o) => MOB_EDIT[o.field].safeParse(o.value).success),
  partyOp('mobDeclare', {
    letter,
    attack: int(-1, 99),
    targets: z.array(id).max(12).optional(),
    note: z.string().max(120).optional(),
  }),
  partyOp('mobRoll', { letter, index: int(0, 99), typed: z.array(int(1, 100)).min(1).max(20).optional() }),
  // Mob debuffs and Boss down (spec M4); the effect id and the custom text are checked again by DCCEffects.add
  partyOp('mobEffectAdd', {
    letter,
    effect: z.string().regex(/^[A-Za-z]{1,20}$/),
    rounds: int(1, 99).optional(),
    text: z.string().min(1).max(40).optional(),
  }),
  partyOp('mobEffectRemove', { letter, index: int(0, 29) }),
  partyOp('bossDone', { letter }),
  // Workstream P: debuffs, Clean Up and Popularity (ids and once-only rules checked again by the reducer)
  crawlerOp('effectAdd', {
    effect: z.string().regex(/^[A-Za-z]{1,20}$/),
    rounds: int(1, 99).optional(),
    text: z.string().max(40).optional(),
  }),
  crawlerOp('effectRemove', { index: int(0, 29) }),
  crawlerOp('cleanUp', {}),
  crawlerOp('popAward', {
    reason: z.enum(['weapon', 'charisma', 'entertaining', 'event']),
    note: z.string().max(60).optional(),
  }),
  crawlerOp('popLoss', {
    reasons: z
      .array(z.enum(['plainWeapon', 'lowCharisma', 'boring', 'earlyStairs', 'grinding']))
      .min(1)
      .max(5)
      .refine((r) => new Set(r).size === r.length),
  }),
]);

const FRAME = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('op'), op: OP }),
  z.strictObject({ type: z.literal('resync') }),
]);

const SESSION = z.strictObject({ kind: z.enum(['gm', 'join']), secret: z.string().min(1).max(128) });
// Table bodies (spec H "Interfaces"): a member's email (checked again by accounts.identity) and a new party's name.
const MEMBER = z.strictObject({ email });
// The party code join (spec J1-AC4): the code as typed, normalised by the Worker (src/worker/party-code.js).
const JOIN = z.strictObject({ code: z.string().max(20) });
const CREATE = z.strictObject({ name: z.string().trim().min(1).max(40).optional() });
// The library's PUT envelope (spec H3, H7-AC3: strict); `value` itself is checked by the store's DCCLibrary validator.
export const MAX_LIBRARY_BODY_BYTES = 16 * 1024;
const LIBRARY_PUT = z.strictObject({ version: z.number().int().min(1), value: z.unknown() });
// The characters routes (spec U4-AC2): bodies of at most 24 KiB; a code is a DCC5. code of at most 20,000 characters
// (its content is checked by the import op's own decoder, src/worker/characters.js), a party id 64 lowercase hex.
export const MAX_CHARACTER_BODY_BYTES = 24 * 1024;
const CHARACTER = z.strictObject({
  code: z
    .string()
    .max(MAX_DCC5)
    .refine((c) => c.trim().startsWith('DCC5.')),
});
const PLACING = z.strictObject({ partyId: z.string().regex(/^[0-9a-f]{64}$/) });

// ---------------------------------------------------------------- parsing
// JSON.parse keeps a "__proto__" key as an own property; any such key, at any depth, refuses the whole text.
function parseJson(text) {
  try {
    return {
      ok: true,
      value: JSON.parse(text, (key, value) => {
        if (BAD_KEYS.has(key)) throw new Error('key');
        return value;
      }),
    };
  } catch {
    return invalid;
  }
}

function check(schema, value) {
  const out = schema.safeParse(value);
  return out.success ? { ok: true, value: out.data } : invalid;
}

// Text of at most `max` UTF-8 bytes, parsed and checked; the byte count comes before JSON.parse.
function parseText(text, max, schema) {
  if (typeof text !== 'string') return invalid;
  if (text.length > max || new TextEncoder().encode(text).length > max) return tooBig;
  const json = parseJson(text);
  return json.ok ? check(schema, json.value) : json;
}

/** A WebSocket text frame: { type: 'op', op } or { type: 'resync' }. Binary frames are invalid. */
export function parseClientMessage(text) {
  return parseText(text, MAX_MESSAGE_BYTES, FRAME);
}

/** The session exchange body as text: { kind: 'gm' | 'join', secret }. */
export function parseSessionBody(body) {
  return parseText(body, MAX_BODY_BYTES, SESSION);
}

/** A table members body as text: { email }. */
export function parseMemberBody(body) {
  return parseText(body, MAX_BODY_BYTES, MEMBER);
}

/** A join-by-code body as text: { code } (a string of at most 20 characters). */
export function parseJoinBody(body) {
  return parseText(body, MAX_BODY_BYTES, JOIN);
}

/** A table party-creation body as text: { name? } (1 to 40 characters once trimmed). */
export function parseCreateBody(body) {
  return parseText(body, MAX_BODY_BYTES, CREATE);
}

/** A library PUT body as text (at most 16 KiB): { version, value }. */
export function parseLibraryPutBody(body) {
  return parseText(body, MAX_LIBRARY_BODY_BYTES, LIBRARY_PUT);
}

/** A character body as text (at most 24 KiB): { code } (a DCC5. code of at most 20,000 characters). */
export function parseCharacterBody(body) {
  return parseText(body, MAX_CHARACTER_BODY_BYTES, CHARACTER);
}

/** A character placing body as text: { partyId } (64 lowercase hex characters). */
export function parsePlacingBody(body) {
  return parseText(body, MAX_CHARACTER_BODY_BYTES, PLACING);
}

/** An op already parsed from JSON. */
export function parseOp(obj) {
  return check(OP, obj);
}
