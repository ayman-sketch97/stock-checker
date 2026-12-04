import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCandles, applyTradeRules, prepare, analyzeTechnical, MAX_STOP_PCT } from '../lib/technical.js';

function rows(n = 300, seed = 3) {
  let x = 100, s = seed * 7919;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out = [];
  let d = Date.UTC(2025, 0, 1);
  while (out.length < n) {
    const dt = new Date(d); d += 864e5;
    if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
    const o = x; x = Math.max(5, x * (1 + (rnd() - 0.48) * 0.03));
    out.push({ date: dt.toISOString().slice(0, 10), o, h: Math.max(o, x) * 1.005, l: Math.min(o, x) * 0.995, c: x, v: 1e6 * (0.8 + rnd() * 0.4) });
  }
  return out;
}
const mk = (over = {}) => ({ ok: true, setup: { setup: 'pullback', status: 'active', entry: 100, stop: 95, riskPct: 0.05, ...over } });

test('clean candles pass', () => { const c = checkCandles(rows()); assert.equal(c.ok, true, c.problems.join('|')); });
test('a duplicate date is a problem', () => { const r = rows(); r[r.length - 5] = { ...r[r.length - 6] }; assert.equal(checkCandles(r).ok, false); });
test('missing candles are a problem', () => { const r = rows(); r.splice(r.length - 30, 8); const c = checkCandles(r); assert.equal(c.ok, false); assert.match(c.problems.join(), /missing/); });
test('invalid open/high/low/close is a problem', () => { const r = rows(); r[r.length - 3].h = r[r.length - 3].l * 0.9; assert.equal(checkCandles(r).ok, false); });
test('an impossible one-day move is a problem, a large one only a warning', () => {
  let r = rows(); r[r.length - 4].c *= 2.5; r[r.length - 4].h *= 2.5; r[r.length - 4].o *= 2.5;
  assert.equal(checkCandles(r).ok, false);
  r = rows(); r[r.length - 4].c *= 1.4; r[r.length - 4].h *= 1.4; r[r.length - 4].o *= 1.4;
  const c = checkCandles(r); assert.equal(c.ok, true); assert.ok(c.warnings.length > 0);
});
test('suspicious volume: a spike warns, no volume blocks', () => {
  let r = rows(); r[r.length - 2].v *= 100; assert.ok(checkCandles(r).warnings.some((w) => /volume/.test(w)));
  r = rows(); for (let k = 1; k <= 20; k++) r[r.length - k].v = 0; assert.equal(checkCandles(r).ok, false);
});
test('bad candles never give a signal', () => {
  const t = applyTradeRules(mk(), { candles: { ok: false, problems: ['duplicate candle for 2026-01-02'], warnings: [] } });
  assert.equal(t.setup.status, 'none'); assert.match(t.setup.noTrade, /^NO TRADE: the price data failed/);
});
test('the 10% stop rule rejects and never tightens', () => {
  const t = applyTradeRules(mk({ riskPct: 0.11, stop: 89 }), {});
  assert.equal(t.setup.status, 'none'); assert.equal(t.setup.noTrade, 'NO TRADE: required stop exceeds 10%.'); assert.equal(t.setup.stop, 89, 'the stop is left as it was');
  assert.equal(applyTradeRules(mk({ riskPct: MAX_STOP_PCT }), {}).setup.status, 'active', 'exactly 10% is allowed');
  assert.equal(applyTradeRules(mk({ riskPct: 0.0999 }), {}).setup.status, 'active');
});
test('earnings within 10 trading days block a new entry; 11 does not', () => {
  assert.equal(applyTradeRules(mk(), { earnings: { tradingDays: 10 } }).setup.status, 'none');
  assert.match(applyTradeRules(mk(), { earnings: { tradingDays: 3 } }).setup.noTrade, /earnings in 3 trading days/);
  assert.equal(applyTradeRules(mk(), { earnings: { tradingDays: 11 } }).setup.status, 'active');
});
test('unreadable earnings data marks the signal unverified, not blocked', () => {
  const t = applyTradeRules(mk(), { earningsKnown: false });
  assert.equal(t.setup.status, 'active'); assert.equal(t.setup.earningsUnverified, true);
  assert.equal(applyTradeRules(mk(), { earningsKnown: true }).setup.earningsUnverified, undefined);
});
test('a setup that is not a signal is left alone', () => {
  const t = applyTradeRules(mk({ status: 'none', riskPct: 0.3 }), { earnings: { tradingDays: 2 } });
  assert.equal(t.setup.noTrade, undefined);
});
test('prepare keeps the candle check, and the full analysis still works', () => {
  const P = prepare(rows()); assert.equal(P.dq.ok, true);
  assert.equal(analyzeTechnical(P).ok, true);
});
