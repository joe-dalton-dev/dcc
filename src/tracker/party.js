'use strict';
/* exported PartyStore, PartyApi */
// Party store (spec F "Interfaces", F4-AC3 to AC8): the tracker's crawlers held by the party server and kept in step
// over one WebSocket (spec F "Message protocol"). Nothing about a crawler is stored on the device.
//
// - apply(op) → Promise<result>; send(op) → Promise<{ result, log, changed }>. Ops go out one at a time, in order.
//   A crawler op carries `base`: the crawler's `ver` when the op was made (so a change made from an old view is
//   refused `stale` and nothing is overwritten; review-F4 decision 8). An op queued behind this device's own
//   unsettled op on the same crawler, made from the same view, follows that op: when it applies and was the
//   crawler's last change, the queued op's `base` moves to that op's version; when another device changed the crawler
//   in between, the queued op keeps the `ver` the user saw and is refused `stale`. An op settles when its `ack` and
//   the `event` of the same version have arrived (or a snapshot at or past that version), or when it is `rejected`
//   (the promise rejects with Error(code)). A `rejected` never settles an acknowledged op, and one without an opId
//   about the rate (an answer to a resync) never settles an op at all.
// - The socket reconnects with backoff (0.25 s doubling to 10 s, ±20%). On every new socket the server's snapshot
//   replaces the state, then the unacknowledged op is sent again with the same opId (the server answers a repeat
//   with the stored outcome, so it is never applied twice).
// - status(): connecting | open | reconnecting | closed, or a final signed-out | missing | busy | error.
// - subscribe(fn): fn({ kind: 'state' | 'status' }) after every snapshot, event or status change.
const PartyApi = (() => {
  // Same-origin JSON requests; the browser adds Origin to every POST and DELETE. Never throws: { status, json }.
  async function call(method, path, body) {
    const init = { method, headers: {}, credentials: 'same-origin', cache: 'no-store' };
    if (method !== 'GET' && method !== 'HEAD') {
      init.headers['Content-Type'] = 'application/json';
      init.body = body === undefined ? '{}' : JSON.stringify(body);
    }
    try {
      const res = await fetch(path, init);
      let json = null;
      try {
        json = await res.json();
      } catch (e) {}
      return { status: res.status, json };
    } catch (e) {
      return { status: 0, json: null };
    }
  }
  return {
    call,
    create: () => call('POST', '/api/parties'),
    me: (id) => call('GET', `/api/parties/${id}/me`),
    session: (id, kind, secret) => call('POST', `/api/parties/${id}/session`, { kind, secret }),
    reset: (id, which) => call('POST', `/api/parties/${id}/links/${which}`),
    remove: (id) => call('DELETE', `/api/parties/${id}`),
    // Spec J: the party code (GM only), fetched each time and never stored on the device
    code: (id) => call('GET', `/api/parties/${id}/code`),
    codeReset: (id) => call('POST', `/api/parties/${id}/code/reset`),
  };
})();

