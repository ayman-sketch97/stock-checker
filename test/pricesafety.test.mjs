// Tests for the nightly build's price-data safety: backup source, sanity check, lateness, jump report, health card.
// Run: node --test test/pricesafety.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyFromYahoo, refuseDaily, getYahooDaily, tradingDaysLate, jumpsSince, priceDataCheck } from '../lib/pricesafety.js';

const mkChart = (n, last = 100, off = -18000) => {
  const ts = [], close = [];
  let t = Date.UTC(2025, 0, 6, 14, 30) / 1000; // a Monday, 9:30 New York
  for (let i = 0; i < n; i++) {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86400;
    ts.push(t); close.push(last - (n - 1 - i) * 0.01); t += 86400;
  }
  return { chart: { result: [{ meta: { gmtoffset: off }, timestamp: ts, indicators: { quote: [{ close, open: close, high: close, low: close, volume: close.map(() => 1000) }] } }] } };
};
const okFetch = (body) => async () => ({ ok: true, json: async () => body });

test('Yahoo series is read oldest first, dated in New York time, skipping empty bars', () => {
  const j = mkChart(3);
  j.chart.result[0].indicators.quote[0].close[1] = null;
  const d = dailyFromYahoo(j);
  assert.equal(d.length, 2);
  assert.equal(d[0].date, '2025-01-06');
  assert.ok(d[0].date < d[1].date);
  assert.deepEqual(dailyFromYahoo({}), []);
});
test('a good fallback series passes; wrong, short or unordered ones are refused with a reason', () => {
  const d = dailyFromYahoo(mkChart(300, 100));
  const fresh = { now: new Date(d[d.length - 1].date + 'T22:00:00Z') }; // same evening as the last bar: nothing is stale
  assert.equal(refuseDaily(d, 100, fresh), '');
  assert.equal(refuseDaily(d, 110, fresh), '');
  assert.match(refuseDaily(d, 200), /does not match/);
  assert.match(refuseDaily(d.slice(0, 50), 100), /only 50 bars/);
  assert.match(refuseDaily(d, 0), /no reference price/);
  assert.match(refuseDaily([...d].reverse(), 100), /out of order/);
});
test('getYahooDaily tries the second host when the first fails, and throws when both do', async () => {
  const calls = [];
  const f = async (url) => { calls.push(url); return calls.length === 1 ? { ok: false, status: 429 } : { ok: true, json: async () => mkChart(5) }; };
  const d = await getYahooDaily('AAPL', { fetchFn: f });
  assert.equal(d.length, 5);
  assert.match(calls[0], /query1/);
  assert.match(calls[1], /query2/);
  await assert.rejects(getYahooDaily('AAPL', { fetchFn: async () => ({ ok: false, status: 500 }) }));
  await assert.rejects(getYahooDaily('AAPL', { fetchFn: okFetch({}) }));
});
test('lateness counts weekdays after the close date, from 4:30pm New York', () => {
  const at = (iso) => new Date(iso);
  assert.equal(tradingDaysLate('2026-11-25', at('2026-11-26T03:15:00Z')), 0); // Wed 22:15 NY, Wed close is current
  assert.equal(tradingDaysLate('2026-11-25', at('2026-11-26T14:00:00Z')), 0); // Thu 9am NY, Thu not closed yet
  assert.equal(tradingDaysLate('2026-11-25', at('2026-11-27T14:00:00Z')), 1); // Fri 9am, Thursday missing (Thanksgiving)
  assert.equal(tradingDaysLate('2026-11-20', at('2026-11-25T03:15:00Z')), 2); // Fri close, Mon and Tue missing
  assert.equal(tradingDaysLate('2026-11-20', at('2026-11-23T03:15:00Z')), 0); // weekend: Friday is current
  assert.equal(tradingDaysLate(null), null);
  assert.equal(tradingDaysLate('yesterday'), null);
});
test('jump report lists only big moves, largest first, and ignores missing prices', () => {
  const j = jumpsSince({ A: 100, B: 40, C: 10, D: null, E: 5 }, { A: 101, B: 100, C: 30, D: 10 });
  assert.deepEqual(j.map((x) => x.t), ['C', 'B']);
  assert.equal(j[0].move, -0.667);
  assert.deepEqual(jumpsSince({}, {}), []);
});
test('price-data card: ok when current and clean, warns plainly otherwise, absent without stats', () => {
  assert.equal(priceDataCheck(undefined), null);
  const ok = priceDataCheck({ lateDays: 0, fallback: [], refused: 0, jumps: [], jumpCount: 0 });
  assert.equal(ok.status, 'ok');
  const bad = priceDataCheck({ lateDays: 3, fallback: ['AAA'], refused: 1, jumps: [{ t: 'ZZZ' }], jumpCount: 1 });
  assert.equal(bad.status, 'warn');
  assert.match(bad.text, /3 trading days behind/);
  assert.match(bad.text, /backup price source/);
  assert.match(bad.text, /ZZZ/);
  assert.equal(priceDataCheck({ lateDays: null }).status, 'warn');
  assert.equal(priceDataCheck({ lateDays: 1, fallback: [], refused: 0, jumpCount: 0 }).status, 'ok');
});

