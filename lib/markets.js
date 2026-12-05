// Markets tab data: pure functions only (no network, no clock unless one is passed in), so the tests can pin every rule.
// Sources are official US government pages and the Cboe's published VIX file. Nothing here invents a forecast, a reading or a time:
// a missing piece is returned as null and the page says "not available".
export const MARKETS_VERSION = 1;
export const TZ_US = 'America/New_York';
export const TZ_UAE = 'Asia/Dubai';

const p2 = (n) => String(n).padStart(2, '0');
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const round = (x, d) => (isNum(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// ---- time zones (daylight saving handled by the platform's time zone database, not by a fixed offset)
export function offsetMinutes(tz, ms) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms));
  const g = Object.fromEntries(parts.map((q) => [q.type, q.value]));
  const asUtc = Date.UTC(+g.year, +g.month - 1, +g.day, +g.hour, +g.minute, +g.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}
// "2026-12-10" + "08:30" in a zone -> UTC milliseconds. Null when the date or time is not a real one.
export function zonedToUtcMs(dateIso, hhmm, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso || '');
  const t = /^(\d{2}):(\d{2})$/.exec(hhmm || '');
  if (!m || !t) return null;
  const [y, mo, d, h, mi] = [+m[1], +m[2], +m[3], +t[1], +t[2]];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  if (new Date(wall).getUTCMonth() !== mo - 1) return null; // 31 February and the like
  let guess = wall - offsetMinutes(tz, wall) * 60000;
  guess = wall - offsetMinutes(tz, guess) * 60000; // second pass settles the hours around a clock change
  return guess;
}
export function formatIn(ms, tz) {
  if (!isNum(ms)) return null;
  const d = new Date(ms);
  const date = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(d);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(d);
  const iso = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const abbr = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(d).find((q) => q.type === 'timeZoneName');
  return { date, time, iso, zone: abbr ? abbr.value : tz };
}

// ---- what each kind of event is, in plain words (display text only, never advice)
export const KIND_EXPLAIN = {
  fomc: 'The US central bank sets its main interest rate. It affects borrowing costs, currencies and share prices worldwide.',
  cpi: 'The main US inflation measure: how fast everyday prices are rising.',
  ppi: 'Price changes at the factory and wholesale level, often an early sign of where consumer prices go next.',
  jobs: 'The monthly US jobs report: how many jobs the economy added or lost, and the unemployment rate. One of the most-watched releases.',
  retail: 'How much Americans spent in shops and restaurants: a read on the consumer, the biggest part of the US economy.',
  ecb: 'The European Central Bank sets interest rates for the euro area. It moves the euro and European markets.',
  boe: 'The Bank of England sets UK interest rates. It moves the pound and UK markets.',
  auction: 'The US government borrows by selling its bills, notes and bonds. The demand it finds shows in the yields it must pay.',
  gdp: 'The size and growth of the whole US economy.',
  pce: 'The inflation measure the Federal Reserve watches most closely.',
};

// ---- the calendar: each entry is copied from an official schedule page and keeps its source link and the day it was read.
// entry: { id, kind, name, date: 'YYYY-MM-DD', time: 'HH:MM' | null, tz, agency, sourceUrl, retrieved, timeNote? }
const TZ_PLACE = { 'America/New_York': 'New York', 'Europe/Berlin': 'Frankfurt', 'Europe/London': 'London' };
export function buildEvents(schedule) {
  const out = [];
  for (const e of schedule || []) {
    if (!e || !e.id || !e.name || !e.date || !e.sourceUrl) continue;
    const tz = e.tz || TZ_US;
    const ms = e.time ? zonedToUtcMs(e.date, e.time, tz) : null;
    if (e.time && ms === null) continue; // a time that is not real is dropped, never guessed
    const uae = ms !== null ? formatIn(ms, TZ_UAE) : null;
    const us = ms !== null ? formatIn(ms, tz) : null;
    out.push({
      id: e.id, kind: e.kind, name: e.name, agency: e.agency, status: 'scheduled',
      date: e.date, utc: ms !== null ? new Date(ms).toISOString() : null,
      uae: uae && { date: uae.date, time: uae.time, iso: uae.iso }, us: us && { date: us.date, time: us.time, zone: us.zone },
      dateLabel: ms === null ? formatIn(zonedToUtcMs(e.date, '12:00', 'UTC'), 'UTC').date : null, // weekday-style date when no hour is published
      usPlace: TZ_PLACE[tz] || tz, explain: KIND_EXPLAIN[e.kind] || null,
      timeNote: e.timeNote || null, sourceUrl: e.sourceUrl, retrieved: e.retrieved,
      forecast: null, // never estimated: shown as "Forecast: Not available"
    });
  }
  out.sort((a, b) => (a.utc || a.date + 'T23:59') < (b.utc || b.date + 'T23:59') ? -1 : 1);
  return out;
}
// the events in the next `days` days from now (an event still counts for the rest of its own day in New York)
export function upcoming(events, nowMs, days = 14) {
  const end = nowMs + days * 86400000;
  return (events || []).filter((e) => {
    const t = e.utc ? Date.parse(e.utc) : Date.parse(e.date + 'T23:59:00Z');
    return t >= nowMs && t <= end;
  });
}
// the last day each agency's published schedule covers (so the page can say when the calendar runs out)
export function coverage(schedule) {
  const c = {};
  for (const e of schedule || []) { if (!c[e.agency] || e.date > c[e.agency].through) c[e.agency] = { through: e.date, sourceUrl: e.sourceUrl, retrieved: e.retrieved }; }
  return c;
}

