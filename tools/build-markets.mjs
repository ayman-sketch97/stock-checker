// Builds data/markets.json for the Markets tab. Every block is fetched and checked on its own: a source that is down or unreadable leaves
// that block as { status: 'unavailable', reason } and the rest still publishes. Nothing is estimated and no forecast is ever filled in.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARKETS_VERSION, buildEvents, coverage, parseTreasuryCurve, curveSummary, parseVixCsv, vixSummary, buildReadings, BLS_SERIES, nextRelease, auctionsToSchedule, parseCensusRss, retailFromRss } from '../lib/markets.js';
import { SCHEDULE } from '../lib/markets-schedule.js';

const TREASURY_URL = (y) => `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${y}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${y}&page&_format=csv`;
const TREASURY_PAGE = 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates';
const VIX_URL = 'https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv';
const VIX_PAGE = 'https://www.cboe.com/tradable_products/vix/vix_historical_data/';
const BLS_URL = 'https://api.bls.gov/publicAPI/v1/timeseries/data/';
const BLS_PAGE = 'https://www.bls.gov/developers/';
const TD_URL = 'https://www.treasurydirect.gov/TA_WS/securities/upcoming?format=json';
const TD_PAGE = 'https://treasurydirect.gov/auctions/upcoming/';
const CENSUS_RSS = 'https://www.census.gov/economic-indicators/indicator.xml';
const CENSUS_PAGE = 'https://www.census.gov/economic-indicators/';

