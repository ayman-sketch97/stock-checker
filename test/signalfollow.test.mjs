// Tests for the owner-approved (Dec 2026) measurement additions to the forward signal log: 5/10-day cutoffs,
// best/worst excursion, per-signal SPY comparison and kept lapsed signals. No signal or gate rule is touched.
// Run: node --test test/signalfollow.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { updateStock, trimLog, parseLog, emptyLog, LOG_FIELDS, LOG_VERSION, PROOF_H } from '../lib/signals.js';
import { prepare } from '../lib/technical.js';

const F = Object.fromEntries(LOG_FIELDS.map((k, j) => [k, j]));
const close = (a, b, tol, msg) => assert.ok(a !== null && Math.abs(a - b) <= tol, `${msg}: got ${a}, wanted about ${b}`);

// n weekdays from a Monday, flat at `px` unless `moves` says otherwise ({barIndex: close})
const series = (n, px = 100, moves = {}) => {
  const rows = [];
  let t = Date.UTC(2026, 0, 5) / 1000; // a Monday
  let c = px;
  for (let i = 0; i < n; i++) {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += 86400;
    if (moves[i] !== undefined) c = moves[i];
    rows.push({ date: new Date(t * 1000).toISOString().slice(0, 10), o: c, h: c + 1, l: c - 1, c, v: 1000 });
    t += 86400;
  }
  return rows;
};
const mkRec = (P, i, over = {}) => {
  const r = Array(LOG_FIELDS.length).fill(null);
  const set = (k, v) => { r[F[k]] = v; };
  set('ticker', 'T'); set('signal', P.dates[i]); set('setup', 'pullback'); set('fill', 'stop');
  set('entry', 100.5); set('maxEntry', 103.25); set('stop', 95); set('t1', 120); set('t2', 130);
  set('shariah', 'pass'); set('status', 'pending');
  for (const [k, v] of Object.entries(over)) set(k, v);
  return r;
};

test('5 and 10 trading day cutoffs fill in like the 20-day one, and stay null until their day comes', () => {
  const P = prepare(series(300));
  const { records } = updateStock([mkRec(P, 260), mkRec(P, 293)], P, null, {});
  const [a, b] = records;
  const flat = (100 - 100.5) / (100.5 - 95); // entry 100.5, still at 100 at every cutoff
  assert.equal(a[F.status], 'open');
  close(a[F.h5], flat, 0.001, 'h5'); // the marks are stored rounded to 3 decimals
  close(a[F.h10], flat, 0.001, 'h10');
  close(a[F.hR], flat, 0.001, 'hR');
  // signal at 293: 6 bars to the end, so only the 5-day cutoff has passed
  assert.equal(b[F.status], 'open');
  close(b[F.h5], flat, 0.001, 'young h5');
  assert.equal(b[F.h10], null);
  assert.equal(b[F.hR], null);
});

test('a trade stopped before a cutoff reports that cutoff at the exit, not null', () => {
  const P = prepare(series(300, 100, { 262: 93, 263: 93, 264: 93, 265: 93, 266: 93, 267: 93, 268: 93, 269: 93, 270: 93 })); // gaps through the stop on day 2
  const { records: [a] } = updateStock([mkRec(P, 260)], P, null, {});
  assert.equal(a[F.status], 'closed');
  close(a[F.R], (93 - 100.5) / 5.5, 0.001, 'gapped through the stop: out at the open below it');
  assert.equal(a[F.h5], a[F.R], 'h5 equals the trade: it ended first');
  assert.equal(a[F.h10], a[F.R], 'h10 equals the trade');
  assert.equal(a[F.hR], a[F.R], 'hR equals the trade');
});

test('best and worst excursion in R run from the fill to the exit, and freeze at the close', () => {
  const moves = {};
  for (let i = 262; i < 300; i++) moves[i] = 100;
  const P = prepare(series(300, 100, moves));
  // highs are close+1 and lows close-1 everywhere, so from entry 100.5 with risk 5.5: mfe = (101-100.5)/5.5, mae = (99-100.5)/5.5
  const { records: [a] } = updateStock([mkRec(P, 260)], P, null, {});
  close(a[F.mfeR], 0.5 / 5.5, 1e-3, 'best excursion');
  close(a[F.maeR], -1.5 / 5.5, 1e-3, 'worst excursion');
});

