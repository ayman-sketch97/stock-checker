// Builds the public website into site/: the page, one analysis file per company, the screener table, the
// track record (backtest and live signal log) and a search index.
// GitHub Actions runs this every weekday morning (US time), once the previous session's prices are final
// (.github/workflows/update-site.yml).
//
//   node tools/build-site.mjs                    every US-listed company worth $2B or more
//   node tools/build-site.mjs --only AAPL,MSFT   just these companies (for testing)
//   node tools/build-site.mjs --limit 40         only the 40 largest (for testing)
//   node tools/build-site.mjs --page-only        rebuild the page without fetching data
//   --log-file f.json   read the previous signal log from a file instead of the live site (testing)
//   --no-log            start the signal log empty (testing)
import fs from 'node:fs';
// Node's built-in HTTP client can throw an internal assertion when a server closes a connection badly (seen when Nasdaq starts
// refusing requests). That is one failed request, which the code already handles by retrying or using the backup source,
// so it must not end the whole nightly build. Anything else still stops the build.
process.on('uncaughtException', (e) => {
  if (e && e.code === 'ERR_ASSERTION' && /undici/.test(String(e.stack || ''))) { console.log('one network request failed inside Node (ignored): ' + String(e.message).split('\n')[0]); return; }
  console.error(e);
  process.exit(1);
});
import path from 'node:path';
import { checkScreenInvariants } from '../lib/gate.js';
import { runGuardedRecord, reasons as recordHoldReasons } from '../lib/record-write-guard.js';

process.env.STOCKCHECKER_BATCH = '1'; // no caches, polite pacing and retries in lib/data.js
const { getTickerIndex, getSubmissions, getCompanyFacts, getNasdaqScreener, getNasdaqHistory, getEarningsCalendar, normalizeTicker, batchStats } =
  await import('../lib/data.js');
const { analyze } = await import('../lib/engine.js');
const { redflagMetrics, redflagCard } = await import('../lib/redflags.js');
const { parseTreasuryCsv, TREASURY_URL } = await import('../lib/rates.js');
const { prepare, analyzeTechnical, techContextFrom, applyTradeRules, TECH_VERSION } = await import('../lib/technical.js');
const BT = await import('../lib/backtest.js');
const SG = await import('../lib/signals.js');
const SC = await import('../lib/scanner.js');
const REC = await import('../lib/records.js');
const { healthChecks } = await import('../lib/health.js');
const { POLICY_VERSION } = await import('../lib/policy.js');
const PS = await import('../lib/pricesafety.js');

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const MIN_CAP = Number(arg('--min-cap', 2e9));
const LIMIT = Number(arg('--limit', 0));
const ONLY = (arg('--only', '') || '').split(',').map(normalizeTicker).filter(Boolean);
// extra coverage: tickers listed in extra-coverage.json are always analyzed, even below the size cut-off.
// The file is committed, so a listed name is public like every covered company; the build logs only the count.
let extraList = [];
try { extraList = JSON.parse(fs.readFileSync(path.join(root, 'extra-coverage.json'), 'utf8')).tickers || []; } catch { /* no extra coverage */ }
const EXTRA = new Set(extraList.map(normalizeTicker).filter(Boolean));
const CONCURRENCY = Number(arg('--concurrency', 10));
const OUT = path.resolve(root, arg('--out', 'site'));
const PAGE_ONLY = args.includes('--page-only');
const SITE_URL = (process.env.SITE_URL || 'https://ayman-sketch97.github.io/stock-checker/').replace(/\/?$/, '/');
const LOG_FILE = arg('--log-file', '');
const NO_LOG = args.includes('--no-log');
const BT_YEARS = 5;
const RECENT_FILED = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10); // filings shown as news

