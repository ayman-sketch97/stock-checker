// Tests for the paper bot: sizing, limits, costs, open trades and that the page carries exactly the same code.
// Run: node --test test/paperbot.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as P from '../lib/paperbot.js';

const rec = (o = {}) => ({ ticker: 'AAA', setup: 'pullback', score: 80, shariah: 'pass', status: 'closed', fillDate: '2026-11-02', fillPx: 10, stop: 9, exitDate: '2026-11-10', exitPx: 12, ...o });

test('a trade is sized so the stop loses 0.5% of the account', () => {
  const r = P.pbRun([rec()]);
  const t = r.trades[0];
  assert.equal(t.shares, 50); // 10,000 x 0.5% = 50 dollars of risk, 1 dollar a share
  assert.equal(t.risk, 50);
  assert.equal(t.gross, 100);
  assert.equal(t.cost, 2.5); // 0.5% of 500
  assert.equal(r.value, 10097.5);
  assert.equal(r.netReturn, 0.0098);
});
test('one stock never takes more than 10% of the account', () => {
  const t = P.pbRun([rec({ fillPx: 50, stop: 49.5, exitPx: 51 })]).trades[0]; // 0.5 a share would be 100 shares = 5,000
  assert.equal(t.shares, 20);
  assert.equal(t.capped, true);
});
test('at most 6 trades open, and 2 per sector; the rest are counted as skipped', () => {
  const many = Array.from({ length: 8 }, (_, i) => rec({ ticker: 'T' + i, score: 90 - i, exitDate: '2026-12-01' }));
  const r = P.pbRun(many, { sectorOf: (t) => 'S' + t });
  assert.equal(r.trades.length, 6);
  assert.equal(r.skipped, 2);
  assert.deepEqual(r.trades.map((t) => t.ticker), ['T0', 'T1', 'T2', 'T3', 'T4', 'T5']); // best score first
  const same = P.pbRun([rec({ ticker: 'A' }), rec({ ticker: 'B' }), rec({ ticker: 'C' })], { sectorOf: () => 'Tech' });
  assert.equal(same.trades.length, 2);
  assert.equal(same.skipped, 1);
});
test('a closed trade frees its slot for later days', () => {
  const r = P.pbRun([rec({ ticker: 'A', exitDate: '2026-11-05' }), rec({ ticker: 'B', fillDate: '2026-11-06', exitDate: '2026-11-12' })], { sectorOf: () => 'Tech', rules: { perSector: 1 } });
  assert.equal(r.trades.length, 2);
});
test('later trades are sized on the realised account', () => {
  const r = P.pbRun([rec({ ticker: 'A', exitPx: 20 }), rec({ ticker: 'B', fillDate: '2026-11-20', exitDate: '2026-11-25' })]);
  assert.equal(r.trades[1].risk, 52);
});
test('an open trade is marked at the latest close, or left out of the value when there is none', () => {
  const o = rec({ status: 'open', exitDate: null, exitPx: null });
  const a = P.pbRun([o], { lastPx: () => 12 });
  assert.equal(a.open.length, 1);
  assert.equal(a.unrealised, 97.5); // 50 x 2 - 2.5
  const b = P.pbRun([o]);
  assert.equal(b.open[0].marked, false);
  assert.equal(b.unrealised, 0);
});
test('worst drop is worked out from the realised value at each close', () => {
  const r = P.pbRun([rec({ ticker: 'A', exitDate: '2026-11-05', exitPx: 12 }), rec({ ticker: 'B', exitDate: '2026-11-08', exitPx: 8 })], { sectorOf: (t) => t });
  assert.ok(r.maxDrawdown > 0.009 && r.maxDrawdown < 0.011);
});
test('signals without a fill, or with a stop above the fill, are ignored; empty input is safe', () => {
  assert.equal(P.pbRun([rec({ fillDate: null }), rec({ stop: 11 }), null]).trades.length, 0);
  const e = P.pbRun([]);
  assert.equal(e.value, 10000);
  assert.equal(e.winRate, null);
  assert.equal(P.pbRun(undefined).trades.length, 0);
});
test('the halal tag is kept and never removes a trade', () => {
  const r = P.pbRun([rec({ shariah: 'fail' })]);
  assert.equal(r.trades.length, 1);
  assert.equal(r.trades[0].shariah, 'fail');
});
test('the page carries exactly the same code', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const m = html.match(/\/\* paperbot\.js begin \*\/\n([\s\S]*?)\n\s*\/\* paperbot\.js end \*\//);
  assert.ok(m, 'markers present');
  const lib = fs.readFileSync(new URL('../lib/paperbot.js', import.meta.url), 'utf8');
  const body = lib.split('\n').filter((l) => !l.startsWith('//')).join('\n').replace(/^export \{[^}]*\};?\s*$/m, '').trim();
  const norm = (s) => s.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  assert.equal(norm(m[1]), norm(body));
});
