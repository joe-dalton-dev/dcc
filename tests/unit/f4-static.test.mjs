// SPEC F4 checks made on documents and source files, no runtime:
//   F4-AC1:  docs/TRACKER-UI.md gains a "Party mode" section naming every party testid and the window.__dccParty hook.
//   F4-AC10: the busy page (src/site/busy.html, copied to dist/site/busy.html by the build) says the site is busy and
//            to come back tomorrow, and follows E5-AC2's rules (no inline script or style, no style= or on*=, no URL
//            to another origin), like the holding and maintenance pages.
//   F4-AC11: docs/RUNBOOK.md gains: setting and rotating SESSION_KEY, the admin delete command, the usage thresholds,
//            reading party counts, and the CPU time per message measured on staging.
// Readings: the busy page's source is src/site/busy.html (SPEC E "Interfaces": src/site holds the site's own pages).
// Every test name starts with its AC id. Run: node --test tests/unit/f4-static.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => (existsSync(path.join(ROOT, rel)) ? readFileSync(path.join(ROOT, rel), 'utf8') : '');

// ================================================================ AC1 the screen contract
const PARTY_TESTIDS = [
  'party-start',
  'party-links',
  'link-gm',
  'link-invite',
  'link-reset-gm',
  'link-reset-invite',
  'party-delete',
  'party-delete-confirm',
  'claim',
  'conn-state',
  'stale-banner',
  'signed-out',
  'party-missing',
  'party-busy',
];

/** The "Party mode" section of docs/TRACKER-UI.md: from its heading to the next heading of the same or higher level. */
function partySection() {
  const doc = read('docs/TRACKER-UI.md');
  const m = /^(#{2,3})\s+[^\n]*Party mode[^\n]*$/im.exec(doc);
  if (!m) return null;
  const rest = doc.slice(m.index + m[0].length);
  const next = new RegExp(`^#{1,${m[1].length}}\\s`, 'm').exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

test('F4-AC1 docs/TRACKER-UI.md has a "Party mode" section', () => {
  assert.ok(partySection() !== null, 'no "## Party mode" heading in docs/TRACKER-UI.md');
});

for (const id of PARTY_TESTIDS) {
  test(`F4-AC1 the Party mode section names the testid ${id}`, () => {
    const s = partySection() || '';
    assert.match(s, new RegExp('`' + id + '`'), `${id} is not listed (in backticks) in the Party mode section`);
  });
}

test('F4-AC1 claim is marked (many)', () => {
  const s = partySection() || '';
  const line = s.split('\n').find((l) => l.includes('`claim`')) || '';
  assert.match(line, /\(many\)/, line);
});

test('F4-AC1 the Party mode section names the hook window.__dccParty with status(), version(), dropSocket(), dropAfterNextSend()', () => {
  const s = partySection() || '';
  assert.match(s, /__dccParty/);
  for (const m of ['status', 'version', 'dropSocket', 'dropAfterNextSend'])
    assert.match(s, new RegExp(`\\b${m}\\(`), m);
});

// ================================================================ AC10 the busy page
const BUSY = 'src/site/busy.html';

test('F4-AC10 src/site/busy.html exists', () => {
  assert.ok(existsSync(path.join(ROOT, BUSY)), BUSY);
});

test('F4-AC10 the busy page says the site is busy and to come back tomorrow', () => {
  const text = read(BUSY)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ');
  assert.match(text, /\bbusy\b/i, text.slice(0, 200));
  assert.match(text, /\btomorrow\b/i, text.slice(0, 200));
});

test('F4-AC10 E5-AC2 the busy page has no inline script or style, no style= or on*= attribute, no URL to another origin', () => {
  const html = read(BUSY);
  assert.ok(html, BUSY);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'inline <script>');
  assert.doesNotMatch(html, /<style\b/i, '<style>');
  assert.doesNotMatch(html, /\sstyle\s*=/i, 'style=');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'on*=');
  assert.doesNotMatch(html, /(href|src|action)\s*=\s*["']?\s*(?:[a-z][a-z0-9+.-]*:)?\/\//i, 'URL to another origin');
  assert.match(html, /<link[^>]+rel=["']?stylesheet[^>]+href=["']?\/site\.css/i, 'uses the site stylesheet /site.css');
});

test('F4-AC10 the busy page carries no game name (no claude:search meta)', () => {
  assert.doesNotMatch(read(BUSY), /claude:search/i);
});

// ================================================================ AC11 the runbook
const RUNBOOK = () => read('docs/RUNBOOK.md');

test('F4-AC11 the runbook covers setting and rotating SESSION_KEY', () => {
  const r = RUNBOOK();
  assert.match(r, /SESSION_KEY/);
  assert.match(r, /wrangler secret put SESSION_KEY/);
  assert.match(r, /rotat/i);
});

test('F4-AC11 the runbook covers the admin delete command', () => {
  assert.match(RUNBOOK(), /admin-delete-party\.sh/);
});

test('F4-AC11 the runbook covers the usage thresholds (BUSY_SHARE and USAGE_LIMITS)', () => {
  const r = RUNBOOK();
  assert.match(r, /BUSY_SHARE/);
  assert.match(r, /USAGE_LIMITS/);
});

test('F4-AC11 the runbook covers reading party counts', () => {
  assert.match(RUNBOOK(), /part(y|ies) counts?|count(ing)? (the )?parties|number of parties/i);
});

test('F4-AC11 the runbook records the CPU time per message measured on staging', () => {
  const r = RUNBOOK();
  assert.match(r, /CPU time per message|CPU per message/i);
  assert.match(r, /\d+(\.\d+)?\s*(ms|µs|us)\b/, 'a measured value with its unit');
});
