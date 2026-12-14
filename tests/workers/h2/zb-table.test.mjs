// SPEC Workstream ZB (second review pass) on the table app, in the Workers runtime (the `h2` project: SITE=table,
// APP=table, PARTY, a local D1 with the migrations, GM_EMAILS in the test config only):
//   ZB1-AC4 unknown paths answer 404 with a styled page in the site's style (fan notice included) that says
//           "Page not found" and links "Back to the front page" (notfound-home, to /); API paths keep their JSON errors.
//   ZB3-AC2 the server's default name for a new game (no name typed) is "New game" (was "New party").
// Written from docs/SPEC.md "Workstream ZB" and the Worker as it was before it (commit ccc5501); nothing here reads
// the ZB build. Every test name starts with the AC id it checks. Run: node build.mjs && npx vitest run --project h2
//
// Test writer's readings, where the spec leaves a detail open:
//   ZW1 "Unknown paths": paths no table page, page route or served file answers (the list below). The index files the
//       table refuses on purpose (/library/index.html and the like, H1-AC6) are not pinned here: they stay 404.
//   ZW2 "A styled page in the site's style": Content-Type text/html; the page links /site.css (the table front page's
//       stylesheet) and loads /js/notice.js, and has the footer[data-testid="fan-notice"] the notice script fills (the
//       browser half, tests/e2e/table/test_zb_table.py, checks it is shown). "Says Page not found": the text is in the
//       page's <h1> or <h2>. notfound-home is an <a href="/"> reading "Back to the front page". The table's E1 headers
//       (CSP included) are checked on every response by req() in ../access.mjs.
//   ZW3 "API paths keep their JSON errors": an unknown /api/ path answers 404 application/json { error: 'not_found' }.
//   ZW4 The name a new game gets is read back from /api/me (parties[].name) and the D1 parties row.
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { GM, call, fresh, me, newParty, q, useAccess } from './h2.mjs';

beforeAll(() => useAccess('kid-h2-zb'));
afterAll(() => vi.restoreAllMocks());

const UNKNOWN = ['/nothing-here', '/p/abc', '/b/xyz', '/foo/bar/', '/run', '/play/extra', '/tour/nothing-here.html'];

// Drops <script> and <style> blocks without a tag regex (CodeQL js/bad-tag-filter): from each opening tag to the
// '>' that ends its closing tag, found case-blind.
const dropBlocks = (html, tag) => {
  const low = html.toLowerCase();
  let out = '';
  let at = 0;
  for (;;) {
    const open = low.indexOf('<' + tag, at);
    if (open < 0) return out + html.slice(at);
    const close = low.indexOf('</' + tag, open);
    const end = close < 0 ? html.length : low.indexOf('>', close) + 1 || html.length;
    out += html.slice(at, open) + ' ';
    at = end;
  }
};
const strip = (html) =>
  dropBlocks(dropBlocks(html, 'script'), 'style')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

describe('ZB1-AC4 the table 404 page', () => {
  for (const path of UNKNOWN) {
    test(`ZB1-AC4 GET ${path}: 404 with the styled "Page not found" page (ZW1, ZW2)`, async () => {
      const r = await call('GET', path, { email: fresh('zb-nf') });
      expect(r.status, path).toBe(404);
      expect(r.res.headers.get('Content-Type') || '', `${path}: an HTML page, not plain text`).toMatch(/^text\/html/i);
      const html = r.text;
      expect(html, 'a whole HTML document').toMatch(/^\s*<!doctype html>/i);
      const heads = [...html.matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi)].map((m) => strip(m[1]));
      expect(heads, 'a heading says "Page not found"').toContain('Page not found');
      const link = html.match(/<a\b[^>]*data-testid="notfound-home"[^>]*>([\s\S]*?)<\/a>/i);
      expect(link, 'an <a data-testid="notfound-home">').toBeTruthy();
      expect(link[0], 'notfound-home goes to /').toMatch(/\bhref="\/"/);
      expect(strip(link[1]), 'notfound-home reads "Back to the front page"').toBe('Back to the front page');
      expect(html, 'the site stylesheet').toMatch(/<link[^>]+rel="stylesheet"[^>]+href="\/site\.css"/i);
      expect(html, 'the fan notice footer').toMatch(/<footer\b[^>]*data-testid="fan-notice"/i);
      expect(html, 'the notice script that fills it').toMatch(/<script[^>]+src="\/js\/notice\.js"/i);
    });
  }

  test('ZB1-AC4 the 404 page holds no "Not found" plain text body and names no path back (no reflection)', async () => {
    const path = '/zb-<b>probe</b>';
    const r = await call('GET', path, { email: fresh('zb-nf') });
    expect(r.status).toBe(404);
    expect(r.text).not.toBe('Not found');
    expect(r.text, 'the path is not echoed into the page').not.toContain('<b>probe</b>');
  });

  test('ZB1-AC4 ZW3 API paths keep their JSON errors', async () => {
    for (const path of ['/api/nothing', '/api/me/x', '/api/parties/abc']) {
      const r = await call('GET', path, { email: fresh('zb-api') });
      expect(r.status, path).toBe(404);
      expect(r.res.headers.get('Content-Type') || '', path).toMatch(/^application\/json/i);
      expect(r.json, path).toEqual({ error: 'not_found' });
    }
  });

  test('ZB1-AC4 the pages that exist are unchanged (200, not the 404 page)', async () => {
    for (const path of ['/', '/run/', '/play/', '/join/', '/library/', '/builder/', '/tour/']) {
      const r = await call('GET', path, { email: fresh('zb-ok') });
      expect(r.status, path).toBe(200);
      expect(r.text, path).not.toContain('data-testid="notfound-home"');
    }
  });
});

describe('ZB3-AC2 the default name of a new game', () => {
  test('ZB3-AC2 ZW4 POST /api/parties with no name: the game is called "New game"', async () => {
    const { partyId } = await newParty(GM, '{}');
    const rows = await q('SELECT name FROM parties WHERE id = ?', partyId);
    expect(rows).toEqual([{ name: 'New game' }]);
    const m = await me(GM);
    expect(m.status).toBe(200);
    expect(m.json.parties.find((p) => p.id === partyId)).toMatchObject({ name: 'New game' });
  });

  test('ZB3-AC2 a typed name is kept as typed (unchanged)', async () => {
    const { partyId } = await newParty(GM, JSON.stringify({ name: 'Saturday crew' }));
    expect(await q('SELECT name FROM parties WHERE id = ?', partyId)).toEqual([{ name: 'Saturday crew' }]);
  });
});
