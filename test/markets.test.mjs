import test from 'node:test';
import assert from 'node:assert/strict';
import { zonedToUtcMs, formatIn, buildEvents, upcoming, coverage, parseTreasuryCurve, curveSummary, parseVixCsv, vixSummary, seriesOf, buildReadings, nextRelease, TZ_US, TZ_UAE } from '../lib/markets.js';
import { SCHEDULE } from '../lib/markets-schedule.js';
import { buildMarkets } from '../tools/build-markets.mjs';

test('time zones: winter New York is UTC-5, UAE is UTC+4, so 8:30 AM is 5:30 PM in the UAE', () => {
  const ms = zonedToUtcMs('2026-12-10', '08:30', TZ_US);
  assert.equal(new Date(ms).toISOString(), '2026-12-10T13:30:00.000Z');
  const u = formatIn(ms, TZ_UAE);
  assert.equal(u.time, '5:30 PM'); assert.equal(u.iso, '2026-12-10');
});
test('daylight saving: summer New York is UTC-4, so the same 8:30 AM is 4:30 PM in the UAE', () => {
  const ms = zonedToUtcMs('2027-06-10', '08:30', TZ_US);
  assert.equal(new Date(ms).toISOString(), '2027-06-10T12:30:00.000Z');
  assert.equal(formatIn(ms, TZ_UAE).time, '4:30 PM');
});
test('daylight saving: the change days (US 2027-03-14 and 2027-11-07) convert on the right side of the clock change', () => {
  assert.equal(new Date(zonedToUtcMs('2027-03-12', '08:30', TZ_US)).toISOString(), '2027-03-12T13:30:00.000Z'); // Friday before: EST
  assert.equal(new Date(zonedToUtcMs('2027-03-15', '08:30', TZ_US)).toISOString(), '2027-03-15T12:30:00.000Z'); // Monday after: EDT
  assert.equal(new Date(zonedToUtcMs('2027-11-05', '08:30', TZ_US)).toISOString(), '2027-11-05T12:30:00.000Z'); // before: EDT
  assert.equal(new Date(zonedToUtcMs('2027-11-08', '08:30', TZ_US)).toISOString(), '2027-11-08T13:30:00.000Z'); // after: EST
  assert.equal(new Date(zonedToUtcMs('2027-03-14', '14:00', TZ_US)).toISOString(), '2027-03-14T18:00:00.000Z'); // the day itself, after 2 AM: EDT
});
test('a date or time that is not real gives no time, never a guess', () => {
  assert.equal(zonedToUtcMs('2026-02-31', '08:30', TZ_US), null);
  assert.equal(zonedToUtcMs('2026-12-10', '25:00', TZ_US), null);
  assert.equal(zonedToUtcMs('nope', '08:30', TZ_US), null);
  assert.equal(buildEvents([{ id: 'x', name: 'x', date: '2026-12-10', time: '99:99', tz: TZ_US, sourceUrl: 'u' }]).length, 0);
});
test('calendar: every entry has a source and a retrieved day, is a weekday, and has no forecast', () => {
  const ev = buildEvents(SCHEDULE);
  assert.equal(ev.length, SCHEDULE.length);
  for (const s of SCHEDULE) {
    assert.match(s.sourceUrl, /^https:\/\/(www\.)?(bls\.gov|bea\.gov|federalreserve\.gov)\//, s.id);
    assert.match(s.retrieved, /^\d{4}-\d{2}-\d{2}$/);
    const wd = new Date(s.date + 'T12:00:00Z').getUTCDay();
    assert.ok(wd >= 1 && wd <= 5, `${s.id} ${s.date} is a weekday`);
  }
  assert.ok(new Set(SCHEDULE.map((s) => s.id)).size === SCHEDULE.length, 'ids are unique');
  for (const e of ev) { assert.equal(e.forecast, null); assert.equal(e.status, 'scheduled'); assert.ok(e.uae && e.us); }
  const ids = ev.map((e) => e.utc);
  assert.deepEqual(ids, [...ids].sort(), 'sorted by time');
});
test('calendar: the FOMC decision day shows 2:00 PM New York as 11:00 PM in the UAE in winter, with the time note kept', () => {
  const e = buildEvents(SCHEDULE).find((x) => x.id === 'fed-fomc-2026-12');
  assert.equal(e.us.time, '2:00 PM'); assert.equal(e.uae.time, '11:00 PM'); assert.ok(e.timeNote);
});
test('next 14 days: only events inside the window, and coverage says where each agency runs out', () => {
  const ev = buildEvents(SCHEDULE);
  const now = Date.parse('2026-12-05T08:00:00Z');
  const u = upcoming(ev, now, 14).map((e) => e.id);
  assert.deepEqual(u, ['fed-fomc-2026-12', 'bls-cpi-2026-12', 'bls-ppi-2026-12']);
  assert.ok(!upcoming(ev, now, 14).some((e) => e.date < '2026-12-05'));
  const c = coverage(SCHEDULE);
  assert.equal(c.BLS.through, '2027-01-14'); assert.equal(c.BEA.through, '2026-12-23');
});

const CSV = (rows) => 'Date,"1 Mo","3 Mo","2 Yr","10 Yr","30 Yr"\n' + rows.join('\n');
test('Treasury curve: parses, ranks newest first, skips bad days, summarises spread and shape', () => {
  const t = CSV(['12/02/2026,"4.3","4.33","4.86","5.07","5.2"', '12/03/2026,"4.31","4.34","4.86","5.08","5.21"', '12/01/2026,"","4.3","4.8","5.0","5.1"', '11/30/2026,"4.3","4.3","","5.0","5.1"', 'garbage']);
  const rows = parseTreasuryCurve(t);
  assert.equal(rows.length, 3); assert.equal(rows[0].asOf, '2026-12-03');
  const s = curveSummary(rows);
  assert.equal(s.spread10y2y, 0.22); assert.match(s.shape, /flat/);
  assert.equal(s.points.find((p) => p.label === '10 Yr').prev, 5.07);
  assert.equal(parseTreasuryCurve('nope'), null);
  assert.equal(parseTreasuryCurve(CSV(['12/03/2026,"4","4","4","4","4"'])), null, 'one day is not enough to show a change');
});
test('VIX: bad rows are dropped, summary levels are described in words, too little data gives null', () => {
  const rows = ['DATE,OPEN,HIGH,LOW,CLOSE']; for (let i = 0; i < 40; i++) rows.push(`01/${String((i % 28) + 1).padStart(2, '0')}/${2025 + Math.floor(i / 28)},1,1,1,${14 + (i % 5)}`);
  rows.push('02/01/2026,1,1,1,-3', '02/02/2026,1,1,1,abc', '02/03/2026,1,1,1,500');
  const p = parseVixCsv(rows.join('\n'));
  assert.equal(p.length, 40);
  const s = vixSummary(p);
  assert.ok(s.last >= 14 && s.high1y >= s.last && s.low1y <= s.last); assert.ok(['low (calm)', 'average'].includes(s.level));
  assert.equal(parseVixCsv('DATE,OPEN,HIGH,LOW,CLOSE\n01/02/1990,1,1,1,17'), null);
});
const mk = (id, vals) => ({ seriesID: id, data: vals.map(([y, m, v, fn]) => ({ year: String(y), period: 'M' + String(m).padStart(2, '0'), value: String(v), footnotes: fn ? [{ text: fn }] : [{}] })) });
test('BLS readings: month and year changes, jobs added from levels, missing year-ago stays n/a, preliminary flagged, missing series unavailable', () => {
  const json = { Results: { series: [
    mk('CUSR0000SA0', [[2026, 10, 101], [2026, 9, 100], [2026, 8, 99]]), mk('CUUR0000SA0', [[2026, 10, 101], [2026, 9, 100], [2025, 10, 98], [2025, 9, 97]]),
    mk('LNS14000000', [[2026, 11, 4.0], [2026, 10, 4.1]]), mk('CES0000000001', [[2026, 11, 1000, 'preliminary'], [2026, 10, 1100], [2026, 9, 1050]]),
  ] } };
  const r = Object.fromEntries(buildReadings(json, 'u').map((x) => [x.id, x]));
  assert.equal(r.cpi.latest.mom, 1.0); assert.equal(r.cpi.latest.yoy, 3.06); assert.equal(r.cpi.previous.yoy, 3.09);
  assert.equal(r.unemp.latest.text, '4.0%'); assert.equal(r.unemp.previous.text, '4.1%');
  assert.equal(r.payrolls.latest.value, -100); assert.equal(r.payrolls.status, 'preliminary'); assert.equal(r.payrolls.previous.value, 50);
  assert.equal(r.corecpi.status, 'unavailable'); assert.equal(r.corecpi.latest, null);
  for (const x of Object.values(r)) assert.equal(x.forecast, null);
  const noYear = buildReadings({ Results: { series: [mk('CUSR0000SA0', [[2026, 10, 101], [2026, 9, 100]]), mk('CUUR0000SA0', [[2026, 10, 101], [2026, 9, 100]])] } }, 'u').find((x) => x.id === 'cpi');
  assert.equal(noYear.latest.yoy, null); assert.match(noYear.latest.text, /n\/a on the year/);
});
test('next release comes only from the calendar', () => {
  const ev = buildEvents(SCHEDULE); const now = Date.parse('2026-12-05T08:00:00Z');
  assert.equal(nextRelease(ev, 'cpi', now).date, '2026-12-10'); assert.equal(nextRelease(ev, 'jobs', now).date, '2027-01-08'); assert.equal(nextRelease(ev, 'nope', now), null);
});
test('build: every source down gives unavailable blocks with a reason, the calendar still publishes, GDP and PCE say why they are missing', async () => {
  const m = await buildMarkets({ now: new Date('2026-12-05T08:00:00Z'), fetchers: { text: async () => { throw new Error('HTTP 503'); } } });
  for (const k of ['yields', 'vix', 'readings']) { assert.equal(m[k].status, 'unavailable'); assert.match(m[k].reason, /503/); }
  assert.ok(m.events.list.length > 5); assert.equal(m.pending.length, 2);
});
test('build: unreadable data (an HTML error page with HTTP 200) is unavailable, not shown', async () => {
  const m = await buildMarkets({ now: new Date('2026-12-05T08:00:00Z'), fetchers: { text: async () => '<html>Access Denied</html>' } });
  assert.equal(m.yields.status, 'unavailable'); assert.equal(m.vix.status, 'unavailable'); assert.equal(m.readings.status, 'unavailable');
});
test('seriesOf ignores annual rows and non-numbers', () => {
  assert.equal(seriesOf({ Results: { series: [{ seriesID: 'A', data: [{ year: '2026', period: 'M13', value: '1' }, { year: '2026', period: 'M01', value: '-' }] }] } }, 'A'), null);
});
