// Who may send which op (spec F3-AC10 and the op table's "Who" column). Pure: it reads the actor (role and seat from
// the Worker-checked session, never from the op) and the party state (DCCActions' shape: crawlers [{ rec, ver,
// owner }], owner = the claiming seat or ''), and changes nothing.
//   Crawler ops: the GM on any crawler; a player only on the crawler its seat owns.
//   remove (spec Z2-AC6): the GM, or a player or GM whose seat owns the named crawler.
//   release, rename, lootRoll, levelUp, floorSet (spec H8) and the fight ops (spec M2-AC2, M4): the GM. claim: a player who owns no crawler, only an unclaimed crawler.
//   clockMove, clockFlash, clockDays (spec GC): the GM. restStart, restStop (spec GC): crawler ops, owner and GM.
//   popAward, popLoss (spec P5): crawler ops, but the GM's alone. levelSpend (spec U6-AC3): a crawler op, owner and GM.
//   import: the GM; or a player who owns no crawler, with exactly one code and no `replace` (spec H2-AC6, both apps):
//   that crawler becomes the player's own (the Party object sets its owner). With `own: true` (spec U8-AC3) the GM is
//   held to the player's rule, and the crawler becomes the GM's own.
//   assign (spec H2-AC6): the GM, on the table only (`view.app`), to a current member (`view.members`, the object's
//   copy of the member list) or '' to unassign; anything else is refused `invalid`.
// On the table a crawler's owner is the email it is assigned to (op `assign`), so every crawler op above, Phase 4's
// included, lets a player act only on the crawler assigned to them; others' crawlers are read-only.
// Rules about what an op does (AI Favor raised only by the GM, a player's undo of its own change only) are the
// reducer's: DCCActions.applyOp applies them with the same actor.

const CRAWLER_OPS = new Set([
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
  'effectAdd',
  'effectRemove',
  'cleanUp',
  'popAward',
  'popLoss',
  // Gear (spec K "Op types"): the owner and the GM; itemGive by the owner of the giving crawler (op.cid)
  'itemAdd',
  'itemEdit',
  'itemRemove',
  'itemGive',
  'equip',
  'stow',
  'hotSpell',
  'itemUse',
  'wealth',
  'advance',
  // Spending a level (spec U6-AC3): the owner and the GM
  'levelSpend',
  // The player's Fight tab (spec W2-B AC5): the owner and the GM; what act may touch is the reducer's (decisions (3), (4))
  'act',
  'junkPull',
  // The game clock (spec GC): a crawler's owner (or the DM) starts and stops its rest
  'restStart',
  'restStop',
]);
/** The fight ops (spec M "Fight ops"): party ops, the GM's alone, even mobDamage, which names a crawler. */
export const FIGHT_OPS = new Set([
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
  'mobEffectAdd',
  'mobEffectRemove',
  'bossDone',
]);
// Crawler ops only the GM may send (Popularity awards and losses, spec P5); the reducer checks the role again
const GM_CRAWLER_OPS = new Set(['popAward', 'popLoss']);
// lootRoll names a crawler but, like levelUp, is the GM's alone (spec K decisions: loot rolls and levels). import is
// not here: a player may import one crawler of their own (H2-AC6), handled below.
// The game clock (spec GC): only the DM moves it
const CLOCK_OPS = ['clockMove', 'clockFlash', 'clockDays'];
const GM_OPS = new Set(['release', 'rename', 'lootRoll', 'levelUp', 'floorSet', ...CLOCK_OPS, ...FIGHT_OPS]);
const ROLES = new Set(['gm', 'player']);

const refuse = (code) => ({ ok: false, code });

const crawlerOf = (view, cid) => view.crawlers.find((c) => c.rec.id === cid);
const ownsOne = (view, seat) => view.crawlers.some((c) => c.owner === seat);

/** { ok: true } or { ok: false, code } ('forbidden', 'taken', 'not_found' or 'invalid'). */
export function authorize(actor, op, view) {
  if (!actor || !op || !ROLES.has(actor.role)) return refuse('forbidden');
  const gm = actor.role === 'gm';
  const seat = actor.seat;
  if (CRAWLER_OPS.has(op.type)) {
    if (GM_CRAWLER_OPS.has(op.type) && !gm) return refuse('forbidden');
    const c = crawlerOf(view, op.cid);
    return gm || (c && seat && c.owner === seat) ? { ok: true } : refuse('forbidden');
  }
  if (GM_OPS.has(op.type)) return gm ? { ok: true } : refuse('forbidden');
  if (op.type === 'remove') {
    // Spec Z2-AC6: a crawler's owner may delete it; the GM may remove any crawler
    const c = crawlerOf(view, op.cid);
    return gm || (c && seat && c.owner === seat) ? { ok: true } : refuse('forbidden');
  }
  if (op.type === 'import') {
    // A GM's import without `own` makes unowned crawlers, as before; with `own` (spec U8-AC3), it is the GM's own
    // crawler under the same rules as a player's.
    if (gm && op.own !== true) return { ok: true };
    const one = Array.isArray(op.codes) && op.codes.length === 1 && op.replace === undefined;
    return one && seat && !ownsOne(view, seat) ? { ok: true } : refuse('forbidden');
  }
  if (op.type === 'assign') {
    if (!gm || view.app !== 'table') return refuse('forbidden');
    if (op.email !== '' && !(view.members instanceof Set && view.members.has(op.email))) return refuse('invalid');
    return crawlerOf(view, op.cid) ? { ok: true } : refuse('not_found');
  }
  if (op.type === 'claim') {
    if (gm || !seat || ownsOne(view, seat)) return refuse('forbidden');
    const c = crawlerOf(view, op.cid);
    if (!c) return refuse('not_found');
    return c.owner ? refuse('taken') : { ok: true };
  }
  return refuse('invalid');
}
