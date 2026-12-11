// SPEC "Workstream M", slice M2 (the fight on the party server): shapes shared by tests/unit/m2-*.test.mjs and
// tests/workers/m2-fight.test.mjs. Plain data and pure functions only (no Node built-ins), so the Workers runtime can
// import it too. Written from the spec before the code; every monster is invented (the same records as
// tests/support/combat-fixtures.mjs, copied here because that file needs Node's require).
//
// Readings (each listed in the M2 test report):
// M2-R1  mobDamage's damage type travels as `damageType` (SPEC M fight ops table: `type` names the op).
// M2-R2  Fight ops are party ops: no `base`, and no `cid` except mobDamage's (the crawler whose damage entry is used).
// M2-R3  A mob letter is 'A'..'Z', then 'AA', 'AB', ... (uppercase letters only; at most 40 mobs, so 1 or 2 letters).
// M2-R4  The schema checks every range the fight op table states (name, floor, counts, amount, slots, the mobEdit
//        fields' ranges, the note lengths, the targets count, the declaration index); what needs the fight
//        (a letter that exists, slotsLost up to the mob's slots, typed dice up to the die, a total over 40 mobs,
//        both or neither of amount and logId) is the reducer's, and is covered by the M1 tests.
// M2-R5  A monster inside an op is any JSON object of at most 16 KiB (UTF-8 bytes of its JSON text); its contents are
//        the reducer's (DCCLibrary.validateMonster), so the schema accepts any valid library monster.

export const FIGHT_OPS = Object.freeze([
  'fightStart',
  'fightStep',
  'fightEnd',
  'fightUndo',
  'mobAdd',
  'mobDamage',
  'mobHeal',
  'mobEdit',
  'mobDeclare',
  'mobRoll',
]);

/** Keys a player's fight must never carry (SPEC M "Players see less", M1-AC8). */
export const HIDDEN_KEYS = Object.freeze([
  'slots',
  'slotsLost',
  'slotValue',
  'dr',
  'evade',
  'stats',
  'mods',
  'resist',
  'vuln',
  'immune',
  'damage',
  'note',
  'loot',
  'special',
  'rolled',
  'undo',
  'applied',
  'log',
]);

export const DAMAGE_TYPE = 'damageType';

// ---------------------------------------------------------------- invented monsters (valid library records)
const stats = (STR, INT, CON, DEX, CHA) => ({ STR, INT, CON, DEX, CHA });
const attack = (name, hitN, hitF, dmg, dmgF, type, shape, range) => ({
  name,
  hit: { n: hitN, f: hitF },
  dmg,
  dmgF,
  type,
  shape,
  range,
  splash: false,
  debuff: '',
});
/** An ordinary mob: 10 slots of 2, DR 1+F, Evade 10+F; resists Cold, vulnerable to Holy, immune to Poison. */
export const TEST_MOB = Object.freeze({
  v: 1,
  name: 'Test Mob',
  where: 'Test Hall',
  kind: 'mob',
  size: 4,
  type: 'Construct',
  level: 2,
  hb: { slots: 10, each: 2 },
  dr: { n: 1, f: true },
  surprise: { n: 2, f: false },
  evade: { n: 10, f: true },
  move: { ft: 30, step: false, note: 'clanks' },
  stats: stats(12, 8, 12, 10, 6),
  resist: ['Cold'],
  vuln: ['Holy'],
  immune: ['Poison'],
  attacks: [
    attack('Slam', 12, true, '1d6+1', true, 'Blunt', 'single', '5 ft'),
    attack('Spark', 9, false, '2d4', false, 'Shock', 'cone', '15 ft'),
  ],
  special: [{ name: 'Hum', text: 'It hums before it moves.' }],
  loot: 'A bent cog',
});
/** An Elite: one action per crawler. 6 slots of 1, no DR. */
export const BRASS_DRONE = Object.freeze({
  v: 1,
  name: 'Brass Drone',
  kind: 'elite',
  size: 2,
  type: 'Construct',
  level: 4,
  hb: { slots: 6, each: 1 },
  dr: { n: 0, f: false },
  surprise: { n: 0, f: false },
  evade: { n: 8, f: false },
  move: { ft: 40, step: true, note: '' },
  stats: stats(8, 10, 8, 16, 4),
  resist: [],
  vuln: [],
  immune: [],
  attacks: [attack('Sting', 11, false, '1d4', false, 'Acid', 'line', '20 ft')],
  special: [],
  loot: 'A brass wing',
});
/** Text in the monsters that only the GM may see (for the player-frame text checks). */
export const SECRET_TEXT = Object.freeze(['It hums before it moves.', 'A bent cog', 'clanks', 'A brass wing']);