const PartyStore = (() => {
  // Party ops carry no `base`, even with a cid: the fight ops (spec M) are party ops, and mobDamage's cid only names
  // the crawler whose damage entry it applies (the server's schema refuses a base on them)
  const PARTY_OPS = [
    'import',
    'remove',
    'release',
    'claim',
    'rename',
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
  ];
  const DELAYS = [250, 500, 1000, 2000, 4000, 8000, 10000];
  const PING_MS = 25000;
  const PONG_MS = 10000;
  const FINAL = { 4001: 'signed-out', 4004: 'missing', 4029: 'busy' };
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const opIdOf = () => {
    const b = new Uint8Array(12);
    crypto.getRandomValues(b);
    return 'p' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  };

  function create(opts) {
    const id = opts.partyId;
    let state = null; // { version, party: { id, name }, crawlers: [{ rec, ver, claimed }], logs: { cid: [entry] }, you, fight, clock }
    let ws = null;
    let status = 'connecting';
    let opened = false; // the current socket got its snapshot
    let attempt = 0;
    let retryT = 0;
    let pingT = 0;
    let pongT = 0;
    let dropNext = false;
    let stopped = false;
    let ownReset = null; // this device's own GM link reset in flight: its 4001 is expected
    const queue = []; // { op, chained, sent, ack, resolve, reject }
    const subs = [];

    const notify = (kind) => subs.forEach((fn) => fn({ kind }));
    function setStatus(s) {
      if (status === s) return;
      status = s;
      notify('status');
    }
    const find = (cid) => (state ? state.crawlers.find((c) => c.rec.id === cid) : null);
    const verOf = (cid) => {
      const c = find(cid);
      return c ? c.ver : 0;
    };
    const isCrawlerOp = (op) => op.cid !== undefined && PARTY_OPS.indexOf(op.type) < 0;

    // ------------------------------------------------------------ state
    // A crawler as the server sent it. On the table the GM's views also carry `player` (the member's email or '',
    // spec H2-AC7), which the board's roster and members panels show; a player's views never do.
    function crawlerView(c) {
      const v = { rec: c.rec, ver: c.ver, claimed: !!c.claimed };
      if (typeof c.player === 'string') v.player = c.player;
      return v;
    }
    function applySnapshot(m) {
      // Crawler ids come from the server: keep them as Map keys, never as property names being written.
      const logs = new Map();
      m.crawlers.forEach((c) => logs.set(c.rec.id, (has(m.logs || {}, c.rec.id) && m.logs[c.rec.id]) || []));
      state = {
        version: m.version,
        party: m.party,
        crawlers: m.crawlers.map(crawlerView),
        logMap: logs,
        logs: Object.fromEntries(logs),
        you: m.you || { role: 'player', crawlerId: null },
        // The fight (spec M): the whole fight for the GM, DCCCombat.playerView for a player; null when none
        fight: has(m, 'fight') ? m.fight || null : null,
        // The game clock (spec GC), the same for every role; null from a server without one
        clock: has(m, 'clock') ? m.clock || null : null,
      };
    }
    function applyEvent(m) {
      const gap = m.version !== state.version + 1;
      const crawlers = state.crawlers.slice();
      const logs = new Map(state.logMap);
      (m.crawlers || []).forEach((c) => {
        const v = crawlerView(c);
        const i = crawlers.findIndex((x) => x.rec.id === c.rec.id);
        if (i >= 0) crawlers[i] = v;
        else {
          crawlers.push(v);
          if (!logs.has(c.rec.id)) logs.set(c.rec.id, []);
        }
      });
      const removed = m.removed || [];
      removed.forEach((cid) => logs.delete(cid));
      const kept = crawlers.filter((c) => removed.indexOf(c.rec.id) < 0);
      const dropped = m.dropped || [];
      if (dropped.length)
        logs.forEach((l, cid) =>
          logs.set(
            cid,
            l.filter((e) => dropped.indexOf(e.id) < 0),
          ),
        );
      (m.log || []).forEach((e) => {
        if (!logs.has(e.cid)) return;
        const l = logs.get(e.cid).slice();
        const i = l.findIndex((x) => x.id === e.id);
        if (i >= 0) l[i] = e;
        else l.push(e);
        logs.set(e.cid, l.slice(-50));
      });
      // An event carries `you` only for a seat whose own crawler changed hands (an assign, or its own import).
      const you = Object.assign({}, state.you, m.you ? { crawlerId: m.you.crawlerId } : {});
      if (you.crawlerId) {
        const mine = kept.find((c) => c.rec.id === you.crawlerId);
        if (!mine || !mine.claimed) you.crawlerId = null;
      }
      state = {
        version: m.version,
        party: m.party || state.party,
        crawlers: kept,
        logMap: logs,
        logs: Object.fromEntries(logs),
        you,
        // An event carries `fight` only when the op changed it (spec M Interfaces, object.js)
        fight: has(m, 'fight') ? m.fight || null : state.fight || null,
        // An event carries `clock` only when the op changed it (spec GC)
        clock: has(m, 'clock') ? m.clock || null : state.clock || null,
      };
      if (gap) send({ type: 'resync' });
    }
    // Log entries named by a result (for an op whose event this device never saw)
    function logOf(result) {
      const ids = [result && result.logId, result && result.damageLogId].filter(Boolean);
      const out = [];
      Object.keys(state.logs).forEach((cid) => state.logs[cid].forEach((e) => ids.indexOf(e.id) >= 0 && out.push(e)));
      return out;
    }

    // ------------------------------------------------------------ ops
    function settleHead(out) {
      const q = queue.shift();
      if (q.op.type === 'claim' && state) state.you = Object.assign({}, state.you, { crawlerId: q.op.cid });
      // Ops queued behind this one on the same crawler, made from the same view, follow it when it was the crawler's
      // last change (its ver is this op's version); otherwise they keep the ver the user saw (refused stale)
      const cid = q.op.cid;
      const from = isCrawlerOp(q.op) ? q.op.base : q.seen; // the view this op was made from
      if (cid !== undefined && q.ack && verOf(cid) === q.ack.version) {
        queue.forEach((x) => {
          if (x.chained && x.op.cid === cid && isCrawlerOp(x.op) && x.op.base === from) x.op.base = q.ack.version;
        });
      }
      q.resolve(out);
      pump();
    }
    function rejectHead(code) {
      const q = queue.shift();
      const err = new Error(code);
      // A refused change also refuses what this device queued behind it for the same crawler
      if (code === 'stale') {
        for (let i = queue.length - 1; i >= 0; i--) {
          if (queue[i].chained && queue[i].op.cid === q.op.cid) queue.splice(i, 1)[0].reject(new Error('dropped'));
        }
      }
      q.reject(err);
      pump();
    }
    // An acked op whose event has arrived (or is covered by a snapshot) settles
    function checkHead(m) {
      const q = queue[0];
      if (!q || !q.ack) return;
      if (state.version >= q.ack.version) {
        settleHead({
          result: q.ack.result || {},
          log: m && m.type === 'event' && m.version === q.ack.version ? m.log || [] : logOf(q.ack.result),
          changed: (m && m.crawlers ? m.crawlers : []).map((c) => c.rec.id),
        });
      }
    }
    function pump() {
      const q = queue[0];
      if (!q || q.sent || !opened || !ws) return;
      q.sent = true;
      send({ type: 'op', op: q.op });
      if (dropNext) {
        dropNext = false;
        drop();
      }
    }
    function enqueue(op) {
      return new Promise((resolve, reject) => {
        const o = Object.assign({ opId: opIdOf() }, op);
        const chained = queue.length > 0;
        // The crawler's ver when the user acted (review-F4 decision 8)
        const seen = o.cid === undefined ? undefined : verOf(o.cid);
        if (isCrawlerOp(o) && o.base === undefined) o.base = seen;
        queue.push({ op: o, chained, seen, sent: false, ack: null, resolve, reject });
        pump();
      });
    }

    // ------------------------------------------------------------ socket
    function send(frame) {
      try {
        ws.send(JSON.stringify(frame));
      } catch (e) {}
    }
    function onMessage(ev) {
      clearTimeout(pongT);
      if (ev.data === 'pong') return;
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch (e) {
        return;
      }
      if (!m || typeof m !== 'object') return;
      if (m.type === 'snapshot') {
        const first = !opened; // a new socket's first snapshot, not the answer to a resync
        applySnapshot(m);
        opened = true;
        attempt = 0;
        setStatus('open');
        notify('state');
        // On a new socket the unacknowledged op goes again with the same opId; an acked one may be covered by this
        // snapshot. An op still in flight on this socket is not sent again (its answer is on the way).
        const q = queue[0];
        if (q && q.ack) checkHead(null);
        else if (q && q.sent && first) {
          q.sent = false;
          pump();
        } else pump();
      } else if (m.type === 'event' && state) {
        applyEvent(m);
        notify('state');
        checkHead(m);
      } else if (m.type === 'ack') {
        const q = queue[0];
        if (!q || q.op.opId !== m.opId) return;
        q.ack = m;
        checkHead(null);
      } else if (m.type === 'rejected') {
        const q = queue[0];
        if (!q || !q.sent || q.ack || (m.opId !== null && m.opId !== q.op.opId)) return;
        // Without an opId a `rate` answers a frame that was not an op (a resync): the op's own answer is still due
        if (m.opId === null && m.code === 'rate') return;
        rejectHead(m.code);
      }
    }
    function heartbeat() {
      clearTimeout(pingT);
      pingT = setTimeout(() => {
        if (!ws || !opened) return;
        try {
          ws.send('ping');
        } catch (e) {}
        pongT = setTimeout(() => drop(), PONG_MS);
        heartbeat();
      }, PING_MS);
    }
    function connect() {
      if (stopped) return;
      clearTimeout(retryT);
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      let s;
      try {
        s = new WebSocket(`${proto}//${location.host}/api/parties/${id}/ws`);
      } catch (e) {
        lost(1006, false);
        return;
      }
      ws = s;
      opened = false;
      s.onmessage = onMessage;
      s.onclose = (e) => {
        if (ws !== s) return;
        lost(e.code, opened);
      };
      heartbeat();
    }
    // The socket is gone (closed by the server, the network, or dropSocket())
    function lost(code, wasOpen) {
      const s = ws;
      ws = null;
      opened = false;
      clearTimeout(pingT);
      clearTimeout(pongT);
      if (s) {
        s.onmessage = null;
        s.onclose = null;
        try {
          s.close();
        } catch (e) {}
      }
      if (stopped) return;
      // A sent op with no ack is sent again on the next socket
      if (queue[0] && queue[0].sent && !queue[0].ack) queue[0].sent = false;
      if (code === 4004 || code === 4029) return finish(FINAL[code]);
      if (code === 4002) return setStatus('closed');
      setStatus('reconnecting');
      // This device's own GM link reset closes its old socket 4001 too; it has a new cookie, so it reconnects
      if (code === 4001 && ownReset) {
        ownReset.then(() => !stopped && retry());
        return;
      }
      if (code === 4001) return finish('signed-out');
      // A socket that never opened: ask the server why before trying again
      if (!wasOpen) return ask();
      retry();
    }
    function retry() {
      const base = DELAYS[Math.min(attempt, DELAYS.length - 1)];
      attempt++;
      retryT = setTimeout(connect, Math.round(base * (0.8 + Math.random() * 0.4)));
    }
    async function ask() {
      const r = await PartyApi.me(id);
      if (stopped) return;
      if (r.status === 401) return finish('signed-out');
      if (r.status === 404) return finish('missing');
      if (r.status === 503) return finish('busy');
      if (r.status === 500) return finish('error');
      if (r.status === 200 && state && r.json) state.you = Object.assign({}, state.you, { role: r.json.role });
      // The session is fine, so a refused upgrade may be the usage cap: the pages say 503 while it lasts (F4-AC10)
      if (r.status === 200) {
        const page = await PartyApi.call('HEAD', location.pathname);
        if (stopped) return;
        if (page.status === 503) return finish('busy');
      }
      retry();
    }
    function finish(s) {
      stop();
      setStatus(s);
    }
    function stop() {
      stopped = true;
      clearTimeout(retryT);
      const s = ws;
      ws = null;
      opened = false;
      clearTimeout(pingT);
      clearTimeout(pongT);
      if (s) {
        s.onclose = null;
        s.onmessage = null;
        try {
          s.close(1000, 'done');
        } catch (e) {}
      }
      while (queue.length) queue.shift().reject(new Error('closed'));
    }
    // As if the network dropped: the page shows Reconnecting… at once and reconnects with backoff
    function drop() {
      if (!ws) return;
      lost(1006, true);
    }

    return {
      start: connect,
      stop,
      send: enqueue,
      apply: (op) => enqueue(op).then((out) => out.result),
      subscribe: (fn) => subs.push(fn),
      status: () => status,
      state: () => state,
      version: () => (state ? state.version : null),
      you: () => (state ? state.you : null),
      pending: () => queue.length,
      dropSocket: drop,
      dropAfterNextSend: () => {
        dropNext = true;
      },
      reconnect: () => {
        attempt = 0;
        if (!ws && !stopped) {
          setStatus('reconnecting');
          connect();
        }
      },
      finish,
      // Wraps this device's own GM link reset (its socket closes 4001 while the new cookie arrives)
      expectReset: (promise) => {
        ownReset = promise;
        return promise.finally(() => {
          setTimeout(() => {
            if (ownReset === promise) ownReset = null;
          }, 2000);
        });
      },
    };
  }
  return { create };
})();