// ---- US Treasury upcoming auctions (treasurydirect.gov's published JSON feed, no key): dates only, never a time
export function auctionsToSchedule(json, retrieved) {
  const out = [];
  const seen = new Set();
  for (const a of Array.isArray(json) ? json : []) {
    const day = String(a.auctionDate || a.competitiveAuctionCloseDate || '').slice(0, 10);
    const term = String(a.securityTerm || '').trim();
    const type = String(a.securityType || a.type || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !term || !type) continue;
    const id = `tsy-${day}-${`${term}-${type}`.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id, kind: 'auction', name: `US Treasury auction: ${term} ${type}`,
      date: day, time: null, tz: TZ_US, agency: 'US Treasury',
      sourceUrl: 'https://treasurydirect.gov/auctions/upcoming/', retrieved,
      timeNote: 'The Treasury auction feed lists the day only, not the hour.',
    });
  }
  return out;
}

// ---- Census Bureau economic briefing room RSS (no key): headline figures per indicator, as published
export function parseCensusRss(text) {
  const items = {};
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const b = m[1];
    const g = /<guid[^>]*>([^<]+)<\/guid>/.exec(b);
    const t = /<title>([^<]+)<\/title>/.exec(b);
    const d = /<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>/.exec(b);
    const p = /<pubDate>([^<]+)<\/pubDate>/.exec(b);
    if (g && d) items[g[1].trim()] = { title: t ? t[1].trim() : null, desc: d[1], pubDate: p ? p[1].trim() : null };
  }
  return items;
}
// the advance retail sales reading: latest and previous month-on-month change, exactly as the Census table lines state them
export function retailFromRss(items) {
  const it = items && items.retail_sales;
  if (!it || !it.desc) return null;
  const rows = [];
  const re = /([A-Z][a-z]+ \d{4})( \(r\))?:\s*([+\-]?\d+(?:\.\d+)?)(\*?)\s*% Change/g;
  let m;
  while ((m = re.exec(it.desc)) && rows.length < 4) rows.push({ period: m[1], revised: !!m[2], mom: Number(m[3]), star: m[4] === '*' });
  if (!rows.length || !Number.isFinite(rows[0].mom)) return null;
  const f = (v) => `${v >= 0 ? '+' : '\u2212'}${Math.abs(v).toFixed(1)}%`;
  const mk = (r) => ({ period: r.period + (r.revised ? ' (revised)' : ''), value: r.mom, text: `${f(r.mom)} on the month`, note: r.star ? 'The Census Bureau cannot be sure a change this small is not zero.' : null });
  return { latest: mk(rows[0]), previous: rows[1] ? mk(rows[1]) : null, pubDate: it.pubDate || null, sourceTitle: it.title || null };
}

// ---- US Treasury daily par yield curve (all maturities)
const CURVE_COLS = [['1 Mo', 1 / 12], ['2 Mo', 2 / 12], ['3 Mo', 0.25], ['4 Mo', 4 / 12], ['6 Mo', 0.5], ['1 Yr', 1], ['2 Yr', 2], ['3 Yr', 3], ['5 Yr', 5], ['7 Yr', 7], ['10 Yr', 10], ['20 Yr', 20], ['30 Yr', 30]];
const splitLine = (l) => l.split(',').map((x) => x.replace(/^"|"$/g, '').trim());
export function parseTreasuryCurve(text) {
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 3) return null;
  const head = splitLine(lines[0]);
  if (head[0] !== 'Date') return null;
  const idx = CURVE_COLS.map(([c, yrs]) => ({ label: c, years: yrs, i: head.indexOf(c) })).filter((x) => x.i >= 0);
  const need = ['2 Yr', '10 Yr', '3 Mo'];
  if (!need.every((n) => idx.some((x) => x.label === n))) return null;
  const rows = [];
  for (const l of lines.slice(1)) {
    const c = splitLine(l);
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(c[0] || '');
    if (!m) continue;
    const pts = {};
    for (const x of idx) { const v = Number(c[x.i]); if (c[x.i] !== '' && Number.isFinite(v) && v >= 0 && v < 30) pts[x.label] = v; }
    if (!need.every((n) => n in pts)) continue; // a day without the three anchor maturities is not used
    rows.push({ asOf: `${m[3]}-${m[1]}-${m[2]}`, pts });
  }
  if (rows.length < 2) return null;
  rows.sort((a, b) => (a.asOf < b.asOf ? 1 : -1));
  return rows;
}
export function curveSummary(rows) {
  if (!rows || rows.length < 2) return null;
  const [a, b] = rows;
  const points = CURVE_COLS.filter(([c]) => c in a.pts).map(([c, yrs]) => ({ label: c, years: round(yrs, 3), y: a.pts[c], prev: c in b.pts ? b.pts[c] : null }));
  const spread = (r) => round(r.pts['10 Yr'] - r.pts['2 Yr'], 2);
  const hist = rows.slice(0, 260).reverse().map((r) => ({ d: r.asOf, y2: r.pts['2 Yr'], y10: r.pts['10 Yr'], s: spread(r) }));
  const s = spread(a);
  const shape = s >= 0.25 ? 'Longer-term rates are above short-term rates (a normal curve).' : s <= -0.1 ? 'Short-term rates are above longer-term rates (an inverted curve).' : 'Short-term and longer-term rates are close (a flat curve).';
  return { asOf: a.asOf, prevAsOf: b.asOf, points, spread10y2y: s, prevSpread: spread(b), shape, history: hist };
}

// ---- VIX daily history (Cboe's published CSV: DATE,OPEN,HIGH,LOW,CLOSE with MM/DD/YYYY dates)
export function parseVixCsv(text) {
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 3) return null;
  const head = splitLine(lines[0]).map((x) => x.toUpperCase());
  const di = head.indexOf('DATE'), ci = head.indexOf('CLOSE');
  if (di < 0 || ci < 0) return null;
  const rows = [];
  for (const l of lines.slice(1)) {
    const c = splitLine(l);
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(c[di] || '');
    const v = Number(c[ci]);
    if (!m || !Number.isFinite(v) || v <= 0 || v > 200) continue; // a level outside 0 to 200 is a bad row, not a reading
    rows.push({ d: `${m[3]}-${m[1]}-${m[2]}`, close: v });
  }
  if (rows.length < 30) return null;
  rows.sort((a, b) => (a.d < b.d ? -1 : 1));
  return rows;
}
export function vixSummary(rows) {
  if (!rows || rows.length < 30) return null;
  const n = rows.length, last = rows[n - 1], prev = rows[n - 2];
  const yr = rows.slice(-252);
  const closes = yr.map((r) => r.close);
  const hi = Math.max(...closes), lo = Math.min(...closes);
  const below = closes.filter((x) => x < last.close).length;
  const level = last.close < 15 ? 'low (calm)' : last.close < 20 ? 'average' : last.close < 30 ? 'high (nervous)' : 'very high (fear)';
  return {
    asOf: last.d, last: round(last.close, 2), prev: round(prev.close, 2), prevAsOf: prev.d, high1y: round(hi, 2), low1y: round(lo, 2),
    pctOfYearBelow: round(below / closes.length, 3), level,
    history: yr.map((r) => ({ d: r.d, c: round(r.close, 2) })),
  };
}

// ---- BLS readings (api.bls.gov v1, no key): each series arrives newest first as { year, period: 'M10', value }
const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };
export function seriesOf(json, id) {
  const s = json && json.Results && Array.isArray(json.Results.series) ? json.Results.series.find((x) => x.seriesID === id) : null;
  if (!s || !Array.isArray(s.data)) return null;
  const rows = s.data.filter((r) => /^M(0[1-9]|1[0-2])$/.test(r.period || '') && num(r.value) !== null)
    .map((r) => ({ key: `${r.year}-${r.period.slice(1)}`, y: +r.year, m: +r.period.slice(1), v: num(r.value), prelim: /prelim/i.test((r.footnotes || []).map((f) => (f && f.text) || '').join(' ')) }));
  rows.sort((a, b) => (a.key < b.key ? 1 : -1));
  return rows.length ? rows : null;
}
export const periodLabel = (r) => `${MONTHS[r.m - 1]} ${r.y}`;
const at = (rows, k) => rows[k] || null;
const monthsBack = (rows, r, n) => rows.find((x) => x.y * 12 + x.m === r.y * 12 + r.m - n) || null;
const pctChange = (a, b) => (a && b && b.v > 0 ? round((a.v / b.v - 1) * 100, 2) : null);

// definitions: how each headline reading is computed from official series
export const READINGS = [
  { id: 'cpi', name: 'Consumer prices (CPI)', unit: 'percent', sa: 'CUSR0000SA0', nsa: 'CUUR0000SA0', kind: 'index', agency: 'BLS', sched: 'cpi', explain: 'How much more everyday goods and services cost than a month ago and a year ago.' },
  { id: 'corecpi', name: 'Core CPI (without food and energy)', unit: 'percent', sa: 'CUSR0000SA0L1E', nsa: 'CUUR0000SA0L1E', kind: 'index', agency: 'BLS', sched: 'cpi', explain: 'The same measure without food and energy, which jump around.' },
  { id: 'unemp', name: 'Unemployment rate', unit: 'percent', sa: 'LNS14000000', kind: 'rate', agency: 'BLS', sched: 'jobs', explain: 'Share of people who want a job and cannot find one.' },
  { id: 'payrolls', name: 'Jobs added (nonfarm payrolls)', unit: 'thousand jobs', sa: 'CES0000000001', kind: 'change', agency: 'BLS', sched: 'jobs', explain: 'How many jobs the economy added or lost in the month.' },
  { id: 'wages', name: 'Average hourly earnings', unit: 'percent', sa: 'CES0500000003', kind: 'index', agency: 'BLS', sched: 'jobs', explain: 'How fast pay per hour is rising.' },
  { id: 'ppi', name: 'Producer prices (PPI, final demand)', unit: 'percent', sa: 'WPSFD4', kind: 'index', agency: 'BLS', sched: 'ppi', explain: 'Price changes at the factory and wholesale level, before they reach shoppers.' },
];
export const BLS_SERIES = [...new Set(READINGS.flatMap((r) => [r.sa, r.nsa].filter(Boolean)))];

function readingAt(def, sa, nsa, k) {
  const r = at(sa, k);
  if (!r) return null;
  const base = { period: periodLabel(r), preliminary: r.prelim };
  if (def.kind === 'rate') return { ...base, value: r.v, text: `${r.v.toFixed(1)}%` };
  if (def.kind === 'change') {
    const p = at(sa, k + 1);
    if (!p) return null;
    const d = Math.round(r.v - p.v);
    return { ...base, value: d, text: `${d >= 0 ? '+' : '−'}${Math.abs(d).toLocaleString('en-US')}k jobs` };
  }
  const mom = pctChange(r, monthsBack(sa, r, 1));
  const src = nsa || sa; // year over year uses the not-seasonally-adjusted index where the BLS publishes it that way
  const cur = nsa ? at(nsa, nsa.findIndex((x) => x.key === r.key)) : r;
  const yoy = cur ? pctChange(cur, monthsBack(src, cur, 12)) : null;
  if (mom === null && yoy === null) return null;
  const f = (v) => (v === null ? 'n/a' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%`);
  return { ...base, mom, yoy, text: `${f(mom)} on the month, ${f(yoy)} on the year` };
}
export function buildReadings(json, sourceUrl) {
  return READINGS.map((def) => {
    const sa = seriesOf(json, def.sa);
    const nsa = def.nsa ? seriesOf(json, def.nsa) : null;
    const latest = sa ? readingAt(def, sa, nsa, 0) : null;
    const previous = sa ? readingAt(def, sa, nsa, 1) : null;
    const out = { id: def.id, name: def.name, unit: def.unit, explain: def.explain, agency: def.agency, sched: def.sched, forecast: null, sourceUrl };
    if (!latest) return { ...out, status: 'unavailable', reason: 'The BLS did not return a readable value for this series.', latest: null, previous: null };
    return { ...out, status: latest.preliminary ? 'preliminary' : 'confirmed', latest, previous };
  });
}
// which scheduled release each reading belongs to, so "next release" comes from the calendar and nothing else
export const SCHED_MATCH = { cpi: /^Consumer Price Index/, jobs: /^Employment Situation/, ppi: /^Producer Price Index/, retail: /^Retail sales/ };
export function nextRelease(events, sched, nowMs) {
  const re = SCHED_MATCH[sched];
  if (!re) return null;
  const e = (events || []).find((x) => re.test(x.name) && (x.utc ? Date.parse(x.utc) >= nowMs : Date.parse(x.date + 'T23:59:00Z') >= nowMs));
  return e ? { id: e.id, date: e.date, uae: e.uae, us: e.us } : null;
}
export { isNum };