test('SPY over the same window each cutoff covers, and null when SPY has no such dates', () => {
  const P = prepare(series(300));
  const spy = { dates: [...P.dates], C: P.dates.map((_, i) => 500 + i) }; // rises 1 per bar
  const { records: [a] } = updateStock([mkRec(P, 260)], P, null, {}, spy);
  const f = 261; // filled the bar after the signal
  close(a[F.spy5], (500 + f + 5) / (500 + f) - 1, 1e-4, 'SPY to the 5-day cutoff');
  close(a[F.spy10], (500 + f + 10) / (500 + f) - 1, 1e-4, 'SPY to the 10-day cutoff');
  close(a[F.spy20], (500 + f + PROOF_H) / (500 + f) - 1, 1e-4, 'SPY to the 20-day cutoff');
  // no SPY passed: the marks are null, the h-marks still fill in
  const { records: [b] } = updateStock([mkRec(P, 260)], P, null, {});
  assert.equal(b[F.spy5], null);
  assert.notEqual(b[F.h5], null);
  // SPY missing the cutoff date: null for that window only
  const gappy = { dates: spy.dates.filter((d) => d !== P.dates[f + 5]), C: spy.C.slice(1) };
  const { records: [c] } = updateStock([mkRec(P, 260)], P, null, {}, gappy);
  assert.equal(c[F.spy5], null);
  assert.notEqual(c[F.spy10], null);
});

test('a signal that never fills is kept as lapsed, counted once, and folded away after 400 days', () => {
  const P = prepare(series(300));
  const never = mkRec(P, 260, { entry: 500, maxEntry: 501 }); // the price never reaches 500
  const { records, lapsed } = updateStock([never], P, null, {});
  assert.equal(lapsed, 1);
  assert.equal(records.length, 1);
  assert.equal(records[0][F.status], 'lapsed');
  assert.equal(records[0][F.fillDate], null);
  // a lapsed record is left alone on later nights
  const again = updateStock(records, P, null, {});
  assert.equal(again.lapsed, 0);
  assert.equal(again.records[0][F.status], 'lapsed');
  // trim drops it only once it is 400 days old, and does not count it again
  const log = { ...emptyLog(), records, lapsed: 1 };
  trimLog(log, '2026-03-01');
  assert.equal(log.records.length, 1);
  trimLog(log, '2029-06-01'); // the fixture's dates run into 2027, so this is past signal + 400 days
  assert.equal(log.records.length, 0);
  assert.equal(log.lapsed, 1);
});

test('version 1 logs still read, and are written back as version 2 with the new fields null', () => {
  const P = prepare(series(300));
  const old = Array(25).fill(null); // version 1 had 25 fields
  old[0] = 'T'; old[1] = P.dates[260]; old[2] = 'pullback'; old[9] = 'stop';
  old[4] = 100.5; old[5] = 103.25; old[6] = 95; old[7] = 120; old[8] = 130; old[11] = 'pass'; old[14] = 'pending';
  const log = parseLog({ version: 1, started: P.dates[0], updated: P.dates[259], records: [old], lapsed: 2, archived: { n: 1, wins: 1, sumR: 0.5 } });
  assert.equal(log.version, LOG_VERSION);
  assert.equal(log.records.length, 1);
  assert.equal(log.lapsed, 2);
  const { records: [a] } = updateStock(log.records, P, null, {});
  assert.equal(a[F.status], 'open');
  assert.equal(a.length, LOG_FIELDS.length);
  assert.notEqual(a[F.h5], null, 'an old record gains the new marks as it is followed');
  // a pending v1 signal that would lapse keeps its record
  const oldNever = [...old]; oldNever[1] = P.dates[270]; oldNever[4] = 500; oldNever[5] = 501;
  const { records: r2, lapsed } = updateStock([oldNever], P, null, {});
  assert.equal(lapsed, 1);
  assert.equal(r2[0][14], 'lapsed');
  // nonsense is still refused
  assert.equal(parseLog(null).records.length, 0);
  assert.equal(parseLog({ version: 9, records: [] }).records.length, 0);
});
