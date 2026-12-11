#!/usr/bin/env node
// CPU time per WebSocket message in local workerd (spec F4-AC11, review-F4 decision 1). Not a test and not in CI.
//
//   node build.mjs && node scripts/measure-party-cpu.mjs [--parties 4] [--sockets 3] [--ops 400]
//
// Starts `wrangler dev -c wrangler/demo.json --local` on a free port (a temporary state folder and SESSION_KEY in a
// .dev.vars file outside the repository), creates `--parties` parties, opens `--sockets` GM sockets on each (at most 3: each socket changes its own crawler), and sends
// `--ops` ops in all (adjust, edit and roll ops in turn, each answered before the socket sends its next one, at most
// 4 a second per socket so the 5-per-second limit never refuses one). Every op is acked and broadcast to every socket
// of its party, as at a table.
//
// What it measures (Linux only, /proc): the CPU time (user + system) of the workerd processes while the ops run,
// less the idle rate measured just before, divided by the number of ops. That covers the Party object's handler, the
// SQLite writes, the broadcast and the runtime's own WebSocket work: an upper bound on the handler's CPU time per
// message. It also prints the client's round trip per op (send to ack), which is wall time, not CPU time.
// Prints one JSON line. Exit 1 if an op was refused or wrangler did not start.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, d) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const PARTIES = arg('parties', 4);
const SOCKETS = Math.min(3, arg('sockets', 3)); // one crawler each (a party starts with three)
const OPS = arg('ops', 400);
const TICK = Number(execFileSync('getconf', ['CLK_TCK']).toString().trim()) || 100;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** The pids of every workerd process under `pid`. */
function workerdPids(pid) {
  const out = [];
  const walk = (p) => {
    let kids = [];
    try {
      kids = readFileSync(`/proc/${p}/task/${p}/children`, 'utf8').trim().split(/\s+/).filter(Boolean);
    } catch {}
    for (const k of kids) {
      try {
        if (readFileSync(`/proc/${k}/comm`, 'utf8').trim().startsWith('workerd')) out.push(k);
      } catch {}
      walk(k);
    }
  };
  walk(pid);
  return out;
}
/** CPU seconds (user + system) used so far by these processes and all their threads. */
function cpuSeconds(pids) {
  let ticks = 0;
  for (const p of pids) {
    try {
      const f = readFileSync(`/proc/${p}/stat`, 'utf8');
      const rest = f.slice(f.lastIndexOf(')') + 2).split(' ');
      ticks += Number(rest[11]) + Number(rest[12]); // utime, stime (fields 14 and 15)
    } catch {}
  }
  return ticks / TICK;
}
const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

const tmp = mkdtempSync(join(tmpdir(), 'dcc-cpu-'));
const vars = join(tmp, '.dev.vars');
writeFileSync(vars, `SESSION_KEY=${randomBytes(32).toString('base64url')}\n`, { mode: 0o600 });
const port = await freePort();
const base = `http://localhost:${port}`;
const wr = spawn(
  join(ROOT, 'node_modules', '.bin', 'wrangler'),
  [
    'dev',
    '-c',
    'wrangler/demo.json',
    '--local',
    '--port',
    String(port),
    '--local-upstream',
    `localhost:${port}`,
    '--var',
    `ORIGIN:${base}`,
    '--persist-to',
    join(tmp, 'state'),
    '--env-file',
    vars,
    '--inspector-port',
    String(await freePort()),
    '--show-interactive-dev-session=false',
  ],
  {
    cwd: ROOT,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1', CI: '1' },
    stdio: 'ignore',
    detached: true,
  },
);
const stop = () => {
  try {
    process.kill(-wr.pid, 'SIGTERM');
  } catch {}
  rmSync(tmp, { recursive: true, force: true });
};

