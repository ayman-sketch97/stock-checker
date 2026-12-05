import test from 'node:test';
import assert from 'node:assert/strict';
import { zonedToUtcMs, formatIn, buildEvents, upcoming, coverage, parseTreasuryCurve, curveSummary, parseVixCsv, vixSummary, seriesOf, buildReadings, nextRelease, auctionsToSchedule, parseCensusRss, retailFromRss, TZ_US, TZ_UAE } from '../lib/markets.js';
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
    assert.match(s.sourceUrl, /^https:\/\/(www\.)?(bls\.gov|bea\.gov|federalreserve\.gov|census\.gov|ecb\.europa\.eu|bankofengland\.co\.uk)\//, s.id);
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
  assert.deepEqual(u, ['fed-fomc-2026-12', 'bls-cpi-2026-12', 'bls-ppi-2026-12', 'census-retail-2026-12', 'boe-rate-2026-12', 'ecb-rate-2026-12']);
  assert.ok(!upcoming(ev, now, 14).some((e) => e.date < '2026-12-05'));
  const c = coverage(SCHEDULE);
  assert.equal(c.BLS.through, '2027-01-14'); assert.equal(c.BEA.through, '2026-12-23'); assert.equal(c['Census Bureau'].through, '2027-02-17'); assert.equal(c.ECB.through, '2027-12-16'); assert.equal(c['Bank of England'].through, '2027-12-16');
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

test('ECB and BoE: Frankfurt and London times convert to UAE, daylight saving handled in both', () => {
  const ev = buildEvents(SCHEDULE);
  const ecb = ev.find((x) => x.id === 'ecb-rate-2026-12'); // winter: Frankfurt UTC+1, so 2:15 PM is 5:15 PM in the UAE
  assert.equal(new Date(Date.parse(ecb.utc)).toISOString(), '2026-12-17T13:15:00.000Z');
  assert.equal(ecb.uae.time, '5:15 PM'); assert.equal(ecb.us.zone, 'GMT+1'); assert.equal(ecb.usPlace, 'Frankfurt');
  const ecbS = ev.find((x) => x.id === 'ecb-rate-2027-06'); // summer: Frankfurt UTC+2
  assert.equal(new Date(Date.parse(ecbS.utc)).toISOString(), '2027-06-10T12:15:00.000Z');
  assert.equal(ecbS.uae.time, '4:15 PM'); assert.equal(ecbS.us.zone, 'GMT+2');
  const boe = ev.find((x) => x.id === 'boe-rate-2026-12'); // winter: London UTC+0
  assert.equal(new Date(Date.parse(boe.utc)).toISOString(), '2026-12-17T12:00:00.000Z');
  assert.equal(boe.uae.time, '4:00 PM'); assert.equal(boe.us.zone, 'GMT'); assert.equal(boe.usPlace, 'London');
  const boeS = ev.find((x) => x.id === 'boe-rate-2027-07'); // summer: London UTC+1
  assert.equal(new Date(Date.parse(boeS.utc)).toISOString(), '2027-07-29T11:00:00.000Z');
  assert.equal(boeS.uae.time, '3:00 PM'); assert.equal(boeS.us.zone, 'GMT+1');
});

const TD = [
  { securityType: 'Bill', securityTerm: '13-Week', cusip: 'A1', competitiveAuctionCloseDate: '2026-12-07T00:00:00', issueDate: '2026-12-10T00:00:00' },
  { securityType: 'Note', securityTerm: '3-Year', cusip: 'A2', auctionDate: '2026-12-08T00:00:00' },
  { securityType: 'Bill', securityTerm: '13-Week', cusip: 'A3', competitiveAuctionCloseDate: '2026-12-07T00:00:00' }, // duplicate of the first
  { securityType: '', securityTerm: '', competitiveAuctionCloseDate: '' }, // an empty row is skipped
];
test('Treasury auctions: the upcoming feed becomes calendar entries with dates only, duplicates and bad rows dropped', () => {
  const es = auctionsToSchedule(TD, '2026-12-05');
  assert.equal(es.length, 2);
  assert.equal(es[0].date, '2026-12-07'); assert.equal(es[0].name, 'US Treasury auction: 13-Week Bill');
  assert.equal(es[0].time, null); assert.equal(es[0].agency, 'US Treasury'); assert.ok(es[0].sourceUrl); assert.ok(es[0].timeNote);
  const ev = buildEvents(SCHEDULE.concat(es));
  const a = ev.find((x) => x.id === es[0].id);
  assert.equal(a.uae, null); assert.equal(a.us, null); // no hour published: no time is invented
  assert.equal(a.dateLabel, 'Mon 7 Dec'); // but the date still shows the weekday style
  assert.equal(auctionsToSchedule('not json array', '2026-12-05').length, 0);
});

const RSS = `<?xml version="1.0"?><rss><channel>
<item><title>Advance Monthly Sales for Retail and Food Services</title><description><![CDATA[U.S. retail and food services sales for October 2026 were $748.2 billion, up 0.2 percent (+/-0.4 percent)* from the previous month.<p><br>October 2026: +0.2* % Change<br>September 2026 (r): +0.8 % Change<br></p>]]></description><guid isPermaLink="false">retail_sales</guid><pubDate>Tue, 17 Nov 2026 08:30:00 -0500</pubDate></item>
<item><title>Other</title><description><![CDATA[nothing]]></description><guid>other</guid></item>
</channel></rss>`;
test('Census retail sales: latest and previous month changes, a star says the change could be zero, (r) says revised', () => {
  const items = parseCensusRss(RSS);
  assert.ok(items.retail_sales);
  const r = retailFromRss(items);
  assert.equal(r.latest.text, '+0.2% on the month'); assert.equal(r.latest.period, 'October 2026'); assert.ok(r.latest.note);
  assert.equal(r.previous.text, '+0.8% on the month'); assert.equal(r.previous.period, 'September 2026 (revised)'); assert.equal(r.previous.note, null);
  assert.equal(r.pubDate, 'Tue, 17 Nov 2026 08:30:00 -0500');
  assert.equal(retailFromRss({}), null);
  assert.equal(retailFromRss(parseCensusRss('<html>denied</html>')), null);
});

test('build: auctions join the calendar and retail sales joins the readings when the feeds answer', async () => {
  const m = await buildMarkets({ now: new Date('2026-12-05T08:00:00Z'), fetchers: { text: async (url) => {
    if (String(url).includes('treasurydirect.gov')) return JSON.stringify(TD);
    if (String(url).includes('census.gov')) return RSS;
    throw new Error('HTTP 503');
  } } });
  assert.equal(m.events.auctions.status, 'confirmed'); assert.equal(m.events.auctions.count, 2);
  assert.ok(m.events.list.some((e) => e.kind === 'auction' && e.date === '2026-12-07'));
  const r = m.readings.list.find((x) => x.id === 'retail');
  assert.ok(r); assert.equal(r.status, 'preliminary'); assert.equal(r.latest.text, '+0.2% on the month');
  assert.equal(r.next.date, '2026-12-16'); assert.equal(r.next.uae.time, '5:30 PM');
});
test('build: the retail feed alone does not hide a missing reading', async () => {
  const m = await buildMarkets({ now: new Date('2026-12-05T08:00:00Z'), fetchers: { text: async (url) => {
    if (String(url).includes('census.gov')) return '<html>Access Denied</html>';
    throw new Error('HTTP 503');
  } } });
  const r = m.readings.list.find((x) => x.id === 'retail');
  assert.ok(r); assert.equal(r.status, 'unavailable'); assert.equal(r.latest, null); assert.match(r.reason, /readable|503|Denied/i);
});

test('explainer: every event kind in the calendar explains itself in plain words', () => {
  for (const e of buildEvents(SCHEDULE)) assert.ok(e.explain && e.explain.length > 30, `${e.kind} has an explainer`);
  const a = auctionsToSchedule(TD, '2026-12-05');
  assert.ok(buildEvents(a)[0].explain); // auctions explain too
});