// ---- Edge cases added in the Dec 2026 maintenance pass. They pin what the code does today; no rule was loosened.
const bars = (n, c) => Array.from({ length: n }, (_, i) => ({ date: `2025-01-${String(i + 1).padStart(2, '0')}`, c }));
const rawChart = (ts, close, off = -18000) => ({ chart: { result: [{ meta: { gmtoffset: off }, timestamp: ts, indicators: { quote: [{ close, open: close, high: close, low: close, volume: close.map(() => 1) }] } }] } });
const T0 = Date.UTC(2025, 0, 6, 14, 30) / 1000;

test('Yahoo bars with a zero, negative, text or missing close are dropped, never turned into a price', () => {
  const d = dailyFromYahoo(rawChart([T0, T0 + 86400, T0 + 172800, T0 + 259200, T0 + 345600], [-1, 0, '5', null, 7]));
  assert.equal(d.length, 1);
  assert.equal(d[0].c, 7);
});
test('Yahoo series with more timestamps than closes (a missing session or cut-off reply) keeps only the real bars', () => {
  const d = dailyFromYahoo(rawChart([T0, T0 + 86400, T0 + 172800], [5]));
  assert.equal(d.length, 1);
  assert.equal(d[0].c, 5);
});
test('Yahoo bars given out of order come back sorted; a repeated date is refused by refuseDaily', () => {
  const d = dailyFromYahoo(rawChart([T0 + 86400, T0], [2, 1]));
  assert.deepEqual(d.map((x) => x.c), [1, 2]);
  const dup = dailyFromYahoo(rawChart([T0, T0 + 60, T0 + 86400], [1, 2, 3]));
  assert.match(refuseDaily(dup, 3, { minBars: 1 }), /out of order/);
});
test('a missing high, low, open or volume is filled from the close, never left empty or invented higher', () => {
  const j = rawChart([T0], [10]);
  j.chart.result[0].indicators.quote[0] = { close: [10] };
  const [b] = dailyFromYahoo(j);
  assert.deepEqual([b.o, b.h, b.l, b.c, b.v], [10, 10, 10, 10, 0]);
  assert.equal(dailyFromYahoo(rawChart([T0], [10], undefined))[0].date, '2025-01-06');
});
test('dates use the exchange offset, and fall back to UTC when Yahoo gives none', () => {
  const j = rawChart([Date.UTC(2025, 0, 7, 2, 0) / 1000], [5], -18000); // 21:00 the evening before in New York
  assert.equal(dailyFromYahoo(j)[0].date, '2025-01-06');
  delete j.chart.result[0].meta.gmtoffset;
  assert.equal(dailyFromYahoo(j)[0].date, '2025-01-07');
});
test('fallback price check: exactly 25% off passes, just over is refused, both directions', () => {
  const fresh = { minBars: 1, now: new Date('2025-01-03T22:00:00Z') };
  assert.equal(refuseDaily(bars(3, 125), 100, fresh), '');
  assert.match(refuseDaily(bars(3, 125.01), 100, fresh), /does not match/);
  assert.equal(refuseDaily(bars(3, 75), 100, fresh), '');
  assert.match(refuseDaily(bars(3, 74.9), 100, fresh), /does not match/);
});
test('fallback is refused when it is a split-sized mismatch with the screener price (2:1, 1:10, 10:1)', () => {
  for (const c of [200, 50, 1000, 10]) assert.match(refuseDaily(bars(3, c), 100, { minBars: 1 }), /does not match/);
});
test('fallback is refused with no usable reference price: zero, negative, NaN, undefined, null', () => {
  for (const ref of [0, -5, NaN, undefined, null]) assert.match(refuseDaily(bars(3, 100), ref, { minBars: 1 }), /no reference price/);
});
test('fallback is refused for a missing, empty or non-array series', () => {
  for (const d of [undefined, null, [], 'abc', {}]) assert.match(refuseDaily(d, 100), /only \d+ bars/);
});
test('the default minimum of 250 bars is enforced (249 refused, 250 passes)', () => {
  assert.match(refuseDaily(dailyFromYahoo(mkChart(249, 100)), 100), /only 249 bars/);
  const d250 = dailyFromYahoo(mkChart(250, 100));
  assert.equal(refuseDaily(d250, 100, { now: new Date(d250[d250.length - 1].date + 'T22:00:00Z') }), '');
});
test('jump report: exactly 40% is not listed, just over is; drops count the same as rises; bad input is ignored', () => {
  assert.deepEqual(jumpsSince({ A: 140 }, { A: 100 }), []);
  assert.equal(jumpsSince({ A: 140.1 }, { A: 100 })[0].t, 'A');
  assert.equal(jumpsSince({ A: 59 }, { A: 100 })[0].move, -0.41);
  assert.deepEqual(jumpsSince({ A: 0, B: -3, C: NaN, D: 50 }, { A: 10, B: 10, C: 10, D: 0 }), []);
  assert.deepEqual(jumpsSince(null, null), []);
  assert.deepEqual(jumpsSince({ A: 200 }, null), []);
  // a 2:1 split (price halves) and a 1:10 reverse split are both listed for a human to check
  assert.deepEqual(jumpsSince({ S: 50, R: 1000 }, { S: 100, R: 100 }).map((x) => x.t), ['R', 'S']);
});
test('lateness: a date in the future is 0 late, a bad format is unknown, and the 4:30pm New York cut-off is exact', () => {
  assert.equal(tradingDaysLate('2030-01-01', new Date('2026-12-08T12:00:00Z')), 0);
  assert.equal(tradingDaysLate('2026-12-07', new Date('2026-12-08T21:29:00Z')), 0); // 16:29 NY: Tuesday not final
  assert.equal(tradingDaysLate('2026-12-07', new Date('2026-12-08T21:31:00Z')), 1); // 16:31 NY: Tuesday should be in
  assert.equal(tradingDaysLate('', new Date()), null);
  assert.equal(tradingDaysLate(20261207, new Date()), null);
});
test('lateness: a stale date reaches the warn and the stop limits used by the build', async () => {
  const { LATE_WARN_DAYS, LATE_FAIL_DAYS } = await import('../lib/pricesafety.js');
  const now = new Date('2026-12-08T12:00:00Z'); // Tuesday morning New York
  assert.ok(tradingDaysLate('2026-12-04', now) >= 0);
  assert.ok(tradingDaysLate('2026-12-01', now) >= LATE_WARN_DAYS);
  assert.ok(tradingDaysLate('2026-11-20', now) >= LATE_FAIL_DAYS);
});
test('price-data card: every warning source alone turns it to warn, and the list is cut at 5 names', () => {
  const clean = { lateDays: 0, fallback: [], refused: 0, jumps: [], jumpCount: 0 };
  assert.equal(priceDataCheck({ ...clean, lateDays: 2 }).status, 'warn');
  assert.equal(priceDataCheck({ ...clean, fallback: ['A'] }).status, 'warn');
  assert.equal(priceDataCheck({ ...clean, refused: 1 }).status, 'warn');
  assert.equal(priceDataCheck({ ...clean, jumpCount: 1, jumps: [{ t: 'Z' }] }).status, 'warn');
  const many = priceDataCheck({ ...clean, fallback: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] });
  assert.match(many.text, /7 companies/);
  assert.match(many.text, /A, B, C, D, E, …/);
  assert.doesNotMatch(many.text, /F,/);
});
test('getYahooDaily: a thrown network error on host one falls through to host two; a reply with no bars is an error', async () => {
  let n = 0;
  const f = async () => { n++; if (n === 1) throw new Error('network down'); return { ok: true, json: async () => mkChart(4) }; };
  assert.equal((await getYahooDaily('BRK.B', { fetchFn: f })).length, 4);
  await assert.rejects(getYahooDaily('X', { fetchFn: async () => { throw new Error('boom'); } }), /boom/);
  await assert.rejects(getYahooDaily('X', { fetchFn: okFetch(mkChart(0)) }), /empty/);
});

