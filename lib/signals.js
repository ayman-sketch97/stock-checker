// Forward signal log: every buy signal the site shows is recorded on the day it appears and then followed with
// the same rules as the backtest (simulateTrade). Unlike the backtest, nothing in it can be tuned afterwards:
// it is the record of what the site actually said. The log lives in the published site (data/signals.json) and
// each daily build reads yesterday's copy, updates it and publishes it again.
import { simulateTrade, TECH_VERSION } from './technical.js';
import { TRADED, netR, DEFAULT_COST } from './backtest.js';

export const LOG_VERSION = 2;
// one record per signal, stored as an array to keep the file small. hR (added later, so older records lack it):
// the trade's R when cut off PROOF_H trading days after its fill, the live record's fair test (see liveProof).
// Version 2 (Dec 2026, owner-approved measurement addition, no rule change): h5/h10 are the same cutoff at 5 and
// 10 trading days; mfeR/maeR are the best and worst excursion in R from fill to exit; spy5/spy10/spy20 are SPY's
// return over the same window each h-mark covers, so every signal can be compared with the market; and a signal
// that never filled is kept with status 'lapsed' instead of being dropped, so the record shows every signal.
export const LOG_FIELDS = [
  'ticker', 'signal', 'setup', 'score', 'entry', 'maxEntry', 'stop', 't1', 't2', 'fill', 'verdict', 'shariah', 'regime', 'version',
  'status', 'fillDate', 'fillPx', 'exitDate', 'exitPx', 'R', 'riskPct', 'hitT1', 'days', 'rs', 'hR',
  'h5', 'h10', 'mfeR', 'maeR', 'spy5', 'spy10', 'spy20',
];
const F = Object.fromEntries(LOG_FIELDS.map((k, j) => [k, j]));
const KEEP_DAYS = 400; // closed signals older than this are folded into the running totals
export const PROOF_H = 20; // trading days each live trade is followed for the real-money test (about a month)

export function emptyLog() {
  return { version: LOG_VERSION, started: null, updated: null, fields: LOG_FIELDS, records: [], lapsed: 0, archived: { n: 0, wins: 0, sumR: 0 } };
}

export function parseLog(json) {
  if (!json || (json.version !== 1 && json.version !== LOG_VERSION) || !Array.isArray(json.records)) return emptyLog();
  return { ...emptyLog(), ...json, version: LOG_VERSION, fields: LOG_FIELDS };
}

export const rec = (r) => Object.fromEntries(LOG_FIELDS.map((k, j) => [k, r[j]]));

const planOf = (r) => ({ setup: r[F.setup], entry: r[F.entry], maxEntry: r[F.maxEntry], stop: r[F.stop], target1: r[F.t1], target2: r[F.t2], fill: r[F.fill] });
const r2 = (x, d = 2) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);