async function get(url, init = {}) {
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), 25000);
  try {
    const r = await fetch(url, { redirect: 'follow', signal: ctl.signal, ...init, headers: { 'User-Agent': 'stock-checker (educational, static site)', ...(init.headers || {}) } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(to); }
}
const fail = (e) => String((e && e.message) || e).slice(0, 80);

// fetchers can be replaced in tests
export async function buildMarkets({ now = new Date(), fetchers = {} } = {}) {
  const f = { text: get, ...fetchers };
  const year = now.getUTCFullYear();
  const out = { v: MARKETS_VERSION, builtAt: now.toISOString() };
  const retrieved = now.toISOString().slice(0, 10);

  // upcoming Treasury auctions (TreasuryDirect's published JSON feed, no key): dates only, merged into the calendar
  let auctionEntries = [];
  let auctionsNote = null;
  try {
    auctionEntries = auctionsToSchedule(JSON.parse(await f.text(TD_URL)), retrieved);
    if (!auctionEntries.length) auctionsNote = 'The Treasury auction feed returned no upcoming auctions.';
  } catch (e) { auctionsNote = 'Treasury auctions: ' + fail(e); }
  const events = buildEvents(SCHEDULE.concat(auctionEntries));
  out.events = { status: 'scheduled', list: events, coverage: coverage(SCHEDULE), auctions: auctionEntries.length ? { status: 'confirmed', count: auctionEntries.length, source: 'TreasuryDirect, upcoming auctions', sourceUrl: TD_PAGE, rights: 'US government data, public domain' } : { status: 'unavailable', reason: auctionsNote || 'No upcoming auctions in the feed.' }, note: 'Agency dates are copied from the agencies’ own release calendars; Treasury auctions come from the Treasury’s live upcoming-auctions feed. Forecasts are not available from a free official source, so none are shown.' };

  // yields and the curve (US government, public domain)
  try {
    let rows = null;
    for (const y of [year, year - 1]) {
      const t = await f.text(TREASURY_URL(y));
      const r = parseTreasuryCurve(t);
      if (r) { rows = rows ? rows.concat(r) : r; if (rows.length >= 200) break; }
    }
    if (rows) rows.sort((a, b) => (a.asOf < b.asOf ? 1 : -1));
    const s = curveSummary(rows);
    out.yields = s ? { status: 'confirmed', ...s, source: 'US Treasury, daily par yield curve', sourceUrl: TREASURY_PAGE, rights: 'US government data, public domain' } : { status: 'unavailable', reason: 'No readable Treasury file.' };
  } catch (e) { out.yields = { status: 'unavailable', reason: fail(e) }; }

  // VIX history (Cboe's published file)
  try {
    const s = vixSummary(parseVixCsv(await f.text(VIX_URL)));
    out.vix = s ? { status: 'confirmed', ...s, source: 'Cboe Global Markets, VIX daily history', sourceUrl: VIX_PAGE, rights: 'Cboe terms apply: licence check needed before this product is sold' } : { status: 'unavailable', reason: 'No readable VIX file.' };
  } catch (e) { out.vix = { status: 'unavailable', reason: fail(e) }; }

  // economic readings (BLS public API v1, no key)
  try {
    const body = JSON.stringify({ seriesid: BLS_SERIES, startyear: String(year - 2), endyear: String(year) });
    const json = JSON.parse(await f.text(BLS_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }));
    if (json.status !== 'REQUEST_SUCCEEDED') throw new Error('BLS: ' + String(json.status || 'no status').slice(0, 40));
    const list = buildReadings(json, BLS_PAGE).map((r) => ({ ...r, next: nextRelease(events, r.sched, now.getTime()) }));
    out.readings = { status: list.some((r) => r.status !== 'unavailable') ? 'confirmed' : 'unavailable', source: 'US Bureau of Labor Statistics', sourceUrl: BLS_PAGE, rights: 'US government data, public domain', list };
  } catch (e) { out.readings = { status: 'unavailable', reason: fail(e), list: [] }; }

  // retail sales (Census Bureau briefing-room feed, no key): an advance estimate, revised the next month
  try {
    const rss = retailFromRss(parseCensusRss(await f.text(CENSUS_RSS)));
    if (rss) {
      out.readings.list = (out.readings.list || []).concat([{
        id: 'retail', name: 'Retail sales', unit: 'percent', explain: 'How much people spent in shops and restaurants, compared with the month before.', agency: 'Census Bureau', sched: 'retail',
        forecast: null, sourceUrl: CENSUS_PAGE, rights: 'US government data, public domain', status: 'preliminary',
        latest: rss.latest, previous: rss.previous, publishedAt: rss.pubDate && !Number.isNaN(Date.parse(rss.pubDate)) ? new Date(rss.pubDate).toISOString().slice(0, 10) : null, next: nextRelease(events, 'retail', now.getTime()),
      }]);
      if (out.readings.status === 'unavailable') out.readings.status = 'confirmed';
    } else {
      out.readings.list = (out.readings.list || []).concat([{ id: 'retail', name: 'Retail sales', agency: 'Census Bureau', status: 'unavailable', reason: 'The Census feed did not have a readable retail sales figure.', forecast: null, sourceUrl: CENSUS_PAGE, latest: null, previous: null, next: nextRelease(events, 'retail', now.getTime()) }]);
    }
  } catch (e) {
    out.readings.list = (out.readings.list || []).concat([{ id: 'retail', name: 'Retail sales', agency: 'Census Bureau', status: 'unavailable', reason: fail(e), forecast: null, sourceUrl: CENSUS_PAGE, latest: null, previous: null, next: nextRelease(events, 'retail', now.getTime()) }]);
  }
  // GDP and PCE come from the BEA, which needs a free key that is not set up yet: said plainly, never filled in
  out.pending = [
    { id: 'gdp', name: 'GDP growth', reason: 'Needs a free BEA key (not set up yet). Shown as not available until then.' },
    { id: 'pce', name: 'PCE inflation', reason: 'Needs a free BEA key (not set up yet). Shown as not available until then.' },
  ];
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outDir = process.argv[2] || 'data';
  const m = await buildMarkets();
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'markets.json'), JSON.stringify(m));
  console.log('markets:', ['yields', 'vix', 'readings'].map((k) => `${k}=${m[k].status}`).join(' '), 'auctions=' + m.events.auctions.status);
}
