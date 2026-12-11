// SPEC F2-AC8: a fixed op sequence on the three sample crawlers, dice from a seeded PRNG (mulberry32, inside the
// function so the browser suite can run the same text in the page). Returns every outcome and the final state.
// Used by tests/unit/f2-build.test.mjs (built module vs src) and tests/e2e/tracker/test_tracker.py (page vs Node).
// Reading: actor role 'gm', ctx.now a function returning epoch ms (see tests/unit/actions.test.mjs).
/** A fixed op sequence on the three samples; `mods` holds DCCPlay, DCCSamples and DCCActions. */
export function runFixed(mods, seed) {
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const { DCCPlay: P, DCCSamples: S, DCCActions: A } = mods;
  const NOW = Date.UTC(2026, 11, 10, 20, 0, 0);
  const recs = S.codes().map((c, i) => P.fromCode(c, { now: NOW, id: `cs${i}` }));
  let st = A.newState(recs, NOW);
  const rng = mulberry32(seed);
  const ctx = (i) => ({ rng, now: () => NOW + i * 1000, actor: { role: 'gm', seat: 'seat-gm', label: 'GM' } });
  const outcomes = [];
  let n = 0;
  const step = (make) => {
    const op = { opId: `op-${n}-fixed`, ...make(st) };
    try {
      const out = A.applyOp(st, op, ctx(n));
      st = out.state;
      outcomes.push({ ok: true, changed: out.changed, log: out.log, result: out.result });
    } catch (e) {
      outcomes.push({ ok: false, code: e && e.message });
    }
    n++;
  };
  const base = (s, cid) => s.crawlers.find((c) => c.rec.id === cid).ver;
  const lastLog = (s, cid) => {
    const L = (s.logs && s.logs[cid]) || [];
    const d = L.filter((e) => e.kind === 'd20');
    return d.length ? d[d.length - 1].id : 'none';
  };
  const roll = { untrained: false, adv: false, dis: false, mod: 0, target: null };
  for (let i = 0; i < 8; i++) {
    step((s) => ({ type: 'roll', cid: 'cs0', base: base(s, 'cs0'), kind: 'attack', name: 'Warhammer', ...roll }));
    step((s) => ({ type: 'degree', cid: 'cs0', base: base(s, 'cs0'), logId: lastLog(s, 'cs0'), degree: 'success' }));
    step((s) => ({ type: 'roll', cid: 'cs1', base: base(s, 'cs1'), kind: 'spell', name: 'Fire Fingers', ...roll }));
    step((s) => ({ type: 'damage', cid: 'cs2', base: base(s, 'cs2'), amount: 3 + i, mode: 'normal' }));
    step((s) => ({ type: 'heal', cid: 'cs2', base: base(s, 'cs2'), slots: 1 }));
    step((s) => ({ type: 'rest', cid: 'cs1', base: base(s, 'cs1'), kind: 'short' }));
    step((s) => ({ type: 'roll', cid: 'cs2', base: base(s, 'cs2'), kind: 'evade', name: 'Evade', ...roll, adv: true }));
  }
  return { outcomes, state: st };
}