// Bring one stock's records up to date with its latest prices, then add today's signal if there is one.
// P: prepare() output for the stock; ev: evaluate() of its latest bar; meta: { verdict, shariah, regime };
// spy (optional): { dates, C } for SPY, used only for the measurement marks spy5/spy10/spy20.
// Returns the stock's new record list and how many pending orders lapsed (did not fill).
export function updateStock(records, P, ev, meta, spy = null) {
  const spyRet = (d0, d1) => {
    if (!spy) return null;
    const a = spy.dates.indexOf(d0);
    const b = spy.dates.indexOf(d1);
    return a >= 0 && b >= 0 && spy.C[a] > 0 ? r2(spy.C[b] / spy.C[a] - 1, 4) : null;
  };
  const out = [];
  let lapsed = 0;
  for (const r of records) {
    const status = r[F.status];
    if (status === 'closed' || status === 'lapsed') {
      out.push(r);
      continue;
    }
    const i = P.dates.indexOf(r[F.signal]);
    if (i < 0) {
      out.push(r); // the history no longer covers it (should not happen within 10 years): keep as is
      continue;
    }
    const t = simulateTrade(P, i, planOf(r));
    if (t.status === 'pending') {
      out.push(r);
      continue;
    }
    if (t.status === 'nofill' || t.status === 'skipped' || t.status === 'invalid') {
      lapsed++;
      const n = [...r];
      n[F.status] = 'lapsed'; // the signal never became a trade: kept so the record shows every signal
      out.push(n);
      continue;
    }
    const n = [...r];
    n[F.status] = t.status; // 'open' or 'closed'
    n[F.fillDate] = P.dates[t.fillIdx];
    n[F.fillPx] = r2(t.entry);
    n[F.exitDate] = t.exitIdx == null ? null : P.dates[t.exitIdx];
    n[F.exitPx] = r2(t.exitPx);
    n[F.R] = r2(t.R, 3);
    n[F.riskPct] = r2(t.riskPct, 4);
    n[F.hitT1] = t.hitT1 ? 1 : 0;
    n[F.days] = t.days;
    // the same trade with the same rules, but sold at the close 5, 10 and PROOF_H trading days after the fill if still open
    const t5 = simulateTrade(P, i, planOf(r), { maxHold: 5 });
    const t10 = simulateTrade(P, i, planOf(r), { maxHold: 10 });
    const th = simulateTrade(P, i, planOf(r), { maxHold: PROOF_H });
    n[F.h5] = t5.status === 'closed' ? r2(t5.R, 3) : null;
    n[F.h10] = t10.status === 'closed' ? r2(t10.R, 3) : null;
    n[F.hR] = th.status === 'closed' ? r2(th.R, 3) : null;
    // the market over the same window each cutoff covers (fill day to that cutoff's exit day), so a signal's
    // result can be set next to what just holding SPY did. null when SPY lacks those dates.
    n[F.spy5] = t5.status === 'closed' ? spyRet(P.dates[t.fillIdx], P.dates[t5.exitIdx]) : null;
    n[F.spy10] = t10.status === 'closed' ? spyRet(P.dates[t.fillIdx], P.dates[t10.exitIdx]) : null;
    n[F.spy20] = th.status === 'closed' ? spyRet(P.dates[t.fillIdx], P.dates[th.exitIdx]) : null;
    // best and worst excursion in R between the fill and the exit (or tonight, while open). The fill bar's high
    // and low include the moments before the fill itself; that is the same approximation the fill price uses.
    let mfe = -Infinity, mae = Infinity;
    for (let k = t.fillIdx; k <= (t.exitIdx == null ? P.n - 1 : t.exitIdx); k++) {
      if (P.H[k] > mfe) mfe = P.H[k];
      if (P.L[k] < mae) mae = P.L[k];
    }
    n[F.mfeR] = r2((mfe - t.entry) / t.risk, 3);
    n[F.maeR] = r2((mae - t.entry) / t.risk, 3);
    out.push(n);
  }
  const busy = out.some((r) => r[F.status] === 'open' || r[F.status] === 'pending');
  const p = ev?.setup;
  const date = P.dates[P.n - 1];
  if (!busy && p && p.status === 'active' && TRADED.includes(p.setup) && !out.some((r) => r[F.signal] === date)) {
    const r = new Array(LOG_FIELDS.length).fill(null);
    r[F.ticker] = meta.ticker;
    r[F.signal] = date;
    r[F.setup] = p.setup;
    r[F.score] = ev.score;
    r[F.entry] = p.entry;
    r[F.maxEntry] = p.maxEntry;
    r[F.stop] = p.stop;
    r[F.t1] = p.target1;
    r[F.t2] = p.target2;
    r[F.fill] = p.fill;
    r[F.verdict] = meta.verdict || null;
    r[F.shariah] = meta.shariah || null;
    r[F.regime] = meta.regime || null;
    r[F.version] = TECH_VERSION;
    r[F.status] = 'pending';
    out.push(r);
  }
  return { records: out, lapsed };
}