// ---- Backup-series staleness (approved Dec 8 2026): a backup series that stopped days ago must not be used,
// even when its last close happens to sit inside the 25% tolerance. Staleness is checked last, after the input
// checks, so a bad series is still named for its worse problem first.
const week = (() => { // five recent weekdays ending Monday 7 Dec 2026
  const t0 = Date.UTC(2026, 11, 1, 14, 30) / 1000; // Tue 1 Dec 2026
  const ts = [0, 1, 2, 3, 6].map((i) => t0 + i * 86400); // Tue-Fri plus Mon 7 Dec
  return dailyFromYahoo(rawChart(ts, [10, 10, 10, 10, 10]));
})();
const monEve = new Date('2026-12-07T22:00:00Z'); // Monday 5pm New York: Monday's close is final

test('a backup series whose last bar is current passes the staleness check', () => {
  assert.equal(refuseDaily(week, 10, { minBars: 1, now: monEve }), '');
});
test('a backup series more than 4 trading days stale is refused, however close the price', () => {
  const r = refuseDaily(week, 10, { minBars: 1, now: new Date('2026-12-15T12:00:00Z') }); // 6 trading days later
  assert.match(r, /last bar is from 2026-12-07/);
  assert.match(r, /trading days old/);
});
test('the stale limit is a named option and defaults to the build stop limit (4 trading days)', () => {
  const fri = new Date('2026-12-11T22:00:00Z'); // 4 trading days after Monday: still allowed
  assert.equal(refuseDaily(week, 10, { minBars: 1, now: fri }), '');
  const mon = new Date('2026-12-14T22:00:00Z'); // 5 trading days after: refused by default
  assert.match(refuseDaily(week, 10, { minBars: 1, now: mon }), /trading days old/);
  assert.equal(refuseDaily(week, 10, { minBars: 1, now: mon, maxStaleDays: 10 }), '');
  assert.equal(refuseDaily(week, 10, { minBars: 1, now: monEve, maxStaleDays: 0 }), ''); // same day is 0 days old
  assert.match(refuseDaily(week, 10, { minBars: 1, now: new Date('2026-12-08T22:00:00Z'), maxStaleDays: 0 }), /trading days old/); // 1 day old with a 0 limit: refused
});
test('a backup series whose last bar has no valid date is refused', () => {
  const d = week.map((x) => ({ ...x }));
  d[d.length - 1] = { c: 10, date: 'not-a-date' };
  assert.match(refuseDaily(d, 10, { minBars: 1, now: monEve }), /no valid date|out of order/);
});
test('staleness never hides a worse problem: short, unordered and mismatched series are still named first', () => {
  const stale = new Date('2026-12-15T12:00:00Z');
  assert.match(refuseDaily(week.slice(0, 0), 10, { now: stale }), /only 0 bars/);
  assert.match(refuseDaily([...week].reverse(), 10, { minBars: 1, now: stale }), /out of order/);
  assert.match(refuseDaily(week, 500, { minBars: 1, now: stale }), /does not match/);
});