export const clone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));

/** A valid library monster as large as the library allows (8 special rules of 500 characters, 500 of loot). */
export function bigMonster(tag = 'x') {
  const m = clone(TEST_MOB);
  m.name = `Test Mob ${tag}`;
  m.special = Array.from({ length: 8 }, (_, i) => ({ name: `Rule ${i}`, text: `${tag}`.repeat(500).slice(0, 500) }));
  m.loot = 'L'.repeat(500);
  return m;
}
/** A monster object whose JSON text is about `bytes` bytes (padded in `loot`). */
export function paddedMonster(bytes) {
  const m = clone(TEST_MOB);
  const base = JSON.stringify({ ...m, loot: '' }).length;
  m.loot = 'p'.repeat(Math.max(0, bytes - base));
  return m;
}

/** One well-formed example of every fight op, fields only (no opId or type). */
export const FIGHT_FIELDS = Object.freeze({
  fightStart: {
    name: 'Test Fight',
    floor: 1,
    surprise: 'none',
    encounterId: 'enc-1',
    entries: [
      { monster: TEST_MOB, count: 2 },
      { monster: BRASS_DRONE, count: 1 },
    ],
  },
  fightStep: { to: 'next' },
  fightEnd: {},
  fightUndo: {},
  mobAdd: { monster: TEST_MOB, count: 1 },
  mobDamage: { letter: 'A', amount: 7, damageType: 'Cold', mode: 'normal' },
  mobHeal: { letter: 'A', slots: 2 },
  mobEdit: { letter: 'B', field: 'evade', value: 12 },
  mobDeclare: { letter: 'A', attack: 0, targets: ['c1', 'c2'], note: 'At the door' },
  mobRoll: { letter: 'A', index: 0, typed: [3] },
});

let seq = 0;
/** A fight op: opId, type, then the fields (party op: no cid, no base). */
export function fightOp(type, fields = FIGHT_FIELDS[type], opId = `fight-${++seq}-m2`) {
  return { opId, type, ...clone(fields) };
}

/** Visit every key in a value with its path. */
export function walkKeys(v, visit, at = '$') {
  if (Array.isArray(v)) v.forEach((x, i) => walkKeys(x, visit, `${at}[${i}]`));
  else if (v && typeof v === 'object')
    for (const k of Object.keys(v)) {
      visit(k, `${at}.${k}`);
      walkKeys(v[k], visit, `${at}.${k}`);
    }
}
/** Visit every string value in a value with its path. */
export function walkStrings(v, visit, at = '$') {
  if (typeof v === 'string') visit(v, at);
  else if (Array.isArray(v)) v.forEach((x, i) => walkStrings(x, visit, `${at}[${i}]`));
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) walkStrings(v[k], visit, `${at}.${k}`);
}
/** Paths of hidden keys in a player's fight, and of string values that look like dice text ("1d6+1", "2d4"). */
export function leaks(fight) {
  const out = [];
  walkKeys(fight, (k, p) => {
    if (HIDDEN_KEYS.includes(k)) out.push(p);
  });
  walkStrings(fight, (s, p) => {
    if (/\b\d*d\d+\b/i.test(s)) out.push(`${p} = ${s}`);
  });
  return out;
}
