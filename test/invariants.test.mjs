// Dataset invariants (4 Dec): the verdict a page SHOWS must obey the rules, on every published row.
// The gate text in index.html and lib/gate.js must be identical, a clean file passes with 0 violations, and a deliberately bad row is caught.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkScreenInvariants, shownVerdict, GATE_BUY } from '../lib/gate.js';
import { checkSite } from '../tools/check-site.mjs';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const norm = (t) => t.split('\n').map((l) => l.trim().replace(/^export /, '')).join('\n').trim();

test('the gate rules in index.html and lib/gate.js are identical', () => {
  const html = read('index.html');
  const m = /\/\/ GATE:BEGIN[^\n]*\n([\s\S]*?)\/\/ GATE:END/.exec(html);
  assert.ok(m, 'GATE markers are in index.html');
  const lib = read('lib/gate.js');
  const start = lib.indexOf('// A swing signal');
  const end = lib.indexOf('// What the page shows');
  assert.equal(norm(m[1]), norm(lib.slice(start, end)));
});

const FIELDS = ['ticker', 'price', 'verdict', 'fair', 'buyBelow', 'shariah', 'riskPct', 'status'];
const screenOf = (rows) => ({ fields: FIELDS, rows });
const good = [['KO', 60, 'BUY', 75, 70, 'pass', 0.05, 'watch'], ['AAPL', 200, 'WATCH', 210, 150, 'pass', null, 'watch'], ['XOM', 100, 'AVOID_SHARIAH', 90, 80, 'fail', null, 'watch']];
// every way a raw engine row can break a rule on its own: all of them must be fixed by the gate before they are shown
const raw = [
  ['MSFT', 467.11, 'BUY', 452.77, 384.85, 'pass', null, 'watch'],   // Buy above its buy price
  ['NFLX', 80, 'BUY', 95, 100, 'review', null, 'watch'],            // Buy with an unresolved halal check
  ['TSLA', 414, 'BUY', 32, 27, 'pass', null, 'watch'],              // fair value far from the price
  ['NEW', 50, 'BUY_STRONG', 80, 70, '', null, 'watch'],             // not screened
];

test('a clean file has 0 violations', () => {
  assert.deepEqual(checkScreenInvariants(screenOf(good)), []);
});

test('raw rows that break the rules are fixed by the gate: shown verdict is never a Buy for them, 0 violations', () => {
  assert.deepEqual(checkScreenInvariants(screenOf(raw)), []);
  for (const r of raw) assert.ok(!GATE_BUY.has(shownVerdict({ price: r[1], verdict: r[2], fair: r[3], buyBelow: r[4], shariah: r[5] })), `${r[0]} is not shown as a Buy`);
});

test('a deliberately bad row is caught when the gate is bypassed (a regression in the display rules fails the build)', () => {
  const v = checkScreenInvariants(screenOf(raw), (row) => row.verdict);
  assert.ok(v.some((x) => /MSFT: shows BUY at 467.11, above its buy price/.test(x)), v.join('|'));
  assert.ok(v.some((x) => /NFLX: shows BUY but its halal check is "review"/.test(x)), v.join('|'));
  assert.ok(v.some((x) => /TSLA: shows BUY although its fair value/.test(x)), v.join('|'));
  assert.ok(v.some((x) => /NEW: shows BUY_STRONG but its halal check is "not screened"/.test(x)), v.join('|'));
});

test('bad data is caught: a duplicate company, a price of zero, a missing field', () => {
  assert.ok(checkScreenInvariants(screenOf([good[0], good[0]])).some((x) => /KO: listed twice/.test(x)));
  assert.ok(checkScreenInvariants(screenOf([['ZZ', 0, 'WATCH', 10, 5, 'pass', null, 'watch']])).some((x) => /price 0 is not above zero/.test(x)));
  assert.ok(checkScreenInvariants({ fields: ['ticker'], rows: [['A']] }).some((x) => /field "price" is missing/.test(x)));
});

test('the build check fails a site folder whose screen.json breaks an invariant (and the gate is what keeps real data clean)', () => {
  const dir = fs.mkdtempSync('/tmp/inv-');
  fs.mkdirSync(`${dir}/data`, { recursive: true });
  const bad = screenOf([['ZZ', 0, 'WATCH', 10, 5, 'pass', null, 'watch']]);
  fs.writeFileSync(`${dir}/data/screen.json`, JSON.stringify(bad));
  const r = checkSite(dir, { commit: '', pins: { files: {} }, ignoreHidden: true });
  assert.ok(r.problems.some((p) => /screen.json invariant: ZZ: price 0/.test(p)), r.problems.join('|'));
});

test('the published fixture screen passes', () => {
  assert.deepEqual(checkScreenInvariants(JSON.parse(read('test/fixtures/screen.json'))), []);
});

// Today's real published data, when the test is given a file (CI runs it on the built site; set SCREEN_JSON to a path to check any file)
test('today\'s published data has 0 violations (when SCREEN_JSON is given)', { skip: !process.env.SCREEN_JSON }, () => {
  assert.deepEqual(checkScreenInvariants(JSON.parse(fs.readFileSync(process.env.SCREEN_JSON, 'utf8'))), []);
});
