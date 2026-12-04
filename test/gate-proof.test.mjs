import test from 'node:test';
import assert from 'node:assert/strict';
import { liveProof, LOG_FIELDS, GATE } from '../lib/signals.js';

// 560 calendar days of SPY (+0.05% a day). A trade is filled every day from day 1 to day 520.
const N = 560;
const dates = Array.from({ length: N }, (_, i) => new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10));
const spy = { dates, C: dates.map((_, i) => 100 * 1.0005 ** i) };
function build({ n = 520, R = 1, regimeOf = (f) => (f % 3 === 0 ? 'down' : f % 3 === 1 ? 'mixed' : 'up'), tradeEvery = 1 } = {}) {
  const recs = [];
  for (let f = 1; f <= n; f += tradeEvery) {
    const r = Array(LOG_FIELDS.length).fill(null);
    const set = (k, v) => { r[LOG_FIELDS.indexOf(k)] = v; };
    set('ticker', 'T' + f); set('fillDate', dates[f]); set('status', 'open'); set('shariah', 'pass'); set('riskPct', 0.05);
    set('hR', R); set('regime', regimeOf(f));
    recs.push(r);
  }
  return { started: dates[0], records: recs };
}
const random = Object.fromEntries(dates.map((d) => [d, 0.001])); // a random stock earns 0.1% over the holding days
const ok = (p, key) => p.gate.rules.find((x) => x.key === key).met;

test('all seven requirements met: the gate opens', () => {
  const p = liveProof(build(), spy, { random, issues: [] });
  assert.equal(p.gate.rules.length, 8);
  for (const r of p.gate.rules) assert.equal(r.met, true, `${r.key}: ${r.detail}`);
  assert.equal(p.proven, true);
});
test('time and count alone never qualify', () => {
  // 14 months and 520 trades, but every trade loses to SPY and to the random baseline
  const p = liveProof(build({ R: -0.2 }), spy, { random, issues: [] });
  assert.ok(ok(p, 'time') && ok(p, 'count'));
  assert.equal(p.proven, false);
  assert.equal(ok(p, 'net'), false);
});
test('under 12 months or under 300 trades: closed', () => {
  assert.equal(liveProof(build({ n: 250 }), spy, { random, issues: [] }).proven, false); // 250 trades
  const young = { dates: dates.slice(0, 330), C: spy.C.slice(0, 330) }; // under 11 months of record
  const y = liveProof(build({ n: 300 }), young, { random, issues: [] });
  assert.equal(ok(y, 'time'), false); assert.equal(y.proven, false);
  assert.equal(liveProof(build({ tradeEvery: 3 }), spy, { random, issues: [] }).proven, false); // about 170 trades
});
test('only up markets: closed', () => {
  const p = liveProof(build({ regimeOf: () => 'up' }), spy, { random, issues: [] });
  assert.equal(ok(p, 'regimes'), false); assert.equal(p.proven, false);
});
test('no random baseline, or not ahead of it: closed', () => {
  assert.equal(liveProof(build(), spy, { issues: [] }).proven, false);
  assert.equal(ok(liveProof(build(), spy, { random: Object.fromEntries(dates.map((d) => [d, 0.2])), issues: [] }), 'random'), false);
});
test('an open critical issue, or unchecked issues: closed', () => {
  assert.equal(liveProof(build(), spy, { random, issues: ['screen.json: duplicate ticker'] }).proven, false);
  assert.equal(liveProof(build(), spy, { random }).proven, false);
});
test('costs: a result that is positive only before realistic costs does not pass', () => {
  // 0.02R on 5% risk = +0.1% before costs, but a 0.5% round trip makes it negative
  const p = liveProof(build({ R: 0.02 }), spy, { random: Object.fromEntries(dates.map((d) => [d, -0.05])), issues: [] });
  assert.equal(ok(p, 'net'), false); assert.equal(p.proven, false);
});
test('out-of-sample: a record that was good early and bad lately does not pass', () => {
  const rec = build();
  const hr = LOG_FIELDS.indexOf('hR');
  rec.records.forEach((r, k) => { r[hr] = k < 260 ? 3 : -0.5; });
  const p = liveProof(rec, spy, { random, issues: [] });
  assert.equal(ok(p, 'oos'), false); assert.equal(p.proven, false);
});
test('the thresholds are the approved ones', () => { assert.equal(GATE.minMonths, 12); assert.equal(GATE.minTrades, 300); });