async function main() {
  for (let i = 0; ; i++) {
    try {
      await fetch(`${base}/favicon.svg`);
      break;
    } catch {
      if (i > 300) throw new Error('wrangler dev did not start');
      await sleep(300);
    }
  }
  const headers = { Origin: base, 'Content-Type': 'application/json' };
  const sockets = [];
  for (let p = 0; p < PARTIES; p++) {
    const r = await fetch(`${base}/api/parties`, { method: 'POST', headers, body: '{}' });
    if (r.status !== 201) throw new Error(`create: ${r.status}`);
    const { partyId } = await r.json();
    const cookie = r.headers.getSetCookie()[0].split(';')[0];
    for (let s = 0; s < SOCKETS; s++) {
      const ws = new WebSocket(`ws://localhost:${port}/api/parties/${partyId}/ws`, {
        headers: { Cookie: cookie, Origin: base },
      });
      const sock = { ws, idx: s, snap: null, waiting: null, vers: new Map(), seen: 0 };
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.type === 'snapshot') {
          sock.snap = m;
          for (const c of m.crawlers) sock.vers.set(c.rec.id, c.ver);
          sock.seen = m.version;
        } else if (m.type === 'event') {
          for (const c of m.crawlers) sock.vers.set(c.rec.id, c.ver);
          sock.seen = m.version;
        } else if ((m.type === 'ack' || m.type === 'rejected') && sock.waiting) sock.waiting(m);
      };
      sockets.push(sock);
    }
  }
  while (sockets.some((s) => !s.snap)) await sleep(20);

  const pids = workerdPids(wr.pid);
  if (!pids.length) throw new Error('no workerd process found');
  // Idle rate first, over the same kind of span
  const idle0 = cpuSeconds(pids);
  const idleT0 = performance.now();
  await sleep(5000);
  const idleRate = (cpuSeconds(pids) - idle0) / ((performance.now() - idleT0) / 1000);

  const roll = { kind: 'stat', name: 'STR', untrained: false, adv: false, dis: false, mod: 0, target: null };
  let n = 0;
  let refused = 0;
  const codes = {};
  const rtt = [];
  const per = Math.ceil(OPS / sockets.length);
  const cpu0 = cpuSeconds(pids);
  const t0 = performance.now();
  await Promise.all(
    sockets.map(async (s, si) => {
      const cid = s.snap.crawlers[s.idx].rec.id;
      for (let i = 0; i < per && n < OPS; i++) {
        n++;
        const kind = i % 3;
        const opId = `cpu${si}x${i}${randomBytes(4).toString('hex')}`;
        const op =
          kind === 0
            ? { opId, type: 'adjust', cid, base: s.vers.get(cid), field: 'popularity', delta: i % 2 ? -1 : 1 }
            : kind === 1
              ? { opId, type: 'edit', cid, base: s.vers.get(cid), field: 'standingNote', value: `note ${i}` }
              : { opId, type: 'roll', cid, base: s.vers.get(cid), ...roll };
        const start = performance.now();
        const answer = new Promise((r) => (s.waiting = r));
        s.ws.send(JSON.stringify({ type: 'op', op }));
        const m = await answer;
        rtt.push(performance.now() - start);
        if (m.type !== 'ack') {
          refused++;
          codes[`${op.type}:${m.code}`] = (codes[`${op.type}:${m.code}`] || 0) + 1;
        } else while (s.seen < m.version) await sleep(1); // its event (and the crawler's new ver) follows the ack
        await sleep(Math.max(0, 250 - (performance.now() - start))); // at most 4 a second per socket
      }
    }),
  );
  await sleep(300); // the last broadcasts
  const seconds = (performance.now() - t0) / 1000;
  const busyCpu = cpuSeconds(pids) - cpu0 - idleRate * seconds;
  for (const s of sockets) s.ws.close();
  const out = {
    measured:
      'local workerd (wrangler dev --local), workerd process CPU (user+system) during the run less the idle rate',
    wrangler: JSON.parse(readFileSync(join(ROOT, 'node_modules', 'wrangler', 'package.json'), 'utf8')).version,
    parties: PARTIES,
    socketsPerParty: SOCKETS,
    ops: n,
    refused,
    refusedBy: codes,
    seconds: Number(seconds.toFixed(1)),
    idleCpuPerSecondMs: Number((idleRate * 1000).toFixed(2)),
    cpuPerMessageMs: Number(((busyCpu / n) * 1000).toFixed(2)),
    roundTripMs: { p50: Number(pct(rtt, 50).toFixed(1)), p99: Number(pct(rtt, 99).toFixed(1)) },
  };
  console.log(JSON.stringify(out));
  return refused === 0;
}

main()
  .then((ok) => {
    stop();
    process.exit(ok ? 0 : 1);
  })
  .catch((e) => {
    console.error(String(e && e.message));
    stop();
    process.exit(1);
  });