// Fold old closed records into the running totals so the file stays small. Lapsed records are counted when they
// lapse, so here they are only dropped once older than the cutoff.
export function trimLog(log, today) {
  const cutoff = new Date(new Date(today + 'T00:00:00Z').getTime() - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
  const keep = [];
  for (const r of log.records) {
    if (r[F.status] === 'closed' && r[F.exitDate] && r[F.exitDate] < cutoff) {
      const R = netR(r[F.R], r[F.riskPct], DEFAULT_COST);
      log.archived.n++;
      if (R > 0) log.archived.wins++;
      log.archived.sumR = r2(log.archived.sumR + R, 3);
    } else if (r[F.status] === 'lapsed' && r[F.signal] < cutoff) {
      continue; // already counted in log.lapsed
    } else keep.push(r);
  }
  log.records = keep;
  return log;
}

// Has the live record earned the right to real money? A young record misleads in three ways, and the test avoids each:
// - Early exits. A stop sits closer than a target, so losing trades tend to finish first (in some markets quick
//   winners do). Judging only closed trades would judge whichever kind finishes first. So every filled trade on a
//   halal stock is followed for exactly PROOF_H trading days after its fill (or to its exit, if sooner), and it counts
//   once those days are over, whether it has closed or not. Which trades count depends only on the calendar.
// - Trades that move together. Signals bunch up, and trades open at the same time share the market's moves, so 300
//   trades from one month are not 300 separate results. The trades are grouped by the calendar month of their fill
//   and each month (with at least minTrades trades) is one result.
// - Luck. Each trade's return after costs is compared with SPY's from the close before its fill to the end of the same
//   days. Swing signals count as proven only with at least needMonths months and a 95% lower bound (Student t on the
//   monthly averages) above zero for trade minus SPY. Until then the site labels them paper trades.
// spy: { dates: ['YYYY-MM-DD', ...], C: closes }, the same trading days as the stocks.
const T975 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086];
// ---- the real-money gate (owner-approved 2026-12-04, replaces the six-month gate). Time and count alone never qualify: ALL must hold.
//   1. at least GATE.minMonths calendar months of record AND at least GATE.minTrades completed trades (followed for the full horizon)
//   2. evidence in more than one kind of market: at least GATE.minPerRegime trades in a down market and in a mixed market
//   3. positive average result after realistic costs (GATE.realCost round trip)
//   4. beats matched random entries (the average stock bought the same day, held the same days): 95% lower bound above zero
//   5. beats the S&P 500 over the same days: 95% lower bound above zero (monthly groups, as before)
//   6. out-of-sample: the later half of the trades, on its own, is positive after realistic costs and ahead of the S&P 500
//   7. no unresolved critical data or risk issue (`issues` is an empty list; unknown counts as unresolved)
export const GATE = { minMonths: 12, minTrades: 300, minPerRegime: 30, realCost: 0.005, minOos: 100 };
const monthsBetween = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return 0;
  const A = Date.parse(a + 'T00:00:00Z'), B = Date.parse(b + 'T00:00:00Z');
  return Number.isFinite(A) && Number.isFinite(B) && B > A ? Math.floor((B - A) / (30.4375 * 864e5)) : 0;
};
export function liveProof(log, spy, { needMonths = GATE.minMonths, minTrades = 10, horizon = PROOF_H, cost = DEFAULT_COST, random = null, issues = null } = {}) {
  const out = {
    n: 0, months: 0, needMonths, horizon, waiting: 0, cost, since: log && log.started ? log.started : null,
    avgTrade: null, avgSpy: null, avgDiff: null, ciLow: null, ciHigh: null, proven: false, gate: null,
  };
  if (!log || !Array.isArray(log.records) || !spy || !Array.isArray(spy.dates) || !Array.isArray(spy.C)) return out;
  const at = new Map(spy.dates.map((d, i) => [d, i]));
  const last = spy.dates.length - 1;
  const num = (x) => typeof x === 'number' && Number.isFinite(x);
  const byMonth = new Map();
  const all = [];
  for (const r of log.records) {
    const st = r[F.status];
    if ((st !== 'open' && st !== 'closed') || r[F.shariah] !== 'pass' || !num(r[F.riskPct]) || typeof r[F.fillDate] !== 'string') continue;
    const f = at.get(r[F.fillDate]);
    if (f === undefined || f < 1) continue;
    if (f + horizon > last) {
      out.waiting++; // filled, but not yet followed for the full `horizon` days
      continue;
    }
    let R = null;
    let b = f + horizon;
    if (st === 'closed' && num(r[F.R]) && num(r[F.days]) && r[F.days] <= horizon) {
      R = r[F.R]; // closed inside the window: the cut-off trade is the trade itself
      const e = at.get(r[F.exitDate]);
      if (e !== undefined && e >= f) b = e;
    } else if (num(r[F.hR])) R = r[F.hR];
    if (R === null || !(spy.C[f - 1] > 0) || !(spy.C[b] > 0)) continue;
    const trade = R * r[F.riskPct] - cost; // return on the money in the trade, after buying and selling costs
    const market = spy.C[b] / spy.C[f - 1] - 1;
    const m = r[F.fillDate].slice(0, 7);
    all.push({ date: r[F.fillDate], trade, real: R * r[F.riskPct] - GATE.realCost, market, rnd: random && num(random[r[F.fillDate]]) ? random[r[F.fillDate]] : null, regime: r[F.regime] });
    const g = byMonth.get(m) || { n: 0, trade: 0, market: 0 };
    g.n++;
    g.trade += trade;
    g.market += market;
    byMonth.set(m, g);
  }
  const months = [...byMonth.values()].filter((g) => g.n >= minTrades);
  const k = months.length;
  out.months = k;
  out.n = months.reduce((s, g) => s + g.n, 0);
  if (!k) return out;
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const mt = months.map((g) => g.trade / g.n);
  const ms = months.map((g) => g.market / g.n);
  const d = mt.map((x, j) => x - ms[j]);
  const md = mean(d);
  out.avgTrade = r2(mean(mt), 4);
  out.avgSpy = r2(mean(ms), 4);
  out.avgDiff = r2(md, 4);
  if (k > 1) {
    const sd = Math.sqrt(d.reduce((s, x) => s + (x - md) ** 2, 0) / (k - 1));
    const half = ((T975[k - 2] || 2.0) * sd) / Math.sqrt(k);
    out.ciLow = r2(md - half, 4);
    out.ciHigh = r2(md + half, 4);
  }
  out.gate = gateOf(all, out, log, spy, random, issues);
  out.proven = out.gate.proven;
  return out;
}
const mean0 = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
// 95% lower bound of the mean of values grouped by calendar month (each month with at least 5 trades is one result)
function lowerBound(rows, key) {
  const by = new Map();
  for (const r of rows) { const m = r.date.slice(0, 7); const g = by.get(m) || []; g.push(key(r)); by.set(m, g); }
  const ms = [...by.values()].filter((g) => g.length >= 5).map(mean0);
  const k = ms.length;
  if (k < 2) return null;
  const md = mean0(ms);
  const sd = Math.sqrt(ms.reduce((x, y) => x + (y - md) ** 2, 0) / (k - 1));
  return md - ((T975[k - 2] || 2.0) * sd) / Math.sqrt(k);
}
function gateOf(all, out, log, spy, random, issues) {
  const num = (x) => typeof x === 'number' && Number.isFinite(x);
  const last = spy && spy.dates ? spy.dates[spy.dates.length - 1] : null;
  const months = monthsBetween(log && log.started, last);
  const n = all.length;
  const reg = (k) => all.filter((t) => t.regime === k).length;
  const down = reg('down'), mixed = reg('mixed');
  const real = mean0(all.map((t) => t.real));
  const withRnd = all.filter((t) => num(t.rnd));
  const rndLow = withRnd.length >= GATE.minTrades ? lowerBound(withRnd, (t) => t.trade - t.rnd) : null;
  const spyLow = num(out.ciLow) ? out.ciLow : null;
  const sorted = [...all].sort((a, b) => (a.date < b.date ? -1 : 1));
  const oos = sorted.slice(Math.floor(sorted.length / 2));
  const oosReal = oos.length >= GATE.minOos ? mean0(oos.map((t) => t.real)) : null;
  const oosDiff = oos.length >= GATE.minOos ? mean0(oos.map((t) => t.trade - t.market)) : null;
  const pc = (x) => (num(x) ? `${(x * 100).toFixed(2)}%` : 'n/a');
  const rules = [
    { key: 'time', met: months >= GATE.minMonths, label: `At least ${GATE.minMonths} months of record`, detail: `${months} month${months === 1 ? "" : "s"} so far` },
    { key: 'count', met: n >= GATE.minTrades, label: `At least ${GATE.minTrades} completed trades`, detail: `${n} so far` },
    { key: 'regimes', met: down >= GATE.minPerRegime && mixed >= GATE.minPerRegime, label: `Evidence in down and mixed markets (at least ${GATE.minPerRegime} trades each)`, detail: `${down} in down markets, ${mixed} in mixed markets` },
    { key: 'net', met: num(real) && real > 0, label: `Positive average result after realistic costs (${(GATE.realCost * 100).toFixed(1)}% a round trip)`, detail: n ? `average ${pc(real)} a trade` : 'no trades yet' },
    { key: 'random', met: num(rndLow) && rndLow > 0, label: 'Beats matched random entries (same day, same holding days)', detail: num(rndLow) ? `95% lower bound ${pc(rndLow)}` : `needs ${GATE.minTrades} trades with a random baseline` },
    { key: 'benchmark', met: num(spyLow) && spyLow > 0 && out.months >= 6, label: 'Beats the S&P 500 over the same days (95% lower bound above zero)', detail: num(spyLow) ? `95% lower bound ${pc(spyLow)}` : 'not enough months to tell' },
    { key: 'oos', met: num(oosReal) && oosReal > 0 && num(oosDiff) && oosDiff > 0, label: 'Out-of-sample: the later half of the trades is positive and ahead of the S&P 500', detail: num(oosReal) ? `later half: ${pc(oosReal)} after costs, ${pc(oosDiff)} vs S&P 500` : `needs ${GATE.minOos} trades in the later half` },
    { key: 'issues', met: Array.isArray(issues) && issues.length === 0, label: 'No unresolved critical data or risk issue', detail: Array.isArray(issues) ? (issues.length ? `${issues.length} open: ${issues.slice(0, 2).join('; ')}` : 'none open') : 'not checked, so counted as open' },
  ];
  return { rules, proven: rules.every((r) => r.met), months, n, minMonths: GATE.minMonths, minTrades: GATE.minTrades };
}