// ---------------------------------------------------------------- the page
function buildPage() {
  fs.mkdirSync(OUT, { recursive: true });
  let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const swaps = [
    ["const MODE = 'server'; /*BUILD:MODE*/", "const MODE = 'static';"],
    ['/*SAFE-AREA*/', ':root { padding-top: env(safe-area-inset-top, 0px); padding-bottom: env(safe-area-inset-bottom, 0px); }'],
    ['<head>', '<head>\n<meta name="robots" content="noindex, nofollow">'],
  ];
  for (const [a, b] of swaps) {
    if (!html.includes(a)) throw new Error('page template changed: missing ' + a);
    html = html.replace(a, b);
  }
  fs.writeFileSync(path.join(OUT, 'index.html'), html);
  // self-hosted font (no font service sees who visits) and its licence
  fs.mkdirSync(path.join(OUT, 'fonts'), { recursive: true });
  for (const f of ['inter-var-latin.woff2', 'OFL.txt']) fs.copyFileSync(path.join(root, 'fonts', f), path.join(OUT, 'fonts', f));
  for (const f of ['favicon.svg', 'manifest.json', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'sw.js']) {
    fs.copyFileSync(path.join(root, f), path.join(OUT, f));
  }
  // unlisted: ask search engines not to index anything
  fs.writeFileSync(path.join(OUT, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
  fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
  // the chart library is served from this site (no third-party CDN); installed by the workflow
  const lwc = path.join(root, 'node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js');
  if (fs.existsSync(lwc)) {
    fs.mkdirSync(path.join(OUT, 'vendor'), { recursive: true });
    fs.copyFileSync(lwc, path.join(OUT, 'vendor/lightweight-charts.js'));
  } else console.log('note: lightweight-charts not installed; the Technical tab chart will not load from this build');
}

// ---------------------------------------------------------------- helpers
async function pool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}
const fmtTime = (d) => d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const rd = (x, d = 2) => (isNum(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
const metricOf = (res, key) => {
  for (const sec of Object.values(res.sections || {})) for (const m of sec) if (m.key === key) return isNum(m.value) ? m.value : null;
  return null;
};
// weekdays between two ISO dates (rough trading-day count: ignores holidays)
function weekdaysBetween(a, b) {
  let n = 0;
  const d = new Date(a + 'T00:00:00Z');
  const end = new Date(b + 'T00:00:00Z');
  while (d < end) {
    d.setUTCDate(d.getUTCDate() + 1);
    const w = d.getUTCDay();
    if (w !== 0 && w !== 6) n++;
  }
  return n;
}

async function previousLog() {
  if (NO_LOG) return SG.emptyLog();
  if (LOG_FILE) return SG.parseLog(JSON.parse(fs.readFileSync(LOG_FILE, 'utf8')));
  const url = `${SITE_URL}data/signals.json?t=${Date.now()}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'Cache-Control': 'no-cache' } });
      if (r.status === 404) return SG.emptyLog(); // first run
      if (!r.ok) throw new Error('status ' + r.status);
      return SG.parseLog(await r.json());
    } catch (e) {
      if (attempt === 2) throw new Error(`Could not read the live signal log (${e.message}); not publishing, so the log is not lost.`);
      await new Promise((res) => setTimeout(res, 5000));
    }
  }
}

// ---------------------------------------------------------------- main
buildPage();
if (PAGE_ONLY) {
  console.log('page written to', OUT);
  process.exit(0);
}

const started = new Date();
const dataDir = path.join(OUT, 'data');
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(path.join(dataDir, 'tech'), { recursive: true });
fs.mkdirSync(path.join(dataDir, 'tech-ext'), { recursive: true });
fs.mkdirSync(path.join(dataDir, 'redflags'), { recursive: true });
const rfAll = new Map(); // ticker -> { m, group }: accounting metrics, compared with peers once every company is read

const [{ byTicker }, screener, prevLog] = await Promise.all([getTickerIndex(), getNasdaqScreener(), previousLog()]);
// market gauge: S&P 500 ETF (used only to read the market's trend, never as a holding)
const prevLogStarted = prevLog.started || null;
let M = null;
// matched random entries for the real-money gate: for every day, the average return of buying every halal stock that day and holding it SG.PROOF_H days
const rndAcc = new Map();
try {
  M = prepare((await getNasdaqHistory('SPY', 20000, 3, 'etf')).daily);
} catch (e) {
  console.log('SPY history unavailable:', e.message);
}
const regimeAt = BT.regimeFinder(M);
let earnings = { byTicker: new Map(), days: 0, failures: 0 };
try {
  earnings = await getEarningsCalendar(60);
  console.log(`earnings calendar: ${earnings.byTicker.size} companies over ${earnings.days} weekdays (${earnings.failures} days failed)`);
} catch (e) {
  console.log('earnings calendar unavailable:', e.message);
}

// only common shares: skip notes, preferred shares, warrants, rights and similar listings
// (their screener "market value" is the parent company's, and the analysis would be wrong)
const NOT_COMMON = /\bnotes?\b|debentures?|preferred|\bwarrants?\b|\brights?\b|tangible equity|units?,? each consisting|%/i;
const logByTicker = new Map();
for (const r of prevLog.records) {
  const t = r[0];
  if (!logByTicker.has(t)) logByTicker.set(t, []);
  logByTicker.get(t).push(r);
}
const tracked = new Set(
  prevLog.records.filter((r) => r[SG.LOG_FIELDS.indexOf('status')] !== 'closed').map((r) => r[0])
); // open trades are followed even if the company drops below the size cut-off
const seen = new Set();
let universe = [];
for (const r of screener) {
  const t = normalizeTicker(r.symbol);
  if (NOT_COMMON.test(r.name)) continue;
  if (seen.has(t) || !byTicker.has(t) || !(r.price > 0)) continue;
  const wanted = ONLY.length ? ONLY.includes(t) : r.marketCap >= MIN_CAP || tracked.has(t) || EXTRA.has(t);
  if (!wanted) continue;
  seen.add(t);
  universe.push({ t, price: r.price, cap: r.marketCap, sector: r.sector, industry: r.industry, chg: r.pctChange });
}
universe.sort((a, b) => b.cap - a.cap);
if (LIMIT) universe = universe.slice(0, LIMIT);
console.log(`screener rows ${screener.length}; companies to analyze ${universe.length} (extra coverage: ${EXTRA.size})`);

const items = [];
const screen = [];
const btStocks = [];
const btTrades = [];
const newLog = new Map();
const priceDates = {};
const recordBarDates = new Map();
const failed = [];
const counts = {};
const breadth = { n: 0, above50: 0, above200: 0, highs: 0, lows: 0 };
let scannerFile = null;
const scanErrors = []; // stocks the scanner could not read (they are left out of it; nothing else is affected)
const scanPending = []; // swing scanner (stage 8): the stocks that have a setup of a kind it lists, ranked after relative strength is known
const rsData = []; // per backtested stock: trading days (yyyymmdd) and closes, for relative strength on past dates
let lapsed = 0;
let done = 0;

// Daily history gives the dated closing price, the chart, the backtest and the past-valuation comparison. It gets
// a short timeout, and if Nasdaq keeps failing (e.g. it slows down automated requests) the run carries on without it.
let historyFailsInARow = 0;
let historyOff = false;
// A second free source (lib/pricesafety.js) covers a company whose Nasdaq history failed, and only then. It is refused
// unless its latest close matches the screener's price, and any company served by it is named in the health report.
const fallbackUsed = new Set();
const fallbackRefused = [];
const nasdaqMismatch = []; // companies whose Nasdaq series did not match the screener price (9 Dec 2026 fix, lib/pricesafety.js)
async function backupHistory(t, refPrice) {
  if (!(refPrice > 0)) return null;
  try {
    const daily = await PS.getYahooDaily(t.replace(/\./g, '-'));
    const why = PS.refuseDaily(daily, refPrice);
    if (why) { fallbackRefused.push(`${t}: ${why}`); return null; }
    fallbackUsed.add(t);
    return { daily, monthly: monthlyOf(daily), fallback: 'Yahoo Finance' };
  } catch {
    return null;
  }
}
async function historyFor(t, refPrice = null) {
  const primary = async () => {
    if (historyOff) throw new Error('Nasdaq history is off for this run');
    try {
      const h = await getNasdaqHistory(t, 10000, 1);
      historyFailsInARow = 0;
      return h;
    } catch (e) {
      if (++historyFailsInARow >= 40 && !historyOff) {
        historyOff = true;
        console.log('Nasdaq price history keeps failing; trying the backup source for each company.');
      }
      throw e;
    }
  };
  // the Nasdaq series is checked against the screener price; a series that is not this company's is never used
  const { hist, mismatch } = await PS.historyChecked(t, refPrice, { primary, backup: () => backupHistory(t, refPrice) });
  if (mismatch) nasdaqMismatch.push(mismatch);
  return hist;
}
function monthlyOf(daily) {
  const m = new Map();
  for (const d of daily) m.set(d.date.slice(0, 7), { date: d.date, close: d.c });
  return [...m.values()];
}

async function one(u) {
  const rec = byTicker.get(u.t);
  const [submissions, facts, hist] = await Promise.all([getSubmissions(rec.cik), getCompanyFacts(rec.cik), historyFor(u.t, u.price)]);
  // use the latest daily close (dated) when we have it; the screener price can lag a session
  const lastBar = hist?.daily?.length ? hist.daily[hist.daily.length - 1] : null;
  const px = lastBar ? lastBar.c : u.price;
  if (lastBar) priceDates[lastBar.date] = (priceDates[lastBar.date] || 0) + 1;
  recordBarDates.set(u.t, lastBar?.date || null);
  const price = {
    source: hist?.fallback || 'Nasdaq',
    price: px,
    currency: 'USD',
    priceTime: lastBar ? `close on ${lastBar.date}` : `${fmtTime(started)}, last sale`,
    high52: null,
    low52: null,
    marketCapRef: u.cap * (px / u.price),
    monthly: hist?.monthly || [],
    splits: [],
    splitsKnown: false,
  };
  const res = analyze({ ticker: u.t, cik: rec.cik, listing: rec, submissions, facts, price, fetchedAt: started.toISOString() });
  const earn = earnings.byTicker.get(u.t) || null;
  if (res.ok) res.nextEarnings = earn;
  // the company's own news: notable filings of the last 120 days (lib/data.js, notableFilings)
  res.filings = submissions?.filings || [];
  fs.writeFileSync(path.join(dataDir, `${u.t}.json`), JSON.stringify(res));
  // accounting red-flag screen: own file, no effect on any score. A problem costs this one stock its card, never the build.
  try { if (res.ok) rfAll.set(u.t, { m: redflagMetrics(facts), group: String(res.sic || '').slice(0, 2), sic: res.sic || null, industry: res.industry || null }); } catch { /* no card for this stock */ }

  // everything that changes the run-wide totals is applied at the end, so a retry after an error cannot double-count
  let tech = null;
  let trades = [];
  let upd = null;
  let scanIn = null;
  const P = hist?.daily?.length ? prepare(hist.daily) : null;
  if (P) {
    tech = analyzeTechnical(P, techContextFrom(res));
    trades = BT.backtestStock(P, { years: BT_YEARS, regimeAt });
    tech.history = BT.stockHistory(trades);
    if (tech.ok) {
      if (earn) {
        const away = weekdaysBetween(tech.asOf, earn.date);
        tech.earnings = { ...earn, tradingDays: away, soon: away <= 10 };
      }
      tech.market = { regime: regimeAt(tech.asOf) };
      // owner-approved rules (2026-12-04): bad candles, a stop wider than 10% and earnings within 10 trading days turn the setup into "no trade"
      applyTradeRules(tech, { candles: P.dq, earnings: tech.earnings || null, earningsKnown: earnings.byTicker.size > 0 && earnings.failures <= 3 });
    }
    fs.writeFileSync(path.join(dataDir, 'tech', `${u.t}.json`), JSON.stringify(tech));
    // stage 8: weekly candles and Bollinger Bands for the chart, in their own file so the chart analysis above is unchanged
    // A problem here costs this one stock its weekly chart and its place in the scanner, and never the nightly build: the scanner is
    // an addition and the rest of the site does not depend on it.
    try {
      const wk = SC.weeklyAnalysis(hist.daily);
      fs.writeFileSync(path.join(dataDir, 'tech-ext', `${u.t}.json`), JSON.stringify({ v: SC.SCAN_VERSION, asOf: tech.ok ? tech.asOf : null, daily: SC.dailyBands(P.C), weekly: wk ? wk.chart : null }));
      scanIn = { wk: wk ? { ...wk, chart: undefined } : null, feats: SC.features(P), bars: P.n };
    } catch (e) {
      scanIn = null;
      scanErrors.push(`${u.t}: ${String(e && e.message || e).slice(0, 80)}`);
    }
    // live signal log for this stock
    const halalNow = res.ok && res.labels.shariah.status === 'pass';
    if (halalNow) {
      try {
        const from = prevLogStarted || '9999';
        for (let j = 1; j + SG.PROOF_H < P.n; j++) {
          if (P.dates[j] < from) continue;
          const ret = P.C[j + SG.PROOF_H] / P.C[j - 1] - 1;
          if (!Number.isFinite(ret)) continue;
          const a = rndAcc.get(P.dates[j]) || { sum: 0, n: 0 };
          a.sum += ret; a.n++; rndAcc.set(P.dates[j], a);
        }
      } catch { /* the baseline loses this stock; the gate stays closed without enough of it */ }
    }
    upd = SG.updateStock(logByTicker.get(u.t) || [], P, tech.ok && halalNow ? { setup: tech.setup, score: tech.score } : null, {
      ticker: u.t,
      verdict: res.ok ? res.verdict.code : null,
      shariah: res.ok ? res.labels.shariah.status : null,
      regime: tech.ok ? regimeAt(tech.asOf) : null,
    }, M ? { dates: M.dates, C: M.C } : null); // SPY, only for the per-signal measurement marks (owner-approved Dec 2026)
  }

  const code = res.ok ? res.verdict.code : 'NA:' + (res.reason || 'error');
  const item = [
    u.t,
    res.name || rec.name,
    res.ok ? res.verdict.code : '',
    res.ok ? res.labels.shariah.status : '',
    res.ok ? res.labels.quality.score : null,
    res.ok ? res.labels.valuation.label : '',
    Math.round(u.cap / 1e6),
    tech?.ok ? tech.setup.setup : '',
    tech?.ok ? tech.score : null,
  ];
  const ok = res.ok;
  const T = tech?.ok ? tech : null;
  const fair = ok ? res.fairValue?.base ?? null : null;
  const row = [
    u.t,
    res.name || rec.name,
    u.sector || '',
    u.industry || '',
    Math.round(u.cap / 1e6),
    rd(px),
    rd(u.chg, 4),
    ok ? res.verdict.code : '',
    ok ? res.labels.shariah.status : '',
    ok ? res.labels.quality.score : null,
    ok ? res.labels.health.score : null,
    ok ? res.labels.growth.score : null,
    ok ? res.labels.valuation.label : '',
    rd(fair),
    isNum(fair) && px > 0 ? rd(fair / px - 1, 3) : null,
    ok ? rd(res.pricePlan?.buyBelow ?? null) : null,
    ok ? rd(metricOf(res, 'pe'), 1) : null,
    ok ? rd(metricOf(res, 'pfcf'), 1) : null,
    ok ? rd(metricOf(res, 'roic'), 3) : null,
    ok ? rd(metricOf(res, 'rev_cagr'), 3) : null,
    ok ? rd(metricOf(res, 'fcf_margin'), 3) : null,
    ok && res.dividends?.pays ? rd(res.dividends.yield, 4) : ok ? 0 : null,
    T ? T.setup.setup : '',
    T ? T.setup.status : '',
    T ? T.score : null,
    T ? T.trend : '',
    T ? T.indicators.rsi : null,
    T ? T.perf.r1m : null,
    T ? T.perf.r3m : null,
    T ? T.perf.r6m : null,
    T ? T.perf.r12m : null,
    null, // relative strength percentile, filled in below
    T && T.levels.high52 ? rd(T.close / T.levels.high52 - 1, 3) : null,
    T ? T.indicators.atrPct : null,
    T ? T.setup.entry : null,
    T ? T.setup.stop : null,
    T ? T.setup.target1 : null,
    T ? T.setup.riskPct : null,
    earn ? earn.date : null,
    T?.history?.summary?.n || 0,
    T?.history?.summary?.n ? T.history.summary.avgR : null,
    ok && res.labels.shariah.status !== 'fail' ? rd(res.purification?.ratio ?? null, 4) : null,
    ok ? rd(res.pricePlan?.trimAbove ?? null) : null,
    T ? T.indicators.ema21 : null,
    // dividend safety: years paid in a row, share of free cash flow paid out (9 = free cash flow is negative), growth
    ok && res.dividends?.pays ? (res.dividends.yearsPaid ?? null) : null,
    ok && res.dividends?.pays ? (isNum(res.dividends.payoutFcf) ? rd(res.dividends.payoutFcf) : (metricOf(res, 'fcf_margin') ?? 1) <= 0 ? 9 : null) : null,
    ok && res.dividends?.pays ? rd(res.dividends.growth5y ?? null, 3) : null,
    // data quality: high, limited or insufficient (insufficient means the verdict is withheld)
    ok ? res.dataQuality?.level || null : null,
    // filings of the last 14 days, as 'date|form|8-K items' (the watchlist and the daily brief show them)
    (res.filings || []).filter((f) => f.filed >= RECENT_FILED).map((f) => `${f.filed}|${f.form}|${(f.items || []).join(',')}`),
  ];
  counts[code] = (counts[code] || 0) + 1;
  items.push(item);
  screen.push(row);
  if (P) {
    const si = btStocks.length;
    btStocks.push([u.t, res.ok ? res.labels.shariah.status : '']);
    rsData[si] = { d: Int32Array.from(P.dates, (x) => Number(x.replace(/-/g, ''))), c: Float64Array.from(P.C) };
    if (T && scanIn && (['pullback', 'breakout', 'reversal'].includes(T.setup.setup) || (T.setup.setup === 'trend' && T.trendLabel === 'Strong uptrend'))) {
      scanPending.push({
        si,
        ticker: u.t,
        name: res.name || rec.name,
        sector: u.sector || '',
        capM: Math.round(u.cap / 1e6),
        tech: { ...T, chart: { candles: T.chart.candles.slice(-2) }, history: undefined }, // only what the scanner reads
        ...scanIn,
        shariah: res.ok ? res.labels.shariah.status : '',
        dq: ok ? res.dataQuality?.level || null : null,
        earn: earn || null,
        earnDays: T.earnings ? T.earnings.tradingDays : null,
      });
    }
    for (const t of trades) if (!t.open) btTrades.push(BT.compactTrade(t, si));
    newLog.set(u.t, upd.records);
    lapsed += upd.lapsed;
  }
  if (tech?.ok) {
    breadth.n++;
    if (isNum(tech.indicators.sma50) && tech.close > tech.indicators.sma50) breadth.above50++;
    if (isNum(tech.indicators.sma200) && tech.close > tech.indicators.sma200) breadth.above200++;
    if (tech.close >= tech.levels.high52 * 0.98) breadth.highs++;
    if (tech.close <= tech.levels.low52 * 1.02) breadth.lows++;
  }
}
const SCREEN_FIELDS = [
  'ticker', 'name', 'sector', 'industry', 'capM', 'price', 'chg', 'verdict', 'shariah', 'quality', 'health', 'growth', 'valuation',
  'fair', 'upside', 'buyBelow', 'pe', 'pfcf', 'roic', 'revGrowth', 'fcfMargin', 'divYield', 'setup', 'status', 'techScore', 'trend',
  'rsi', 'r1m', 'r3m', 'r6m', 'r12m', 'rs', 'offHigh', 'atrPct', 'entry', 'stop', 't1', 'riskPct', 'earnings', 'btN', 'btAvgR', 'impure',
  'trimAbove', 'ema21', 'divYears', 'divFcf', 'divGrowth', 'dq', 'ev',
];

async function attempt(list, n) {
  const again = [];
  await pool(list, n, async (u) => {
    try {
      await one(u);
    } catch (e) {
      again.push({ ...u, err: String((e && e.message) || e).slice(0, 120) });
    }
    done++;
    if (done % 100 === 0) {
      console.log(`${done} done, ${Math.round((Date.now() - started) / 1000)}s, failures so far ${again.length}, ${JSON.stringify(batchStats)}`);
    }
  });
  return again;
}

let retry = await attempt(universe, CONCURRENCY);
if (retry.length) {
  console.log(`retrying ${retry.length} that failed`);
  done -= retry.length;
  retry = await attempt(retry, 2);
}
failed.push(...retry);

items.sort((a, b) => b[6] - a[6]);
screen.sort((a, b) => b[4] - a[4]);
const priceDate = Object.entries(priceDates).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

// ---- price safety (lib/pricesafety.js): how late is the data, and did any price jump since the last published build?
// Reported in the health card only. A build more than LATE_FAIL_DAYS trading days behind stops here, so nothing new is
// published and the live site keeps its last good version (the site's own pause rule then withholds advice).
const lateDays = PS.tradingDaysLate(priceDate);
let jumps = [];
if (!ONLY.length && !LIMIT) {
  try {
    const r = await fetch(`${SITE_URL}data/screen.json?t=${Date.now()}`, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(30000) });
    if (r.ok) {
      const prev = await r.json();
      const ti = prev.fields.indexOf('ticker');
      const pi = prev.fields.indexOf('price');
      const was = {};
      for (const row of prev.rows) was[row[ti]] = row[pi];
      const nowP = {};
      for (const row of screen) nowP[row[0]] = row[SCREEN_FIELDS.indexOf('price')];
      jumps = PS.jumpsSince(nowP, was);
    }
  } catch (e) {
    console.log('last published prices unavailable for the jump check:', e.message);
  }
  console.log(`price safety: ${lateDays === null ? 'no price date' : lateDays + ' trading day(s) late'}, backup source used for ${fallbackUsed.size}, refused for ${fallbackRefused.length}, Nasdaq series not matching the screener ${nasdaqMismatch.length}${nasdaqMismatch.length ? ' (' + nasdaqMismatch.slice(0, 12).map((x) => x.split(':')[0]).join(', ') + ')' : ''}, ${jumps.length} price move(s) over ${PS.JUMP_FLAG * 100}%`);
  // put each price jump on the company it names: the flag used to live only in the run-wide health card, so a
  // company page gave no sign its price had leapt since the last build. Data notes now carry it too.
  for (const j of jumps) {
    try {
      const f = path.join(dataDir, `${j.t}.json`);
      const c = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (!c.ok) continue;
      const w = `The price moved ${Math.abs(Math.round(j.move * 100))}% ${j.move >= 0 ? 'up' : 'down'} since the previous nightly build (was $${j.was}, now $${j.now}): likely a split or a data error, so check before relying on it.`;
      c.warnings = Array.isArray(c.warnings) ? c.warnings : [];
      if (!c.warnings.includes(w)) { c.warnings.push(w); fs.writeFileSync(f, JSON.stringify(c)); }
    } catch { /* one company's note never stops the build */ }
  }
  if (jumps.length) console.log(`price jump flags written to ${jumps.length} company page(s): ${jumps.slice(0, 8).map((j) => j.t).join(', ')}`);
  if (lateDays !== null && lateDays >= Number(process.env.STALE_FAIL_DAYS || PS.LATE_FAIL_DAYS)) {
    console.error(`::error::Price data is ${lateDays} trading days late (latest close ${priceDate}). Not publishing; the live site keeps its last good version.`);
    process.exit(1);
  }
}

// ---- relative strength: rank of the weighted 3/6/12-month return (recent months count most), 1 to 99
{
  const F = Object.fromEntries(SCREEN_FIELDS.map((k, j) => [k, j]));
  const scored = screen
    .map((row) => ({ row, w: [row[F.r3m], row[F.r6m], row[F.r12m]].every(isNum) ? 0.4 * row[F.r3m] + 0.3 * row[F.r6m] + 0.3 * row[F.r12m] : null }))
    .filter((x) => isNum(x.w))
    .sort((a, b) => a.w - b.w);
  scored.forEach((x, k) => (x.row[F.rs] = Math.max(1, Math.min(99, Math.round(((k + 0.5) / scored.length) * 100)))));
}

// ---- relative strength on each backtest signal day (same formula, ranked across every stock that traded that day)
{
  const idxOf = (arr, v) => {
    let lo = 0;
    let hi = arr.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] === v) return mid;
      if (arr[mid] < v) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  };
  const ranks = new Map();
  for (const t of btTrades) if (!ranks.has(t[2])) ranks.set(t[2], null);
  for (const day of ranks.keys()) {
    const vals = [];
    for (const s of rsData) {
      if (!s) continue;
      const j = idxOf(s.d, day);
      if (j >= 252) vals.push(BT.rsWeighted(s.c, j));
    }
    ranks.set(day, Float64Array.from(vals).sort());
  }
  for (const t of btTrades) {
    const s = rsData[t[0]];
    const j = s ? idxOf(s.d, t[2]) : -1;
    const sorted = ranks.get(t[2]);
    if (j < 252 || !sorted || sorted.length < 20) continue;
    const w = BT.rsWeighted(s.c, j);
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] < w) lo = mid + 1;
      else hi = mid;
    }
    t[9] = Math.max(1, Math.min(99, Math.round(((lo + 0.5) / sorted.length) * 100)));
  }
}

// ---- market picture
const market = { asOf: priceDate, regime: null, spy: null, breadth: null };
if (M) {
  const j = M.n - 1;
  const ret = (k) => (j - k >= 0 ? rd(M.C[j] / M.C[j - k] - 1, 4) : null);
  market.regime = regimeAt(M.dates[j]);
  market.spy = { date: M.dates[j], close: rd(M.C[j]), sma50: rd(M.s50[j]), sma200: rd(M.s200[j]), r1m: ret(21), r3m: ret(63), r12m: ret(252) };
}
if (breadth.n) {
  market.breadth = {
    n: breadth.n,
    above50: rd(breadth.above50 / breadth.n, 3),
    above200: rd(breadth.above200 / breadth.n, 3),
    highs: breadth.highs,
    lows: breadth.lows,
  };
}

// ---- swing scanner (stage 8): setup candidates from the chart analysis, kept only when every data gate passes and ranked by
// the fixed evidence checklist in lib/scanner.js. It reads the nightly numbers; it prices nothing and recommends nothing.
try {
  const F = Object.fromEntries(SCREEN_FIELDS.map((k, j) => [k, j]));
  scannerFile = SC.buildScanner({
    pending: scanPending,
    rsData,
    rsOf: new Map(screen.map((row) => [row[F.ticker], row[F.rs]])),
    weighted: BT.rsWeighted,
    calendar: { size: earnings.byTicker.size, failures: earnings.failures, days: earnings.days, from: earnings.from, to: earnings.to },
    regime: market.regime,
    priceDate,
    asOf: started.toISOString(),
    techVersion: TECH_VERSION,
    stocksWithChart: breadth.n,
  });
  console.log(`scanner: ${scannerFile.summary.listed} listed, ${scannerFile.summary.blocked} blocked by a data gate, earnings calendar ${scannerFile.earningsCalendar.status}`);
} catch (e) {
  // no scanner file is better than a wrong one: the page then says the scanner could not be loaded and lists nothing
  scannerFile = null;
  console.log(`::warning::swing scanner not built: ${String(e && e.message || e).slice(0, 200)}`);
}
if (scanErrors.length) console.log(`::warning::swing scanner could not read ${scanErrors.length} stock(s): ${scanErrors.slice(0, 5).join('; ')}`);

// ---- outputs
const index = {
  asOf: started.toISOString(),
  priceDate,
  minCap: MIN_CAP,
  count: items.length,
  fields: ['ticker', 'name', 'verdict', 'shariah', 'quality', 'valuation', 'marketCapMillions', 'techSetup', 'techScore'],
  items,
};
try {
  const byGroup = new Map();
  for (const [t, r] of rfAll) { if (r.group) { if (!byGroup.has(r.group)) byGroup.set(r.group, []); byGroup.get(r.group).push(t); } }
  for (const [t, r] of rfAll) {
    const mates = (byGroup.get(r.group) || []).filter((x) => x !== t).map((x) => rfAll.get(x).m);
    const card = redflagCard(r.m, mates, r.group ? `companies with SIC code starting ${r.group} in this run` : null);
    fs.writeFileSync(path.join(dataDir, 'redflags', `${t}.json`), JSON.stringify(card));
  }
} catch (e) { console.log('redflags skipped: ' + String(e && e.message || e).slice(0, 80)); }
// US Treasury yields (lib/rates.js): its own file. Any problem here leaves the site without the rates strip and nothing else.
try {
  let rates = null;
  for (const yr of [started.getUTCFullYear(), started.getUTCFullYear() - 1]) {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 20000);
    try {
      const r = await fetch(TREASURY_URL(yr), { signal: ctl.signal, headers: { 'User-Agent': 'stock-checker (educational, static site)' } });
      if (r.ok) rates = parseTreasuryCsv(await r.text());
    } finally { clearTimeout(to); }
    if (rates) break;
  }
  if (rates) fs.writeFileSync(path.join(dataDir, 'rates.json'), JSON.stringify({ v: 1, fetchedAt: started.toISOString(), source: 'US Treasury, daily par yield curve', url: 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates', ...rates }));
  else console.log('rates skipped: no readable Treasury file');
} catch (e) { console.log('rates skipped: ' + String(e && e.message || e).slice(0, 80)); }
// Markets tab (lib/markets.js, tools/build-markets.mjs): its own file, every block checked on its own. A failure here leaves the Markets tab
// without data and nothing else.
try {
  const { buildMarkets } = await import('./build-markets.mjs');
  const mk = await buildMarkets({ now: started });
  fs.writeFileSync(path.join(dataDir, 'markets.json'), JSON.stringify(mk));
  console.log('markets:', ['yields', 'vix', 'readings'].map((k) => `${k}=${mk[k].status}`).join(' '));
} catch (e) { console.log('markets skipped: ' + String(e && e.message || e).slice(0, 80)); }
fs.writeFileSync(path.join(dataDir, 'index.json'), JSON.stringify(index));
fs.writeFileSync(path.join(dataDir, 'screen.json'), JSON.stringify({ asOf: started.toISOString(), priceDate, techVersion: TECH_VERSION, market, fields: SCREEN_FIELDS, rows: screen }));
if (scannerFile) fs.writeFileSync(path.join(dataDir, 'scanner.json'), JSON.stringify(scannerFile));

// track record: site-wide backtest
{
  const all = btTrades.map(BT.expandTrade);
  const halal = all.filter((t) => btStocks[t.stock][1] === 'pass');
  // the filters the site suggests for swing signals: relative strength 70+ and a market that is not falling
  const strong = halal.filter((t) => t.rs >= 70 && t.regime !== 'down');
  const pack = (list, cost = BT.DEFAULT_COST) => ({
    overall: BT.summarize(list, cost),
    bySetup: BT.groupSummary(list, (t) => t.setup, BT.TRADED, cost),
    byRegime: BT.groupSummary(list, (t) => t.regime, BT.REGIMES, cost),
    byScore: BT.groupSummary(list, (t) => BT.scoreBucket(t.score), BT.SCORE_BUCKETS, cost),
    byRS: BT.groupSummary(list, (t) => BT.rsBucket(t.rs), BT.RS_BUCKETS, cost),
    byYear: BT.groupSummary(list, (t) => t.year, [...new Set(list.map((t) => t.year))].sort(), cost),
    histogram: BT.histogram(list, cost),
  });
  const COSTS = [BT.DEFAULT_COST, 0.005, 0.008];
  const firstSignal = btTrades.reduce((m, t) => Math.min(m, t[2]), 99999999);
  // benchmark: the same stocks bought on a random day and held as long, and the S&P 500 over each trade's days
  const mkt = M ? { d: Int32Array.from(M.dates, (x) => Number(x.replace(/-/g, ''))), c: Float64Array.from(M.C) } : null;
  const bench = (list) => BT.benchmarkTrades(list, rsData, mkt, firstSignal, 20211015);
  // portfolio replay (growth per year and worst fall) under stated rules, against SPY bought at the first fill.
  // Prices only on both sides: the trades' prices are not dividend-adjusted, and neither is SPY here.
  // 27 Nov 2026: 0.5% of the account per trade, matching the owner's swing risk limit (it was 1%; earlier Record numbers used 1%).
  const RULES = { risk: 0.005, maxPositions: 10, maxWeight: 0.2 };
  const port = (list) => (mkt ? Object.fromEntries([BT.DEFAULT_COST, 0.005, 0.008].map((c) => [String(c), BT.portfolioSim(list, Array.from(mkt.d), { ...RULES, cost: c })])) : null);
  const summary = {
    version: BT.BT_VERSION,
    asOf: priceDate,
    years: BT_YEARS,
    from: String(firstSignal),
    cost: BT.DEFAULT_COST,
    stocks: btStocks.length,
    buckets: BT.R_BUCKETS.map((b) => b.label),
    all: pack(all),
    halal: pack(halal),
    strong: pack(strong),
    costs: COSTS,
    benchmark: { all: bench(all), halal: bench(halal), strong: bench(strong) },
    portfolio: (() => {
      const p = { rules: RULES, all: port(all), halal: port(halal), strong: port(strong) };
      const from = p.halal && p.halal[String(BT.DEFAULT_COST)] ? p.halal[String(BT.DEFAULT_COST)].from : null;
      p.spy = mkt && from ? { price: BT.buyHold(Array.from(mkt.d), Array.from(mkt.c), from), total: null } : null;
      return p;
    })(),
    byCost: Object.fromEntries(COSTS.slice(1).map((c) => [String(c), { all: pack(all, c), halal: pack(halal, c), strong: pack(strong, c) }])),
  };
  fs.writeFileSync(path.join(dataDir, 'backtest-summary.json'), JSON.stringify(summary));
  fs.writeFileSync(
    path.join(dataDir, 'backtest.json'),
    JSON.stringify({ version: BT.BT_VERSION, asOf: priceDate, cost: BT.DEFAULT_COST, setups: BT.TRADED, regimes: BT.REGIMES, stocks: btStocks, fields: BT.COMPACT_FIELDS, trades: btTrades })
  );
  console.log(`backtest: ${all.length} trades over ${btStocks.length} stocks; all ${JSON.stringify(summary.all.overall)}`);
}

// track record: live signal log (stocks not processed this run keep their records unchanged)
let finalSignalRecords = null; // for the permanent record, below
{
  const log = { ...prevLog, records: [] };
  for (const [t, recs] of logByTicker) if (!newLog.has(t)) log.records.push(...recs);
  const SF = Object.fromEntries(SCREEN_FIELDS.map((k, j) => [k, j]));
  const rsNow = new Map(screen.map((row) => [row[SF.ticker], row[SF.rs]]));
  const L = Object.fromEntries(SG.LOG_FIELDS.map((k, j) => [k, j]));
  for (const recs of newLog.values()) {
    for (const r of recs) if (r[L.status] === 'pending' && r[L.rs] == null) r[L.rs] = rsNow.get(r[L.ticker]) ?? null;
    log.records.push(...recs);
  }
  log.lapsed = (prevLog.lapsed || 0) + lapsed;
  log.started = prevLog.started || priceDate;
  log.updated = priceDate;
  SG.trimLog(log, priceDate || started.toISOString().slice(0, 10));
  log.records.sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : a[0] < b[0] ? -1 : 1));
  // the gate for real money: have live trades, each followed for SG.PROOF_H trading days, beaten SPY over the same
  // days after costs, for enough months? (lib/signals.js, liveProof)
  const randomBase = {};
  for (const [d, a] of rndAcc) if (a.n >= 200) randomBase[d] = a.sum / a.n;
  let gateIssues = [];
  try { gateIssues = checkScreenInvariants({ fields: SCREEN_FIELDS, rows: screen }).slice(0, 5); } catch (e) { gateIssues = ['the data rules could not be checked']; }
  log.proof = SG.liveProof(log, M ? { dates: M.dates, C: M.C } : null, { random: randomBase, issues: gateIssues });
  fs.writeFileSync(path.join(dataDir, 'signals.json'), JSON.stringify(log));
  finalSignalRecords = log.records;
  // the stock, shortlist and portfolio pages read the gate from the backtest summary (written earlier in this run)
  const sp = path.join(dataDir, 'backtest-summary.json');
  if (fs.existsSync(sp)) {
    const s = JSON.parse(fs.readFileSync(sp, 'utf8'));
    s.liveProof = log.proof;
    fs.writeFileSync(sp, JSON.stringify(s));
  }
  console.log(`live record vs SPY: ${JSON.stringify(log.proof)}`);
  const st = SG.LOG_FIELDS.indexOf('status');
  const c = { pending: 0, open: 0, closed: 0 };
  for (const r of log.records) c[r[st]] = (c[r[st]] || 0) + 1;
  console.log(`signal log: ${JSON.stringify(c)}, lapsed so far ${log.lapsed}`);
}

// the long-term test (tools/lt-backtest.mjs, run monthly by its own workflow) lives on the "backtest" branch; the
// pages read its summary from the site itself
let ltInfo = null;
try {
  const r = await fetch('https://raw.githubusercontent.com/ayman-sketch97/stock-checker/backtest/lt-summary.json');
  if (r.ok) {
    const lt = await r.json();
    ltInfo = { generated: lt.generated || null, to: lt.to || null, rulesVersion: lt.rules?.version ?? 1 };
    fs.writeFileSync(path.join(dataDir, 'lt-summary.json'), JSON.stringify(lt));
    console.log(`long-term test: ${lt.from} to ${lt.to}, ${lt.companies} companies, decision ${lt.decision?.verdict}`);
  } else console.log('long-term test summary not available:', r.status);
} catch (e) {
  console.log('long-term test summary not available:', e.message);
}

const secs = Math.round((Date.now() - started) / 1000);
console.log(`analyzed ${items.length}, failed ${failed.length}, ${secs}s, ${JSON.stringify(batchStats)}`);
console.log('verdicts', JSON.stringify(counts));
console.log('market', JSON.stringify(market));
if (failed.length) console.log('failed:', failed.slice(0, 40).map((f) => `${f.t} (${f.err})`).join('; '));
// a run where most companies failed should not replace yesterday's site
if (!ONLY.length && items.length < universe.length * 0.8) {
  console.error('Too many failures; not publishing this run.');
  process.exit(1);
}

// the permanent record (lib/records.js): today's changes are added to the "records" branch, which the workflow checks
// out in ./records and pushes afterwards, refusing any change to an existing file. Today is compared with the last
// state saved in the record (not with yesterday's site), so a missed day loses nothing: its changes are recorded the
// next time. A failure here is reported but does not stop the site from updating.
const RECORDS_DIR = process.env.RECORDS_DIR || path.resolve('records');
const RECORDS_URL = 'https://github.com/ayman-sketch97/stock-checker/tree/records';
const recordOut = path.join(dataDir, 'record-summary.json');
if (!ONLY.length && !LIMIT && priceDate && !fs.existsSync(RECORDS_DIR)) {
  fs.writeFileSync(recordOut, JSON.stringify({ skipped: 'not read', url: RECORDS_URL }));
  console.log('permanent record: not checked out, so not updated tonight');
} else if (!ONLY.length && !LIMIT && priceDate) {
  try {
    const idxOf = new Map(btStocks.map((s, i) => [s[0], i]));
    const toCloses = (dates, C) => ({ d: Int32Array.from(dates, (x) => Number(x.replace(/-/g, ''))), c: Float64Array.from(C) });
    // companies with calls in the record but no prices tonight (no longer analysed, or a failed download): only their
    // prices are fetched, so a company that fell does not drop out of the results
    const extra = new Map();
    // section 7.2: every company in a call or in a yardstick of the last year is followed, and its close kept in the
    // record's own archive each night, so one that leaves the companies analysed (or the price source) still counts
    const tracked = REC.trackedTickers(RECORDS_DIR, priceDate);
    const want = tracked.filter((t) => !idxOf.has(t));
    await pool(want, 4, async (t) => {
      try {
        const hist = await historyFor(t);
        const P = hist?.daily?.length ? prepare(hist.daily) : null;
        if (P) extra.set(t, toCloses(P.dates, P.C));
      } catch { /* left out tonight, and counted as such */ }
    });
    const closesOf = (t) => (idxOf.has(t) ? rsData[idxOf.get(t)] : extra.get(t) || null);
    const spyCl = M ? toCloses(M.dates, M.C) : null;
    const ymd = Number(priceDate.replace(/-/g, ''));
    const closes = {};
    for (const t of tracked) { const x = closesOf(t); if (x && x.d.length && x.d[x.d.length - 1] === ymd) closes[t] = x.c[x.c.length - 1]; }
    if (spyCl && spyCl.d[spyCl.d.length - 1] === ymd) closes.SPY = spyCl.c[spyCl.c.length - 1];
    // dividends: none read yet. Section 7.2 counts them only where both the stock's and the S&P 500's histories were
    // read; no free source gives them reliably (VALIDATION.md, section 15), so every call is measured on prices only,
    // and the page says so. The archive and the follow-up already take them, for when a reliable source is found.
    const divNow = {};
    const spyDiv = null;
    const guardInput = {
      dir: RECORDS_DIR,
      date: priceDate,
      built: started.toISOString(),
      rows: REC.rowsOf({ fields: SCREEN_FIELDS, rows: screen }),
      signals: { before: prevLog.records, after: finalSignalRecords || [] },
      closesOf,
      spy: spyCl,
      url: RECORDS_URL,
      tonight: { closes, div: divNow },
      divOf: (t) => divNow[t] || null,
      spyDiv,
    };
    const summary = runGuardedRecord({
      recordInput: guardInput, resultPath: recordOut, update: REC.updateRecord,
      evidence: { lateDays, marketDate: market.spy?.date, universeSize: universe.length,
        sameDateNames: new Set(screen.filter(row => recordBarDates.get(row[0]) === priceDate).map(row => row[0])).size,
        signalsReady: Array.isArray(finalSignalRecords) && (finalSignalRecords.length > 0 || !prevLog.started) && (!prevLog.updated || priceDate >= prevLog.updated) },
    });
    if (summary.withheld) console.log(`permanent record write withheld: ${summary.withheld}`);
    else console.log(`permanent record: ${summary.days} day files, chain ${summary.chain.ok ? 'intact' : `BROKEN at ${summary.chain.at} (${summary.chain.why})`}, today ${JSON.stringify(summary.today)}, kinds ${JSON.stringify(summary.kinds)}, prices only for ${extra.size} of ${want.length} tracked companies not analysed tonight, archive ${JSON.stringify(summary.archive)}, dividends read for ${Object.keys(divNow).length}`);
  } catch (e) {
    fs.writeFileSync(recordOut, JSON.stringify({ skipped: 'error', url: RECORDS_URL }));
    console.log('permanent record not updated:', e.message);
  }
}

// the build's own health (lib/health.js), shown on the Record page: what it could and could not do tonight
{
  const F = Object.fromEntries(SCREEN_FIELDS.map((f, i) => [f, i]));
  const shariah = { pass: 0, review: 0, fail: 0, other: 0 };
  for (const row of screen) { const k = row[F.shariah]; shariah[k in shariah ? k : 'other']++; }
  let record = null;
  try { record = JSON.parse(fs.readFileSync(recordOut, 'utf8')); } catch { /* none tonight */ }
  const health = healthChecks({
    builtAt: started.toISOString(),
    priceDate,
    commit: process.env.GITHUB_SHA || null,
    universe: universe.length,
    analysed: items.length,
    failed: failed.map((f) => ({ t: f.t, err: String(f.err || '').slice(0, 80) })),
    noHistory: screen.filter((row) => row[F.techScore] === null || row[F.techScore] === undefined).length,
    // Nasdaq slowing down is only a "bad" night when the backup source did not cover the gap; when it did, the normal
    // share-without-history check speaks (and the price-data check names the backup)
    historyOff: historyOff && screen.filter((row) => row[F.techScore] === null || row[F.techScore] === undefined).length / Math.max(1, items.length) > 0.05,
    verdicts: counts,
    shariah,
    earnings: { companies: screen.filter((row) => earnings.byTicker.has(row[F.ticker])).length, failures: earnings.failures, days: earnings.days },
    spyDate: market.spy?.date || null,
    lt: ltInfo,
    policyVersion: POLICY_VERSION,
    record,
  });
  if (record?.withheld && record.chain?.ok !== false) {
    const check = health.checks.find(c => c.id === 'record');
    if (check) { check.status = 'warn'; check.text = `Record update and results withheld. ${recordHoldReasons[record.withheld] || 'The input could not be verified.'}`; }
    if (health.worst === 'ok') health.worst = 'warn';
  }
  const pdCard = PS.priceDataCheck({ lateDays, fallback: [...fallbackUsed], refused: fallbackRefused.length, mismatched: nasdaqMismatch, jumps: jumps.slice(0, 10), jumpCount: jumps.length });
  if (pdCard) { health.checks.push(pdCard); if (pdCard.status === 'warn' && health.worst === 'ok') health.worst = 'warn'; }
  fs.writeFileSync(path.join(dataDir, 'health.json'), JSON.stringify(health));
  console.log(`health: ${health.worst}; ${health.checks.map((c) => `${c.id} ${c.status}`).join(', ')}`);
}
