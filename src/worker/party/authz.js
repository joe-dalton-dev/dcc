// Who may send which op (spec F3-AC10 and the op table's "Who" column). Pure: it reads the actor (role and seat from
// the Worker-checked session, never from the op) and the party state (DCCActions' shape: crawlers [{ rec, ver,
// owner }], owner = the claiming seat or ''), and changes nothing.
//   Crawler ops: the GM on any crawler; a player only on the crawler its seat owns.
//   remove, release, rename: the GM. claim: a player who owns no crawler, only an unclaimed crawler.
//   import: the GM; or a player who owns no crawler, with exactly one code and no `replace` (spec H2-AC6, both apps):
//   that crawler becomes the player's own (the Party object sets its owner).
//   assign (spec H2-AC6): the GM, on the table only (`view.app`), to a current member (`view.members`, the object's
//   copy of the member list) or '' to unassign; anything else is refused `invalid`.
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
]);
const GM_OPS = new Set(['remove', 'release', 'rename']);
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
    const c = crawlerOf(view, op.cid);
    return gm || (c && seat && c.owner === seat) ? { ok: true } : refuse('forbidden');
  }
  if (GM_OPS.has(op.type)) return gm ? { ok: true } : refuse('forbidden');
  if (op.type === 'import') {
    if (gm) return { ok: true };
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
