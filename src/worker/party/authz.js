// Who may send which op (spec F3-AC10 and the op table's "Who" column). Pure: it reads the actor (role and seat from
// the Worker-checked session, never from the op) and the party state (DCCActions' shape: crawlers [{ rec, ver,
// owner }], owner = the claiming seat or ''), and changes nothing.
//   Crawler ops: the GM on any crawler; a player only on the crawler its seat owns.
//   import, remove, release, rename, lootRoll, levelUp and the fight ops (spec M2-AC2, M4): the GM.
//   claim: a player who owns no crawler, only an unclaimed crawler.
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
// lootRoll names a crawler but, like levelUp, is the GM's alone (spec K decisions: loot rolls and levels)
const GM_OPS = new Set(['import', 'remove', 'release', 'rename', 'lootRoll', 'levelUp', ...FIGHT_OPS]);
// Crawler ops only the GM may send (Popularity awards and losses, spec P5); the reducer checks the role again
const GM_CRAWLER_OPS = new Set(['popAward', 'popLoss']);
const ROLES = new Set(['gm', 'player']);

const refuse = (code) => ({ ok: false, code });

const crawlerOf = (view, cid) => view.crawlers.find((c) => c.rec.id === cid);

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
  if (op.type === 'claim') {
    if (gm || !seat || view.crawlers.some((c) => c.owner === seat)) return refuse('forbidden');
    const c = crawlerOf(view, op.cid);
    if (!c) return refuse('not_found');
    return c.owner ? refuse('taken') : { ok: true };
  }
  return refuse('invalid');
}
