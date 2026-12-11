#!/usr/bin/env node
// Response-header check (spec E1-AC4): node scripts/check-headers.mjs <url> <site> [--header 'Name: value' ...]
//
// --header (any number of times) adds a request header, so a page behind Access can be checked with a test token
// (spec H7-AC2: e.g. --header 'Cf-Access-Jwt-Assertion: <token>' against a local table app). Nothing is printed of it.
//
// Fetches <url> once (redirects are not followed) and compares the response with securityHeaders(<site>):
// header names case-insensitively, values exactly. Any Access-Control-* header is also a problem (E1-AC3). An /api/
// URL must carry `Cache-Control: no-store, no-transform` instead of the pages' value (review-F3 decision 3, F4-AC11).
// Prints one line per problem on stdout (a summary goes to stderr).
// Exit 0: every header present and exact. Exit 1: at least one problem. Exit 2: bad arguments or network failure.
import { securityHeaders } from '../src/worker/headers.js';

const SITES = ['demo', 'table', 'staging'];
const USAGE = `usage: node scripts/check-headers.mjs <url> <${SITES.join('|')}> [--header 'Name: value' ...]`;

function usage(message) {
  console.error(`check-headers: ${message}\n${USAGE}`);
  process.exit(2);
}

const args = process.argv.slice(2);
const sendHeaders = new Headers();
for (let i = 2; i < args.length; i += 2) {
  const m =
    args[i] === '--header' && i + 1 < args.length ? /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):\s*(.*)$/.exec(args[i + 1]) : null;
  if (!m) usage(`unexpected argument: ${args[i]}`);
  sendHeaders.append(m[1], m[2]);
}
if (args.length < 2) usage('expected two arguments');
const [url, site] = args;
let parsed;
try {
  parsed = new URL(url);
} catch {
  usage(`not a URL: ${url}`);
}
if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') usage(`not an http(s) URL: ${url}`);
if (!SITES.includes(site)) usage(`unknown site: ${site}`);

let response;
try {
  response = await fetch(parsed, { redirect: 'manual', headers: sendHeaders });
} catch (error) {
  console.error(`check-headers: request to ${parsed.href} failed: ${error.cause?.message ?? error.message}`);
  process.exit(2);
}

const API_CACHE = 'no-store, no-transform';
const want = securityHeaders(site);
if (/^\/api\//.test(parsed.pathname)) want['Cache-Control'] = API_CACHE;

const problems = [];
for (const [name, expected] of Object.entries(want)) {
  const actual = response.headers.get(name);
  if (actual === null) problems.push(`missing ${name}`);
  else if (actual !== expected)
    problems.push(`wrong ${name}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}
for (const name of response.headers.keys()) {
  if (name.toLowerCase().startsWith('access-control-')) problems.push(`unexpected ${name}`);
}

for (const line of problems) console.log(line);
if (problems.length) {
  console.error(
    `check-headers: ${problems.length} problem(s) at ${parsed.href} (HTTP ${response.status}, site ${site})`,
  );
  process.exit(1);
}
console.log(`check-headers: ok, ${parsed.href} (HTTP ${response.status}, site ${site})`);