// ---- Nasdaq history cross-check (approved Dec 9 2026). On 9 Dec the main Nasdaq history came back with another
// company's prices for 11 companies (GIS 364.70 instead of 32.72, AZO 10.49 instead of 3,018.95, and so on) and the
// build published them. Now the main source gets the same 25% screener check the backup source already had.
import { screenerMismatch, historyChecked } from '../lib/pricesafety.js';
const nas = (c, n = 300) => ({ daily: bars(n, c), monthly: [] });

test('screenerMismatch: a Nasdaq series whose last close is far from the screener price is flagged, close ones pass', () => {
  assert.equal(screenerMismatch(bars(3, 100), 100), '');
  assert.equal(screenerMismatch(bars(3, 125), 100), '');
  assert.match(screenerMismatch(bars(3, 364.7), 33.7), /does not match the screener price/); // GIS on 9 Dec
  assert.match(screenerMismatch(bars(3, 10.49), 3036.74), /does not match/); // AZO on 9 Dec
  assert.equal(screenerMismatch(bars(3, 100), 0), ''); // no reference price: nothing to compare with, not flagged here
  assert.equal(screenerMismatch(bars(3, 100), null), '');
  assert.equal(screenerMismatch([], 100), ''); // no bars is a failure handled elsewhere, not a mismatch
});
test('historyChecked: a matching Nasdaq history is used as is, with no backup call', async () => {
  let backupCalls = 0;
  const r = await historyChecked('GIS', 33, { primary: async () => nas(32.7), backup: async () => { backupCalls++; return null; } });
  assert.equal(r.hist.daily.length, 300);
  assert.equal(r.mismatch, null);
  assert.equal(backupCalls, 0);
});
test('historyChecked: a mismatching Nasdaq history is never used; the checked backup takes its place and the mismatch is named', async () => {
  const r = await historyChecked('GIS', 33.7, { primary: async () => nas(364.7), backup: async () => ({ daily: bars(300, 33.2), fallback: 'Yahoo Finance' }) });
  assert.equal(r.hist.fallback, 'Yahoo Finance');
  assert.equal(r.hist.daily[299].c, 33.2);
  assert.match(r.mismatch, /GIS: .*does not match/);
});
test('historyChecked: mismatch and no backup means no history at all, never the wrong one', async () => {
  const r = await historyChecked('AZO', 3036, { primary: async () => nas(10.49), backup: async () => null });
  assert.equal(r.hist, null);
  assert.match(r.mismatch, /AZO/);
});
test('historyChecked: a Nasdaq failure still falls to the backup, and no reference price still uses Nasdaq unchecked', async () => {
  const r = await historyChecked('X', 50, { primary: async () => { throw new Error('429'); }, backup: async () => ({ daily: bars(300, 50), fallback: 'Yahoo Finance' }) });
  assert.equal(r.hist.fallback, 'Yahoo Finance');
  assert.equal(r.mismatch, null);
  const n = await historyChecked('Y', null, { primary: async () => nas(77), backup: async () => null });
  assert.equal(n.hist.daily[0].c, 77);
});
test('price-data card names companies whose Nasdaq series did not match the screener', () => {
  const c = priceDataCheck({ lateDays: 0, fallback: [], refused: 0, jumps: [], jumpCount: 0, mismatched: ['GIS: x', 'AZO: y'] });
  assert.equal(c.status, 'warn');
  assert.match(c.text, /2 companies?.*did not match/);
  assert.match(c.text, /GIS, AZO/);
  assert.equal(priceDataCheck({ lateDays: 0, fallback: [], refused: 0, jumps: [], jumpCount: 0, mismatched: [] }).status, 'ok');
});
