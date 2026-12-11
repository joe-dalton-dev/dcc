'use strict';
/* global DCCActions */
/* exported LocalStore */
// This-device store (spec F2-AC6, Interfaces): the tracker's crawlers held as a DCCActions party state. Every crawler
// change is an op applied by DCCActions.applyOp, the same reducer the party server runs, with this device's own random
// source. apply(op) settles at once (the page re-renders before the click handler returns, TRACKER-UI N6);
// applyNow(op) is the synchronous form the page uses. Saving to localStorage stays in tracker.js.
const LocalStore = (() => {
  const PARTY_OPS = ['import', 'remove', 'release', 'claim', 'rename'];
  // Own keys only (a crawler id may be any [A-Za-z0-9_-] text, __proto__ included)
  const put = (o, k, v) =>
    Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
  const copyMap = (m) => {
    const out = {};
    Object.keys(m).forEach((k) => put(out, k, m[k]));
    return out;
  };
  function create(opts) {
    let state = DCCActions.newState([], 0),
      seq = 0;
    const subs = [];
    const ctx = () => ({ rng: opts.rng, now: opts.now, actor: opts.actor });
    const find = (cid) => state.crawlers.find((c) => c.rec.id === cid);
    // The op as the protocol carries it: an opId, and for a crawler op the version it was made from
    function full(op) {
      const o = Object.assign({ opId: 'local-' + String(++seq).padStart(6, '0') }, op);
      if (o.cid !== undefined && o.base === undefined && PARTY_OPS.indexOf(o.type) < 0) {
        const c = find(o.cid);
        o.base = c ? c.ver : 0;
      }
      return o;
    }
    function applyNow(op) {
      const o = full(op);
      const out = DCCActions.applyOp(state, o, ctx());
      state = out.state;
      subs.forEach((fn) => fn(out, o));
      return out;
    }
    // Records read from storage (or changed in another tab) are taken as they are: they are not changes made here
    function load(records, logs) {
      state = DCCActions.newState(records, opts.now());
      records.forEach((r) => setLog(r.id, (logs && logs[r.id]) || []));
    }
    function copy() {
      return Object.assign({}, state, {
        crawlers: state.crawlers.slice(),
        logs: copyMap(state.logs),
        undo: copyMap(state.undo),
      });
    }
    function setRecord(rec) {
      const s = copy(),
        i = s.crawlers.findIndex((c) => c.rec.id === rec.id);
      if (i >= 0) s.crawlers[i] = { rec, ver: s.crawlers[i].ver, owner: s.crawlers[i].owner };
      else {
        s.crawlers.push({ rec, ver: s.version, owner: '' });
        put(s.logs, rec.id, []);
      }
      put(s.undo, rec.id, []);
      state = s;
    }
    function dropRecord(id) {
      const s = copy();
      s.crawlers = s.crawlers.filter((c) => c.rec.id !== id);
      delete s.logs[id];
      delete s.undo[id];
      state = s;
    }
    // A crawler's log, oldest first (the state's order)
    function setLog(id, entries) {
      const s = copy();
      put(s.logs, id, entries.slice(-DCCActions.CAPS.log));
      state = s;
    }
    // The fight kept on this device (spec M3): taken as it is, like records from storage
    function setFight(fight) {
      state = Object.assign(copy(), { fight: fight || null });
    }
    return {
      apply: (op) => {
        try {
          return Promise.resolve(applyNow(op).result);
        } catch (e) {
          return Promise.reject(e);
        }
      },
      applyNow,
      subscribe: (fn) => subs.push(fn),
      status: () => 'local',
      state: () => state,
      load,
      setRecord,
      dropRecord,
      setLog,
      setFight,
    };
  }
  return { create };
})();
