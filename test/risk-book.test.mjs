// The combined-risk labels (display only): cap on total risk, per-sector limit, nothing removed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const a = src.indexOf('  const RISK_CAP');
const b = src.indexOf('  function riskCard');
assert.ok(a > 0 && b > a, 'riskBook source found');
const riskBook = new Function(src.slice(a, b) + '\nreturn riskBook;')();
const row = (t, sector, score, status = 'ready') => ({ ticker: t, sector, score, status });
test('keeps at most 6 at 0.5% and 2 per sector, labels the rest, removes nothing', () => {
  const rows = [row('A', 'S1', 90), row('B', 'S1', 80), row('C', 'S1', 70), row('D', 'S2', 60), row('E', 'S3', 55), row('F', 'S4', 54), row('G', 'S5', 53), row('H', 'S6', 52), row('W', 'S7', 99, 'watch')];
  const B = riskBook(rows, 0.005);
  assert.equal(B.ready, 8);
  assert.equal(B.maxN, 6);
  assert.equal(B.label.C, 'sector');
  assert.equal(B.kept, 6);
  assert.equal(B.label.H, 'total');
  assert.ok(Math.abs(B.worstPct - 0.03) < 1e-9);
  assert.ok(Math.abs(B.openPct - 0.04) < 1e-9);
  assert.equal(B.label.W, undefined);
  assert.deepEqual(B.corr, [['S1', 3]]);
});
test('no ready setups gives zero risk', () => {
  const B = riskBook([row('W', 'S', 80, 'watch')], 0.005);
  assert.equal(B.ready, 0); assert.equal(B.kept, 0);
});
