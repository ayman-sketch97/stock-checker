// Tests for the Trade check: suggested levels and the odds from a stock's own past paths, and that the page carries the same code.
// Run: node --test test/tradecheck.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as T from '../lib/tradecheck.js';

// a steady climb with a small wobble: [date, open, high, low, close, volume]
const day = (i) => new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10);
const series = (n, f) => Array.from({ length: n }, (_, i) => { const c = f(i); return [day(i), c - 0.1, c + 0.5, c - 0.5, c, 1e6]; });
const wobble = series(260, (i) => 100 + i * 0.1 + Math.sin(i / 4) * 2);

test('too little history gives no levels and no odds, and says why', () => {
  const few = series(50, (i) => 100 + i);
  const s = T.tcSuggest(few);
  assert.equal(s.ok, false); assert.match(s.why, /Only 50 days/);
  assert.equal(T.tcOdds(few, 100, 95, 110).ok, false);
  assert.equal(T.tcSuggest(null).ok, false);
  assert.equal(T.tcSuggest([['x', 'a', 'b', 'c', 'd', 1]]).ok, false);
});
test('suggested levels are ordered, based on real candles, and explained in words', () => {
  const s = T.tcSuggest(wobble);
  assert.equal(s.ok, true);
  assert.equal(s.entry, Math.round(wobble[259][4] * 100) / 100);
  assert.ok(s.stop < s.entry && s.entry < s.target);
  const atr = s.atr;
  const d = (s.entry - s.stop) / atr;
  assert.ok(d >= 0.95 && d <= 3.55, 'stop is between 1 and 3.5 ATR away: ' + d);
  assert.match(s.stopBasis, /ATR/); assert.match(s.targetBasis, /ATR|risk/);
  assert.match(s.caveat, /not a forecast/); assert.match(s.caveat, /no proven edge/); assert.match(s.caveat, /reference only/);
});
test('a rough swing low becomes the stop, just below it', () => {
  const cs = series(200, (i) => 100 + i * 0.05);
  cs[190] = [day(190), 108.6, 108.9, 107.2, 108.6, 1e6]; // a clear swing low of 107.2
  const s = T.tcSuggest(cs);
  assert.ok(s.stop < 107.2 && s.stop > 103, String(s.stop));
  assert.match(s.stopBasis, /swing low \(107\.20/);
});
test('odds: a flat stock never moves, so every start day reaches neither', () => {
  const flat = series(200, () => 100).map((c) => [c[0], 100, 100.2, 99.8, 100, 1e6]);
  const o = T.tcOdds(flat, 100, 95, 110);
  assert.equal(o.ok, true); assert.equal(o.neither, 1); assert.equal(o.target, 0); assert.equal(o.stop, 0);
});
test('odds: a steady riser reaches a near target before a far stop; counts add up and a double touch is the stop', () => {
  const up = series(200, (i) => 100 + i * 0.5);
  const o = T.tcOdds(up, 100, 90, 105, 40);
  assert.equal(o.ok, true);
  assert.equal(o.counts.target + o.counts.stop + o.counts.neither, o.n);
  assert.ok(o.target > 0.9);
  assert.equal(o.n, 200 - 40);
  const wide = series(200, (i) => 100).map((c) => [c[0], 100, 130, 70, 100, 1e6]);
  const w = T.tcOdds(wide, 100, 90, 110);
  assert.equal(w.stop, 1, 'a day that touches both lines counts as the stop first');
});
test('odds refuse impossible levels', () => {
  for (const [e, s, g] of [[100, 105, 110], [100, 95, 99], [NaN, 95, 110], [100, 95, null]]) assert.equal(T.tcOdds(wobble, e, s, g).ok, false);
});
test('the library imports nothing, and the page carries exactly the same code', () => {
  const src = fs.readFileSync(new URL('../lib/tradecheck.js', import.meta.url), 'utf8');
  assert.deepEqual([...src.matchAll(/^import .* from '(.*)';$/gm)].map((m) => m[1]), [], 'no imports');
  assert.ok(!/\bfetch\(|localStorage|document\.|XMLHttpRequest|Math\.random/.test(src), 'no network, storage, page access or randomness');
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const a = page.indexOf('// ---- tradecheck.js (start)');
  const b = page.indexOf('// ---- tradecheck.js (end)');
  assert.ok(a > 0 && b > a, 'the page has the tradecheck.js block');
  const inPage = page.slice(page.indexOf('\n', a) + 1, b).replace(/\s+$/, '').split('\n').map((l) => l.replace(/^  /, '')).join('\n');
  assert.equal(inPage, src.split('\nexport {')[0].replace(/\s+$/, ''));
});
