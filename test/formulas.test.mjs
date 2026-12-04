// Automated checks for the critical formulas. Run: node --test test/
// Reference values are worked out by hand (shown in comments) or taken from published examples, not from the
// code under test.
import test from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { sma, ema, rsi, atr, macd, prepare, evaluate, simulateTrade } from '../lib/technical.js';
import { analyze, dcf, fiscalYearOf, yearsBetween, businessScreen, FAIR_MAX_RATIO, FactBook, splitsFromRestatements } from '../lib/engine.js';
import { netR, benchmarkTrades, portfolioSim, buyHold } from '../lib/backtest.js';
import { liveProof, LOG_FIELDS, PROOF_H, updateStock } from '../lib/signals.js';
import { monthEnds, pxRows, replaySplits, trendAt, SNAP_FIELDS } from '../lib/longterm.js';
import { loadData, forwardTest, simulate, simulateSpy, xirrMonthly, nwMean, momentum, pctRanks, topShare, altPicks, ALTERNATIVES, report, planIdeas, simulatePlan, PLAN_POOLS, planWindows, decideWindows, WINDOW_MONTHS } from '../lib/ltstats.js';
import { POLICY_VERSION, POLICY_RULES, buyRoom, trimSale, sectorOpen, worthAnOrder } from '../lib/policy.js';
import { healthChecks, LT_MAX_DAYS } from '../lib/health.js';
import { rowsOf, stateOf, picksOf, stateFile, dayEvents, dayChange, dayFile, parseDay, dayName, verifyChain, sha256, groupOf, followUp, updateRecord, followedTickers, actFrom, fallFrom, yardstick, gapTest, judgeKinds, dayInterval, tUpper, tQuantile, OVERLAP_FACTOR, writePrices, readPrices, trackedTickers, MISSING_DAYS, REPEAT_DAYS, HOLD_FALL, STOP_SESSIONS, TOTAL_RETURNS, PASS_ALPHA, MIN_MATURED, FINAL_MATURED, MONTHS_PER_HORIZON, THRESHOLDS, PREV_MIN_DAYS, GROUPS, MEASURES_VERSION } from '../lib/records.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b}, got ${a}`);

// ---------------------------------------------------------------- technical indicators
test('SMA: simple average of the last n values', () => {
  const s = sma([1, 2, 3, 4, 5], 3);
  assert.deepEqual(s.slice(0, 2), [null, null]);
  close(s[2], 2, 1e-12); // (1+2+3)/3
  close(s[4], 4, 1e-12); // (3+4+5)/3
});

test('EMA: seeded with the SMA, then k = 2/(n+1)', () => {
  const e = ema([1, 2, 3, 4, 5], 3);
  close(e[2], 2, 1e-12); // seed (1+2+3)/3
  close(e[3], 3, 1e-12); // 4*0.5 + 2*0.5
  close(e[4], 4, 1e-12); // 5*0.5 + 3*0.5
});

test("RSI: Wilder's method on the StockCharts example closes", () => {
  // Closes from the StockCharts ChartSchool RSI example (14 periods). Expected values computed by hand from the
  // definition (first average = simple mean of 14 gains/losses, then (prev x 13 + current) / 14). StockCharts'
  // published table (70.53, 66.32, 66.55, 69.41, 66.36, 57.97) rounds its intermediate averages, so it differs by <0.1.
  const c = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.0, 46.03, 46.41, 46.22, 45.64];
  const r = rsi(c, 14);
  assert.equal(r[13], null);
  const expected = [70.4641, 66.2496, 66.4809, 69.3469, 66.2947, 57.915];
  expected.forEach((v, k) => close(r[14 + k], v, 0.0005, `RSI bar ${14 + k}`));
  const published = [70.53, 66.32, 66.55, 69.41, 66.36, 57.97];
  published.forEach((v, k) => close(r[14 + k], v, 0.1, `RSI bar ${14 + k} vs published`));
});

test('RSI: 100 when there are no losses', () => {
  const r = rsi([1, 2, 3, 4, 5, 6], 3);
  assert.equal(r[3], 100);
});

test("ATR: true range and Wilder smoothing", () => {
  const H = [10, 11, 12, 11, 13];
  const L = [9, 10, 10, 9, 11];
  const C = [9.5, 10.5, 11, 10, 12.5];
  // TR: 1 (H-L), max(1,|11-9.5|,|10-9.5|)=1.5, max(2,|12-10.5|,|10-10.5|)=2, max(2,|11-11|,|9-11|)=2, max(2,|13-10|,|11-10|)=3
  const a = atr(H, L, C, 3);
  close(a[2], (1 + 1.5 + 2) / 3, 1e-12);
  close(a[3], (a[2] * 2 + 2) / 3, 1e-12);
  close(a[4], (a[3] * 2 + 3) / 3, 1e-12);
});

test('MACD: line = EMA12 - EMA26, signal = EMA9 of the line, histogram = line - signal', () => {
  const c = Array.from({ length: 80 }, (_, i) => 100 + 10 * Math.sin(i / 6) + i * 0.2);
  const m = macd(c);
  const e12 = ema(c, 12);
  const e26 = ema(c, 26);
  close(m.line[79], e12[79] - e26[79], 1e-12);
  const sig = ema(m.line.slice(25), 9);
  close(m.signal[79], sig[sig.length - 1], 1e-12);
  close(m.hist[79], m.line[79] - m.signal[79], 1e-12);
});

// ---------------------------------------------------------------- trade plan arithmetic and timing
function series(n, f) {
  return Array.from({ length: n }, (_, i) => {
    const c = f(i);
    return { date: new Date(Date.UTC(2020, 0, 1) + i * 86400000).toISOString().slice(0, 10), o: c * 0.998, h: c * 1.01, l: c * 0.99, c, v: 1e6 + (i % 7) * 1e5 };
  });
}

test('trade plans: stop below entry, R-multiples and limit price consistent', () => {
  const daily = series(400, (i) => 50 + i * 0.1 + 3 * Math.sin(i / 5));
  const P = prepare(daily);
  let checked = 0;
  for (let i = 250; i < P.n; i++) {
    const p = evaluate(P, i).setup;
    if (p.entry == null || p.stop == null) continue;
    checked++;
    const risk = p.entry - p.stop;
    assert.ok(risk > 0, 'stop must be below entry');
    close(p.riskPct, risk / p.entry, 1e-3);
    close(p.maxEntry, p.entry + 0.5 * risk, 0.011);
    if (p.target1 != null) {
      assert.ok(p.target1 > p.entry, 'target 1 above entry');
      close(p.rr1, (p.target1 - p.entry) / risk, 0.06);
    }
    if (p.target2 != null) assert.ok(p.target2 >= p.target1, 'target 2 at or above target 1');
  }
  assert.ok(checked > 20, `expected plans to check, got ${checked}`);
});

test('simulateTrade: orders act only on the next session, never the signal day', () => {
  const daily = series(200, () => 100);
  const P = prepare(daily);
  const i = 150;
  // stop-buy above the next bar's high: no fill
  const plan = { setup: 'pullback', fill: 'stop', entry: 102, stop: 95, target1: 110, target2: 120, maxEntry: 105.5 };
  assert.equal(simulateTrade(P, i, plan).status, 'nofill');
  // stop-buy inside the next bar's range: fills on bar i+1 at the trigger price
  const t = simulateTrade(P, i, { ...plan, entry: 100.5, stop: 97, maxEntry: 102.25 });
  assert.equal(t.fillIdx, i + 1);
  close(t.entry, 100.5, 1e-9);
  // the last bar has no next session yet
  assert.equal(simulateTrade(P, P.n - 1, plan).status, 'pending');
  // gap above the limit: skipped
  P.O[i + 1] = 106;
  P.H[i + 1] = 107;
  assert.equal(simulateTrade(P, i, plan).status, 'skipped');
});

// ---------------------------------------------------------------- fundamentals helpers
test('fiscal year labels: 52/53-week years ending in early January belong to the prior year', () => {
  assert.equal(fiscalYearOf('2023-01-01'), 2022); // JNJ fiscal 2022
  assert.equal(fiscalYearOf('2023-12-31'), 2023);
  assert.equal(fiscalYearOf('2026-01-25'), 2026); // NVIDIA calls this fiscal 2026
  assert.equal(fiscalYearOf('2025-09-27'), 2025);
  close(yearsBetween('2021-01-03', '2025-12-28'), 4.98, 0.01); // JNJ: ~5 years, not 4
});

test('DCF: zero growth equals the perpetuity value', () => {
  // FCF 10 a year forever at 10%: EV = 10 / 0.10 = 100
  const v = dcf({ revenue0: 100, margin: 0.1, g1: 0, gT: 0, r: 0.1, netCash: 0, shares: 1 });
  close(v.ev, 100, 1e-9);
});

test('DCF: constant growth equals the Gordon growth value', () => {
  // FCF next year 100*1.02*0.1 = 10.2, growing 2% forever at 10%: EV = 10.2 / 0.08 = 127.5
  const v = dcf({ revenue0: 100, margin: 0.1, g1: 0.02, gT: 0.02, r: 0.1, netCash: 0, shares: 1 });
  close(v.ev, 127.5, 1e-9);
});

test('DCF: net cash and shares applied once', () => {
  const v = dcf({ revenue0: 100, margin: 0.1, g1: 0, gT: 0, r: 0.1, netCash: -30, shares: 7 });
  close(v.equity, 70, 1e-9);
  close(v.perShare, 10, 1e-9);
  assert.throws(() => dcf({ revenue0: 100, margin: 0.1, g1: 0, gT: 0.1, r: 0.1, netCash: 0, shares: 1 }));
});

test('Shariah business screen: unknown industry is REVIEW, never PASS', () => {
  assert.equal(businessScreen(null, 'Some Co', 'XYZ').status, 'review');
  assert.equal(businessScreen(6022, 'A Bank', 'BNK').status, 'fail');
  assert.equal(businessScreen(3571, 'Computer Maker', 'CMP').status, 'pass');
  assert.equal(businessScreen(5812, 'Burger Chain', 'BRG').status, 'review');
});

// ---------------------------------------------------------------- a full synthetic company
function company(opts = {}) {
  const facts = { 'us-gaap': {}, dei: {} };
  const add = (tag, unit, f) => {
    facts['us-gaap'][tag] ??= { units: {} };
    (facts['us-gaap'][tag].units[unit] ??= []).push({ accn: '0000000000-25-000001', ...f });
  };
  const years = [2019, 2020, 2021, 2022, 2023, 2024];
  years.forEach((y, i) => {
    const rev = 1000e6 * 1.1 ** i;
    const fy = { start: `${y}-01-01`, end: `${y}-12-31`, form: '10-K', filed: `${y + 1}-02-15` };
    if (opts.revenueSubset) {
      // contract revenue (a subset) for every year, the total only for the last three years
      add('RevenueFromContractWithCustomerExcludingAssessedTax', 'USD', { ...fy, val: rev * 0.7 });
      if (y >= 2022) add('Revenues', 'USD', { ...fy, val: rev });
    } else add('Revenues', 'USD', { ...fy, val: rev });
    if (opts.htm) add('DebtSecuritiesHeldToMaturityAmortizedCostAfterAllowanceForCreditLossCurrent', 'USD', { end: `${y}-12-31`, form: '10-K', filed: `${y + 1}-02-15`, val: opts.htm });
    add('OperatingIncomeLoss', 'USD', { ...fy, val: rev * 0.25 });
    add('NetIncomeLoss', 'USD', { ...fy, val: rev * 0.2 });
    add('IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'USD', { ...fy, val: rev * 0.25 });
    add('IncomeTaxExpenseBenefit', 'USD', { ...fy, val: rev * 0.05 });
    add('NetCashProvidedByUsedInOperatingActivities', 'USD', { ...fy, val: rev * 0.25 });
    if (!opts.noCapex && !(opts.noCapexRecent && y >= 2023)) add(opts.capexTag || 'PaymentsToAcquirePropertyPlantAndEquipment', 'USD', { ...fy, val: rev * (opts.capex ?? 0.05) });
    if (opts.da) add('DepreciationDepletionAndAmortization', 'USD', { ...fy, val: rev * opts.da });
    if (opts.amort) add('AmortizationOfIntangibleAssets', 'USD', { ...fy, val: rev * opts.amort });
    add('InterestExpense', 'USD', { ...fy, val: opts.interest ?? 20e6 });
    if (opts.interestIncome) add('InvestmentIncomeInterest', 'USD', { ...fy, val: rev * opts.interestIncome });
    if (opts.sbc) add('ShareBasedCompensation', 'USD', { ...fy, val: rev * opts.sbc });
    add('WeightedAverageNumberOfDilutedSharesOutstanding', 'shares', { ...fy, val: opts.shares ?? 100e6 });
    add('EarningsPerShareDiluted', 'USD/shares', { ...fy, val: (rev * 0.2) / (opts.shares ?? 100e6) });
    const inst = { end: `${y}-12-31`, form: '10-K', filed: `${y + 1}-02-15` };
    add('Assets', 'USD', { ...inst, val: rev * 2 });
    add('StockholdersEquity', 'USD', { ...inst, val: rev });
    if (!(opts.noCashLatest && y === 2024)) add('CashAndCashEquivalentsAtCarryingValue', 'USD', { ...inst, val: opts.cash ?? 200e6 });
    if (opts.nci) add('MinorityInterest', 'USD', { ...inst, val: opts.nci });
    if (opts.loans) add('NotesReceivableNet', 'USD', { ...inst, val: rev * 2 * opts.loans });
    if (!opts.noDebtEver && !(opts.noDebtLatest && y >= 2024)) add(opts.debtTag || 'LongTermDebt', 'USD', { ...inst, val: opts.debt ?? 400e6 });
    if (opts.combinedLine) add('CashCashEquivalentsAndShortTermInvestments', 'USD', { ...inst, val: 260e6 });
  });
  const sub = { name: 'TEST CO', sic: opts.sic === undefined ? 3571 : opts.sic, recentForms: ['10-K'], latest10K: { form: '10-K' } };
  return analyze({
    ticker: 'TST', cik: 1, listing: { exchange: 'Nasdaq' }, submissions: sub, facts,
    price: { price: opts.price ?? 50, monthly: [], splits: [], splitsKnown: true, source: 'test', priceTime: 'close on 2025-03-14' },
    fetchedAt: opts.fetchedAt || '2025-03-15T00:00:00Z', // 74 days after the last balance sheet, 1 day after the price
  });
}

test('company: growth rate measured over the real span between period ends', () => {
  const r = company();
  const g = r.sections.growth.find((m) => m.key === 'rev_cagr');
  close(g.value, 0.1, 0.002); // revenue grows exactly 10% a year
});

test('company: DCF uses unlevered cash flow and subtracts debt once', () => {
  const r = company();
  const f = r.fairValue;
  assert.ok(f, 'fair value expected');
  // unlevered owner margin = (OCF 25% - capex 5% + interest 20M x (1 - 20% tax)) / revenue, last year
  const rev = 1000e6 * 1.1 ** 5;
  close(f.scenarios.base.margin, median3([0, 1, 2, 3, 4].map((i) => (0.2 * 1000e6 * 1.1 ** (i + 1) + 16e6) / (1000e6 * 1.1 ** (i + 1))).concat([(0.2 * rev + 16e6) / rev])), 1e-4);
  close(f.inputs.netCash, 200e6 - 400e6, 1);
  assert.ok(f.bear < f.base && f.base < f.bull, 'bear < base < bull');
  close(f.marginOfSafety, 1 - 50 / f.base, 1e-3);
});
function median3(a) {
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

test('company: missing cash on the latest balance sheet is never read as zero', () => {
  const r = company({ noCashLatest: true });
  // the 2023 figure is more than 200 days old, so cash is unknown
  assert.equal(r.keyNumbers.cash, null);
  assert.equal(r.fairValue, null);
  assert.ok(r.fairValueIssues.some((t) => /cash/.test(t)));
  assert.equal(r.shariah.status, 'review');
  assert.ok(r.dataGaps.some((t) => /Cash is not reported/.test(t)));
});

test('company: debt reported before but missing now is unknown, not zero', () => {
  const r = company({ noDebtLatest: true });
  assert.equal(r.keyNumbers.debt, null);
  assert.equal(r.shariah.status, 'review');
  const sh = r.shariah.checks.find((c) => c.key === 'sh_debt');
  assert.equal(sh.pass, null);
});

test('company: missing capital spending leaves free cash flow unknown', () => {
  const r = company({ noCapex: true });
  assert.equal(r.keyNumbers.fcf, null);
});

test('company: Shariah income check uses reported interest, and fails at 5% or more', () => {
  assert.equal(company({ interestIncome: 0.01 }).shariah.checks.find((c) => c.key === 'sh_income').pass, true);
  assert.equal(company({ interestIncome: 0.06 }).shariah.status, 'fail');
});

test('company: no industry code gives REVIEW', () => {
  assert.equal(company({ sic: null }).shariah.status, 'review');
});

test('company: debt too small for the interest paid is treated as unknown', () => {
  const r = company({ debt: 50e6, interest: 120e6 });
  assert.equal(r.keyNumbers.debt, null);
  assert.equal(r.shariah.status, 'review');
  assert.ok(r.dataGaps.some((t) => /too small/.test(t)));
});

test('company: interest above 15% of the reported debt means part of the debt is unreadable (red data quality)', () => {
  const r = company({ debt: 1000e6, interest: 170e6 }); // 17% a year: no normal loan costs that much
  assert.equal(r.keyNumbers.debt, null);
  assert.equal(r.dataQuality.level, 'insufficient');
  assert.equal(r.verdict.code, 'UNRELIABLE');
  const ok = company({ debt: 1000e6, interest: 90e6 }); // 9%: plausible, the debt is kept
  assert.equal(ok.keyNumbers.debt, 1000e6);
  assert.ok(!ok.dataGaps.some((t) => /too small/.test(t)));
  // high interest, but whatever debt it implies (60M / 6% = 1B) is under 5% of a $50B market value: kept, with a note
  const small = company({ debt: 100e6, interest: 60e6, price: 500 });
  assert.equal(small.keyNumbers.debt, 100e6);
  assert.ok(small.dataGaps.some((t) => /small next to the market value/.test(t)));
  assert.notEqual(small.dataQuality.level, 'insufficient');
});

test('company: debt tagged as long-term debt including current maturities is read', () => {
  const r = company({ debtTag: 'LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities', debt: 900e6 });
  assert.equal(r.keyNumbers.debt, 900e6);
});

test('company: "cash and short-term investments" line adds the investments once', () => {
  const r = company({ combinedLine: true });
  assert.equal(r.keyNumbers.cash, 260e6); // 200M cash + 60M short-term investments
});

// ---------------------------------------------------------------- stock splits and share counts
function splitCompany({ ratio = 1.5, priceSplits = null } = {}) {
  // a 3-for-2 split in mid-2023: the 2023 10-K restates 2021 and 2022 share counts; 2019-2020 only exist pre-split
  const facts = { 'us-gaap': {}, dei: {} };
  const add = (tag, unit, f) => {
    facts['us-gaap'][tag] ??= { units: {} };
    (facts['us-gaap'][tag].units[unit] ??= []).push({ accn: '0000000000-24-000001', ...f });
  };
  for (const [i, y] of [2019, 2020, 2021, 2022, 2023, 2024].entries()) {
    const rev = 1000e6 * 1.05 ** i;
    const fy = { start: `${y}-01-01`, end: `${y}-12-31`, form: '10-K', filed: `${y + 1}-02-15` };
    for (const [tag, v] of [['Revenues', rev], ['NetIncomeLoss', rev * 0.2], ['NetCashProvidedByUsedInOperatingActivities', rev * 0.25], ['PaymentsToAcquirePropertyPlantAndEquipment', rev * 0.05], ['OperatingIncomeLoss', rev * 0.25]]) add(tag, 'USD', { ...fy, val: v });
    const post = y >= 2023; // filings from Feb 2024 on show post-split counts
    const sh = 100e6 * (post ? ratio : 1);
    add('WeightedAverageNumberOfDilutedSharesOutstanding', 'shares', { ...fy, val: sh });
    add('EarningsPerShareDiluted', 'USD/shares', { ...fy, val: (rev * 0.2) / sh });
    // the 10-K filed in Feb 2024 restates the two prior years
    if (y === 2023) for (const py of [2021, 2022]) {
      const prev = { start: `${py}-01-01`, end: `${py}-12-31`, form: '10-K', filed: '2024-02-15' };
      add('WeightedAverageNumberOfDilutedSharesOutstanding', 'shares', { ...prev, val: 100e6 * ratio });
      add('EarningsPerShareDiluted', 'USD/shares', { ...prev, val: (1000e6 * 1.05 ** (py - 2019) * 0.2) / (100e6 * ratio) });
    }
    const inst = { end: `${y}-12-31`, form: '10-K', filed: `${y + 1}-02-15` };
    add('Assets', 'USD', { ...inst, val: rev * 2 });
    add('StockholdersEquity', 'USD', { ...inst, val: rev });
    add('CashAndCashEquivalentsAtCarryingValue', 'USD', { ...inst, val: 100e6 });
    add('LongTermDebt', 'USD', { ...inst, val: 0 });
  }
  return analyze({
    ticker: 'SPL', cik: 1, listing: {}, submissions: { name: 'SPLIT CO', sic: 3571, latest10K: { form: '10-K' } }, facts,
    price: { price: 20, monthly: [], splits: priceSplits || [], splitsKnown: !!priceSplits, source: 'test' },
    fetchedAt: '2025-06-30T00:00:00Z',
  });
}

test('splits: a 3-for-2 split is read from restated filings and applied to older years', () => {
  const r = splitCompany();
  const shares = r.history.map((h) => h.shares);
  shares.forEach((v) => close(v, 150e6, 1, 'every year on the post-split basis'));
  const eps2019 = r.history.find((h) => h.year === 2019).eps;
  close(eps2019, (1000e6 * 0.2) / 150e6, 0.001, 'EPS divided by the same ratio');
  const dil = r.sections.quality.find((m) => m.key === 'dilution');
  close(dil.value, 0, 1e-6, 'no fake dilution from the split');
});

test('splits: a 2-for-1 split is also handled, and price-data splits take precedence when known', () => {
  splitCompany({ ratio: 2 }).history.forEach((h) => close(h.shares, 200e6, 1));
  // when the price feed lists the split, its date decides (same answer)
  splitCompany({ ratio: 2, priceSplits: [{ date: '2023-07-01', ratio: 2 }] }).history.forEach((h) => close(h.shares, 200e6, 1));
});

test('splits: no restatement means no adjustment', () => {
  splitCompany({ ratio: 1 }).history.forEach((h) => close(h.shares, 100e6, 1));
});

test('company: stock-based pay is a cost: it lowers owner cash flow and fair value', () => {
  const a = company();
  const b = company({ sbc: 0.05 });
  close(b.fairValue.ownerMargin, a.fairValue.ownerMargin - 0.05, 1e-4);
  assert.ok(b.fairValue.base < a.fairValue.base);
  assert.ok(b.fairValue.inputs.sbc > 0);
});

test('company: banks, insurers and brokers get no fair value and no valuation call', () => {
  const r = company({ sic: 6282 });
  assert.equal(r.verdict.code, 'FINANCIAL');
  assert.equal(r.fairValue, null);
  assert.equal(r.pricePlan, null);
  assert.equal(r.labels.valuation.label, 'Not rated (financial firm)');
  assert.ok(r.fairValueIssues[0].startsWith('financial company'));
});

test('company: old statements and old prices are flagged', () => {
  const r = company({ fetchedAt: '2025-09-30T00:00:00Z' });
  assert.ok(r.freshness.stale.includes('statements'));
  assert.ok(r.freshness.stale.includes('price'));
  assert.ok(r.warnings.some((w) => /latest balance sheet/.test(w)));
  assert.equal(company().freshness.stale.length, 0);
});

test('no look-ahead: the picture and plan on day i are the same with or without later data', () => {
  const daily = series(600, (i) => 60 + i * 0.05 + 6 * Math.sin(i / 9) + 2 * Math.sin(i / 2.3));
  const full = prepare(daily);
  let compared = 0;
  for (let i = 250; i < 590; i += 7) {
    const a = evaluate(full, i);
    const b = evaluate(prepare(daily.slice(0, i + 1)), i);
    const pick = (e) => JSON.stringify({ trend: e.trend, score: e.score, setup: { ...e.setup, trigger: undefined, exits: undefined }, sup: e.supports, res: e.resistances, R: e.R, A: e.A });
    assert.equal(pick(a), pick(b), `day ${i}`);
    compared++;
  }
  assert.ok(compared > 40);
});

// ---------------------------------------------------------------- backtest costs and benchmark
test('costs: a round-trip cost is charged against the risk, so it weighs more on tight stops', () => {
  close(netR(1, 0.05, 0.002), 1 - 0.04, 1e-12); // 0.2% cost on a 5% stop = 0.04R
  close(netR(1, 0.02, 0.008), 1 - 0.4, 1e-12); // 0.8% cost on a 2% stop = 0.4R
  close(netR(1, 0.001, 0.002), 1 - 0.4, 1e-12); // risk floored at 0.5% so a near-zero stop cannot blow up the cost
});

test('benchmark: trade return is R x risk; random entries in the stock and in SPY use the same span', () => {
  // a stock that rises exactly 1% per trading day and a market that rises 0.5% per day
  const d = Array.from({ length: 300 }, (_, k) => 20200101 + k);
  const series = [{ d, c: d.map((_, k) => 100 * 1.01 ** k) }];
  const market = { d, c: d.map((_, k) => 50 * 1.005 ** k) };
  const list = [
    { stock: 0, signal: String(d[100]), days: 4, R: 2, riskPct: 0.05 }, // +10% on the position
    { stock: 0, signal: String(d[150]), days: 9, R: -1, riskPct: 0.04 }, // -4%
  ];
  const b = benchmarkTrades(list, series, market, d[0], 7);
  close(b.trade.mean, (0.1 - 0.04) / 2, 1e-9);
  close(b.random.mean, (1.01 ** 5 - 1 + 1.01 ** 10 - 1) / 2, 1e-5); // 5 and 10 closes: days + 1, whatever day is drawn
  close(b.market.mean, (1.005 ** 5 - 1 + 1.005 ** 10 - 1) / 2, 1e-5); // SPY on a random day, same span (stored to 5 decimals)
  assert.equal(b.avgDays, 7);
  // same seed, same answer
  assert.deepEqual(benchmarkTrades(list, series, market, d[0], 7), b);
  // a trade on a stock with no price series is left out, not counted as zero
  assert.equal(benchmarkTrades([...list, { stock: 5, signal: String(d[10]), days: 3, R: 1, riskPct: 0.1 }], series, market, d[0], 7).trade.n, 2);
});

// ---------------------------------------------------------------- fair value: sensitivity and plausibility (round 3)
test('fair value moves the right way with growth, margin, discount rate, cash, debt and share count', () => {
  const p = { revenue0: 1000, margin: 0.2, g1: 0.08, r: 0.09, gT: 0.025, netCash: 0, shares: 10 };
  const v = (o) => dcf({ ...p, ...o }).perShare;
  const b = v({});
  close(v({ netCash: 500 }) - b, 50, 1e-9); // 500 more cash over 10 shares: 50 more a share
  close(v({ netCash: -500 }) - b, -50, 1e-9); // 500 more debt: 50 less a share
  close(v({ shares: 20 }), b / 2, 1e-9); // twice the shares (dilution): half the value per share
  assert.ok(v({ r: 0.1 }) < b && v({ r: 0.08 }) > b, 'a higher discount rate lowers the value');
  // strictly rising, with no jumps, as growth and margin rise
  let prev = -Infinity;
  for (let g = -0.05; g <= 0.2001; g += 0.01) {
    const x = v({ g1: g });
    assert.ok(x > prev, `growth ${g.toFixed(2)}`);
    prev = x;
  }
  prev = -Infinity;
  for (let m = 0.02; m <= 0.4001; m += 0.02) {
    const x = v({ margin: m });
    assert.ok(x > prev, `margin ${m.toFixed(2)}`);
    prev = x;
  }
  // value is proportional to margin (cash flow scales, cash does not)
  close(v({ margin: 0.4 }), 2 * b, 1e-9);
});

test('company: cash, debt, outside shareholders and share count change the fair value by the right amount', () => {
  const a = company();
  close(a.fairValue.base - company({ debt: 600e6 }).fairValue.base, 200e6 / 100e6, 0.011); // 200M more debt
  close(company({ cash: 400e6 }).fairValue.base - a.fairValue.base, 200e6 / 100e6, 0.011); // 200M more cash
  const n = company({ nci: 300e6 });
  close(a.fairValue.base - n.fairValue.base, 300e6 / 100e6, 0.011); // 300M of noncontrolling interests
  assert.equal(n.fairValue.inputs.nci, 300e6);
  close(company({ shares: 200e6 }).fairValue.base, a.fairValue.base / 2, 0.011); // twice the shares
});

test('company: a clean company has high data quality', () => {
  const r = company();
  assert.equal(r.dataQuality.level, 'high');
  assert.deepEqual(r.dataQuality.reasons, []);
});

test('company: capital spending far below depreciation withholds the fair value and the verdict', () => {
  const r = company({ da: 0.1, capex: 0.01 });
  assert.equal(r.fairValue, null);
  assert.ok(r.fairValueIssues.some((t) => /capital spending looks incomplete/.test(t)));
  assert.equal(r.dataQuality.level, 'insufficient');
  assert.equal(r.verdict.code, 'UNRELIABLE');
  assert.equal(r.pricePlan, null);
  // normal spending against the same depreciation is fine
  assert.equal(company({ da: 0.1, capex: 0.05 }).dataQuality.level, 'high');
  // amortization of acquired intangibles is not wear on equipment: no flag when depreciation alone is small
  assert.ok(company({ da: 0.1, amort: 0.09, capex: 0.01 }).fairValue);
});

test('company: oil and gas drilling and rental fleets count as capital spending', () => {
  for (const tag of ['PaymentsToExploreAndDevelopOilAndGasProperties', 'PaymentsToAcquireOilAndGasPropertyAndEquipment', 'PaymentsToAcquireEquipmentOnLease']) {
    const r = company({ capexTag: tag });
    close(r.fairValue.base, company().fairValue.base, 0.011);
  }
});

test('company: no free cash flow in the latest year means no fair value from older years', () => {
  const r = company({ noCapexRecent: true });
  assert.equal(r.fairValue, null);
  assert.ok(r.fairValueIssues.some((t) => /no free cash flow for the latest year/.test(t)));
});

test('company: an estimate 3x the price or more is rejected and the verdict withheld', () => {
  const base = company().fairValue.base; // about 80 at a price of 50
  const r = company({ price: base / (FAIR_MAX_RATIO + 0.5) });
  assert.equal(r.fairValue, null);
  assert.ok(r.fairValueRejected && r.fairValueRejected.ratio >= FAIR_MAX_RATIO);
  assert.equal(r.verdict.code, 'UNRELIABLE');
  assert.equal(r.pricePlan, null);
  assert.ok(company({ price: base / (FAIR_MAX_RATIO - 0.5) }).fairValue, 'just under the limit is kept');
});

test('company: debt larger than the value of the cash flows gives no fair value (never a negative one)', () => {
  const r = company({ debt: 9e9 });
  assert.equal(r.fairValue, null);
  assert.ok(r.fairValueIssues.some((t) => /larger than the value of the cash flows/.test(t)));
});

test('company: regulated utilities get no cash-flow valuation', () => {
  const r = company({ sic: 4911 });
  assert.equal(r.fairValue, null);
  assert.equal(r.labels.valuation.label, 'Not rated (utility)');
  assert.equal(r.dataQuality.level, 'limited');
});

test('company: a large lending book is a data-quality limit', () => {
  const r = company({ loans: 0.3 });
  assert.equal(r.dataQuality.level, 'limited');
  assert.ok(r.dataQuality.reasons.some((t) => /lending business/.test(t)));
});

test('company: statements more than 9 months old withhold the verdict', () => {
  const r = company({ fetchedAt: '2025-10-15T00:00:00Z' });
  assert.equal(r.dataQuality.level, 'insufficient');
  assert.ok(r.dataQuality.reasons.some((t) => /statements are more than 9 months old/.test(t)));
  assert.equal(r.verdict.code, 'UNRELIABLE');
});

test('company: total revenues lead over a smaller contract-revenue subset with a longer history', () => {
  const r = company({ revenueSubset: true });
  const last = r.history[r.history.length - 1];
  close(last.revenue, 1000e6 * 1.1 ** 5, 1); // the total, not 70% of it
});

test('company: held-to-maturity debt securities count as short-term investments', () => {
  const a = company();
  const b = company({ htm: 300e6 });
  close(b.keyNumbers.cash - a.keyNumbers.cash, 300e6, 1);
});

// ---------------------------------------------------------------- portfolio replay: growth and drawdown (round 3)
test('portfolio replay: size from the stop, cost per round trip, booked at the exit', () => {
  const dates = Array.from({ length: 20 }, (_, k) => 20240101 + k);
  const win = { signal: String(dates[1]), days: 3, R: 2, riskPct: 0.05, score: 60 };
  const r = portfolioSim([win], dates, { risk: 0.01, maxPositions: 10, maxWeight: 0.2, cost: 0.002 });
  // 1% risk with a 5% stop = 20% of equity; +10% on the position minus 0.2% cost
  close(r.endValue, 1 + 0.2 * (0.1 - 0.002), 1e-4);
  assert.equal(r.taken, 1);
  assert.equal(r.maxDrawdown, 0);
  close(r.cagr, (1 + 0.2 * 0.098) ** (252 / 18) - 1, 1e-4); // 18 trading days from the fill to the last date
  const loss = portfolioSim([{ ...win, R: -1 }], dates, { cost: 0.002 });
  close(loss.maxDrawdown, 0.2 * (0.05 + 0.002), 1e-4);
});

test('portfolio replay: position limits and no borrowing', () => {
  const dates = Array.from({ length: 30 }, (_, k) => 20240101 + k);
  const six = Array.from({ length: 6 }, (_, j) => ({ signal: String(dates[2]), days: 5, R: 1, riskPct: 0.05, score: 50 + j }));
  const a = portfolioSim(six, dates, { maxPositions: 10 });
  assert.equal(a.taken, 5); // 5 x 20% uses all the cash; the sixth does not fit
  assert.equal(a.skipped, 1);
  const b = portfolioSim(six, dates, { maxPositions: 3 });
  assert.equal(b.taken, 3);
  // a trade that exits on its fill day is booked at once
  const c = portfolioSim([{ signal: String(dates[2]), days: 0, R: 1, riskPct: 0.05 }], dates, { cost: 0 });
  close(c.endValue, 1 + 0.2 * 0.05, 1e-6);
});

test('buy and hold: growth, worst fall and reinvested dividends', () => {
  const d = [1, 2, 3, 4];
  const c = [100, 110, 99, 120];
  const p = buyHold(d, c, 1);
  close(p.endValue, 1.2, 1e-9);
  close(p.maxDrawdown, 1 - 99 / 110, 1e-4);
  const t = buyHold(d, c, 1, [{ date: 3, amount: 2 }]);
  close(t.endValue, (0.01 + (0.01 * 2) / 99) * 120, 1e-4);
});

test('benchmark: random windows can be kept inside a period', () => {
  // rises 1% a day for 150 days, then falls 1% a day
  const d = Array.from({ length: 300 }, (_, k) => 20200101 + k);
  const c = d.map((_, k) => (k < 150 ? 100 * 1.01 ** k : 100 * 1.01 ** 149 * 0.99 ** (k - 149)));
  const list = Array.from({ length: 40 }, (_, j) => ({ stock: 0, signal: String(d[10 + j]), days: 4, R: 1, riskPct: 0.05 }));
  const b = benchmarkTrades(list, [{ d, c }], null, d[0], 3, d[149]);
  close(b.random.mean, 1.01 ** 5 - 1, 1e-6); // every window ends by day 149, so all are rising windows
});

test('company: no debt tags with real interest expense means unknown debt, not zero', () => {
  const quiet = company({ noDebtEver: true, interest: 1e6 }); // little interest: no debt is the likely truth
  assert.equal(quiet.keyNumbers.debt, 0);
  assert.notEqual(quiet.dataQuality.level, 'insufficient');
  const r = company({ noDebtEver: true, interest: 30e6 }); // 30M of interest with no debt tagged
  assert.equal(r.keyNumbers.debt, null);
  assert.equal(r.dataQuality.level, 'insufficient');
  assert.ok(r.warnings.some((w) => /no borrowings are tagged/.test(w)));
});

test('live record gate: each trade followed for 20 trading days, months as the results, proven only after enough months beat SPY', () => {
  // 400 days, SPY up 0.1% a day. A record's fill day is index f; SPY is measured from the close before it (f - 1).
  const dates = Array.from({ length: 400 }, (_, i) => new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10));
  const C = dates.map((_, i) => 100 * 1.001 ** i);
  const spy = { dates, C };
  const mk = ({ f, status = 'closed', R = null, days = 10, hR = null, riskPct = 0.05, shariah = 'pass' }) => {
    const r = Array(LOG_FIELDS.length).fill(null);
    const set = (k, v) => { r[LOG_FIELDS.indexOf(k)] = v; };
    set('ticker', 'T' + f); set('signal', dates[f - 1]); set('fillDate', status === 'pending' ? null : dates[f]); set('status', status);
    set('shariah', shariah); set('R', R); set('riskPct', riskPct); set('days', status === 'closed' ? days : null); set('hR', hR);
    set('exitDate', status === 'closed' ? dates[f + days] : null);
    return r;
  };
  const spy11 = 1.001 ** 11 - 1; // a 10-day trade: SPY from the close before the fill to the exit
  // 8 months of trades (a fill every other day, January to August), alternating +1R and +0.5R on 5% risk:
  // +3.75% a trade before costs, far above SPY's 1.1% over the same days
  const strong = { started: dates[0], records: Array.from({ length: 121 }, (_, k) => mk({ f: 1 + 2 * k, R: k % 2 ? 1 : 0.5 })) };
  const p = liveProof(strong, spy, { cost: 0.002 });
  assert.equal(p.months, 8);
  assert.equal(p.n, 121);
  assert.equal(p.horizon, PROOF_H);
  assert.ok(Math.abs(p.avgTrade - (0.0375 - 0.002)) < 0.002, `average trade after costs ${p.avgTrade}`);
  assert.ok(Math.abs(p.avgSpy - spy11) < 1e-4, `SPY over the same days ${p.avgSpy}`);
  assert.ok(p.ciLow > 0, 'beats SPY in 8 months');
  assert.equal(p.proven, false, 'eight months and 121 trades never qualify: the gate needs 12 months, 300 trades, every kind of market and more');
  // the same edge over 4 months is not enough
  const four = liveProof({ records: strong.records.filter((r) => r[LOG_FIELDS.indexOf('fillDate')] < '2026-05-01') }, spy);
  assert.equal(four.months, 4);
  assert.equal(four.proven, false);
  // trades that lose to SPY are never proven, however many months
  const weak = liveProof({ records: Array.from({ length: 121 }, (_, k) => mk({ f: 1 + 2 * k, R: k % 2 ? 0.3 : -0.2 })) }, spy);
  assert.ok(weak.months === 8 && weak.avgDiff < 0 && !weak.proven, 'loses to SPY: not proven');
  // early exits do not count early: trades filled less than 20 days ago wait, even the ones already stopped out
  const young = liveProof({ records: Array.from({ length: 50 }, (_, k) => mk({ f: 385 + (k % 10), R: -1, days: 1 })) }, spy);
  assert.ok(young.n === 0 && young.months === 0 && young.waiting === 50 && !young.proven, `young stop-outs wait: ${JSON.stringify(young)}`);
  // which trades count, and how: one month of mature trades (minTrades 1 so the single month counts)
  const mixed = { records: [
    mk({ f: 300, status: 'open', R: 0.9, hR: 0.5, riskPct: 0.04 }), // still open after 20 days: its 20-day result hR
    mk({ f: 300, R: -1, days: 5, riskPct: 0.04 }), // closed inside the 20 days: the trade itself
    mk({ f: 300, R: 2, days: 30, hR: 0.8, riskPct: 0.04 }), // closed after 30 days: still its 20-day result
    mk({ f: 300, R: 2, days: 30, riskPct: 0.04 }), // older record without hR: cannot be measured, left out
    mk({ f: 390, R: -1, days: 1 }), mk({ f: 395, status: 'open', R: 0.2 }), // filled under 20 days ago: waiting
    mk({ f: 300, R: 3, days: 5, shariah: 'fail' }), mk({ f: 300, status: 'pending' }), // not halal, not filled: ignored
  ] };
  const m = liveProof(mixed, spy, { minTrades: 1, cost: 0.002 });
  assert.ok(m.n === 3 && m.months === 1 && m.waiting === 2, `counted ${JSON.stringify(m)}`);
  close(m.avgTrade, (0.5 * 0.04 - 1 * 0.04 + 0.8 * 0.04) / 3 - 0.002, 1e-4, 'average of the three 20-day results after costs');
  close(m.avgSpy, (2 * (C[320] / C[299] - 1) + (C[305] / C[299] - 1)) / 3, 1e-4, 'SPY to day 20, or to the exit');
  assert.ok(m.ciLow === null && !m.proven, 'one month: no range, not proven');
  // no market data: nothing can be proven
  assert.equal(liveProof(strong, null).proven, false);
});

test('signal log: each filled trade also gets its result cut off 20 trading days after the fill (hR)', () => {
  const daily = series(300, () => 100); // flat: stop and target are never touched
  const P = prepare(daily);
  const mkRec = (i) => {
    const r = Array(LOG_FIELDS.length).fill(null);
    const set = (k, v) => { r[LOG_FIELDS.indexOf(k)] = v; };
    set('ticker', 'FLAT'); set('signal', P.dates[i]); set('setup', 'pullback'); set('fill', 'stop');
    set('entry', 100.5); set('maxEntry', 103.25); set('stop', 95); set('t1', 120); set('t2', 130); set('shariah', 'pass'); set('status', 'pending');
    return r;
  };
  const F = Object.fromEntries(LOG_FIELDS.map((k, j) => [k, j]));
  const { records } = updateStock([mkRec(260), mkRec(290)], P, null, {});
  const [a, b] = records;
  // signal at 260: filled at 100.5 on bar 261, still open at the end (bar 299), but 20 bars after the fill it was at 100
  assert.equal(a[F.status], 'open');
  close(a[F.hR], (100 - 100.5) / (100.5 - 95), 0.001, 'R at the close 20 trading days after the fill');
  // signal at 290: fewer than 20 bars since the fill, so no 20-day result yet
  assert.equal(b[F.status], 'open');
  assert.equal(b[F.hR], null);
});

// ---------------------------------------------------------------- long-term backtest
test('splits: dated at the first filing whose cover share count jumped, not at the next annual report', () => {
  const ann = (start, end, val, filed, form = '10-K') => ({ start, end, val, filed, form, accn: 'a-' + filed, fy: 0, fp: 'FY' });
  const cov = (end, val, filed, form) => ({ end, val, filed, form, accn: 'a-' + filed });
  const facts = {
    'us-gaap': { WeightedAverageNumberOfDilutedSharesOutstanding: { units: { shares: [
      ann('2022-04-01', '2023-03-31', 26.0e6, '2023-05-20'), ann('2022-04-01', '2023-03-31', 26.0e6, '2024-05-20'),
      ann('2023-04-01', '2024-03-31', 25.6e6, '2024-05-20'),
      ann('2023-04-01', '2024-03-31', 153.6e6, '2025-05-22'), ann('2024-04-01', '2025-03-31', 152.0e6, '2025-05-22'),
    ] } } },
    dei: { EntityCommonStockSharesOutstanding: { units: { shares: [
      cov('2024-05-09', 25.4e6, '2024-05-20', '10-K'), cov('2024-07-20', 25.4e6, '2024-07-25', '10-Q'),
      cov('2024-10-11', 151.9e6, '2024-10-24', '10-Q'), cov('2025-01-16', 151.7e6, '2025-01-30', '10-Q'), cov('2025-05-09', 149.4e6, '2025-05-22', '10-K'),
    ] } } },
  };
  const s = splitsFromRestatements(new FactBook(facts));
  assert.equal(s.length, 1);
  close(s[0].ratio, 6, 0.01, '6-for-1');
  assert.equal(s[0].date, '2024-10-24', 'the first quarterly report with the new count, not the next annual report');
  // seeing only what was filed by a date: the restatement is not known yet, so no split
  assert.equal(splitsFromRestatements(new FactBook(facts, '2025-01-31')).length, 0);
  // the replay takes every split the filings reveal, and leaves out a company whose share count needed market data
  assert.equal(replaySplits(facts, { sharesSource: 'market data (Nasdaq)' }), null);
  const withRecent = replaySplits(facts, { sharesSource: 'shares outstanding as of 2026-07-09, adjusted for a 3-for-1 split' });
  assert.equal(withRecent.length, 2);
  assert.equal(withRecent[1].ratio, 3);
});

test('long-term backtest: month-end prices, forward returns and the shortlist portfolio', () => {
  // month-ends: last trading day of each month, with the next session's close for the order
  const daily = [
    { date: '2020-01-30', c: 10 }, { date: '2020-01-31', c: 11 }, { date: '2020-02-03', c: 12 }, { date: '2020-02-28', c: 13 }, { date: '2020-03-02', c: 14 },
  ];
  assert.deepEqual(monthEnds(daily), [1, 3, 4]);
  assert.deepEqual(pxRows(daily), [['2020-01-31', 11, 12], ['2020-02-28', 13, 14], ['2020-03-02', 14, null]]);
  // xirr: 100 a month for 12 months growing 1% a month is 12.7% a year
  const dep = Array.from({ length: 12 }, (_, k) => [k, 100]);
  const fv = dep.reduce((s, [k, a]) => s + a * 1.01 ** (12 - k), 0);
  close(xirrMonthly(dep, fv, 12), 1.01 ** 12 - 1, 1e-6, 'money-weighted return');
  // Newey-West: the mean is the mean; a steady series has no spread
  assert.equal(nwMean([0.1, 0.1, 0.1, 0.1], 2).mean, 0.1);
  // a toy market: SPY flat; stock A on the shortlist rises 2% a month; stock B (not on it) falls 1% a month
  const months = 40;
  const mk = (t, f, snapAt) => JSON.stringify({ t, rows: Array.from({ length: months }, (_, k) => snapAt(k)).filter(Boolean),
    px: Array.from({ length: months }, (_, k) => [`20${String(10 + Math.floor(k / 12)).padStart(2, '0')}-${String((k % 12) + 1).padStart(2, '0')}-28`, f(k), f(k + 0.03)]) });
  const date = (k) => `20${String(10 + Math.floor(k / 12)).padStart(2, '0')}-${String((k % 12) + 1).padStart(2, '0')}-28`;
  const snap = (k, verdict, upside, extra = {}) => SNAP_FIELDS.map((f) => ({ date: date(k), verdict, quality: 80, health: 80, valuation: 'U', fair: null, buyBelow: null, trimAbove: null, dq: 'H', shariah: 'pass', price: null, upside, confidence: 'High', ...extra })[f]);
  const lines = [
    JSON.stringify({ t: '$SPY', px: Array.from({ length: months }, (_, k) => [date(k), 100, 100]) }),
    mk('A', (k) => 10 * 1.02 ** k, (k) => snap(k, 'BUY', 0.5)),
    mk('B', (k) => 10 * 0.99 ** k, (k) => snap(k, 'PASS', -0.1)),
  ];
  const D = loadData(lines);
  assert.equal(D.months.length, months);
  const f = forwardTest(D, { h: 12 });
  close(f.picks, 1.02 ** 12 / 1.02 ** 0.03 - 1, 1e-3, 'shortlist pick: A over 12 months, bought the next session');
  close(f.spy, 0, 1e-9);
  assert.ok(f.vsUniverse.mean > 0 && f.monthsBeatingSpy === 1, 'A beats the average stock and SPY every month');
  const p = simulate(D, { from: 0, to: months - 1, monthly: 300 });
  assert.equal(p.deposited, 300 * (months - 1));
  assert.ok(p.positions === 1 && p.fundShare > 0.5, `one stock is capped (2 months of money, then 10% of the portfolio); the rest goes to the fund: ${JSON.stringify(p)}`);
  // twelve rising shortlist stocks: the money is spread over them and grows
  const many = [lines[0], ...Array.from({ length: 12 }, (_, j) => mk('S' + j, (k) => 10 * 1.02 ** k, (k) => snap(k, 'BUY', 0.5 - j / 100)))];
  const pm = simulate(loadData(many), { from: 0, to: months - 1, monthly: 300 });
  assert.ok(pm.positions >= 10 && pm.yearly > 0.2 && pm.fundShare < 0.1, `spread over the shortlist and growing: ${JSON.stringify(pm)}`);
  const s = simulateSpy(D, { from: 0, to: months - 1, monthly: 300 });
  assert.ok(Math.abs(s.yearly) < 0.01, 'flat SPY earns about nothing (fees only)');
  // selling rules: A turns weak (verdict AVOID_WEAK) at month 20 while below its average cost
  const lines2 = [lines[0], mk('A', (k) => (k < 20 ? 10 * 1.02 ** k : 10 * 1.02 ** 20 * 0.6), (k) => snap(k, k < 20 ? 'BUY' : 'AVOID_WEAK', 0.5))];
  const D2 = loadData(lines2);
  const healthy = simulate(D2, { from: 0, to: 30, monthly: 300, rule: 'healthy' });
  const wait = simulate(D2, { from: 0, to: 30, monthly: 300, rule: 'wait' });
  assert.ok(healthy.sellsBusiness === 1 && wait.sellsBusiness === 0, `healthy sells the weakened business, wait holds a loser: ${healthy.sellsBusiness}/${wait.sellsBusiness}`);
  // Shariah failure: every rule sells
  const D3 = loadData([lines[0], mk('A', (k) => 10, (k) => snap(k, k < 5 ? 'BUY' : 'AVOID_SHARIAH', 0.5, { shariah: k < 5 ? 'pass' : 'fail' }))]);
  assert.equal(simulate(D3, { from: 0, to: 10, monthly: 300, rule: 'never' }).positions, 0);
});

test('long-term backtest: other ways to build the list, judged by the rules in PREREGISTERED.md', () => {
  // momentum skips the latest month: the close a month ago over the close 12 months ago
  const c = Array.from({ length: 14 }, (_, k) => 100 + k);
  close(momentum(c, 13), 112 / 101 - 1, 1e-12, '12-1 month momentum');
  assert.equal(momentum(c, 11), null, 'needs 12 months of prices');
  // ranks: ties share their average rank; stocks without the number are left out
  assert.deepEqual([...pctRanks([{ ci: 0, q: 1 }, { ci: 1, q: 2 }, { ci: 2, q: 2 }, { ci: 3, q: null }], 'q').entries()], [[0, 0], [1, 0.75], [2, 0.75]]);
  // the best 20%, keeping a stock tied with the last one
  assert.deepEqual(topShare([5, 4, 4, 3, 2, 1, 0, -1, -2, -3].map((score, ci) => ({ ci, score }))), [0, 1, 2]);
  // a toy market over 60 months: 12 stocks rise about 2% a month, 12 fall about 2%, with some noise; the falling ones
  // have the better quality scores and the bigger discounts; SPY is flat
  const months = 60;
  const date = (k) => `20${String(10 + Math.floor(k / 12)).padStart(2, '0')}-${String((k % 12) + 1).padStart(2, '0')}-28`;
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const stock = (t, drift, quality, upside) => {
    const p = [10];
    for (let k = 1; k < months; k++) p.push(p[k - 1] * (1 + drift + (rnd() - 0.5) * 0.02));
    const row = (k) => SNAP_FIELDS.map((f) => ({ date: date(k), verdict: 'BUY', quality, health: 70, valuation: 'U', fair: null, buyBelow: null, trimAbove: null, dq: 'H', shariah: 'pass', price: p[k], upside, confidence: 'High', cap: null })[f]);
    return JSON.stringify({ t, rows: p.map((_, k) => row(k)), px: p.map((x, k) => [date(k), x, x]) });
  };
  const lines = [
    JSON.stringify({ t: '$SPY', px: Array.from({ length: months }, (_, k) => [date(k), 100, 100]) }),
    ...Array.from({ length: 12 }, (_, j) => stock('R' + j, 0.02, 50 + j, 0.1)),
    ...Array.from({ length: 12 }, (_, j) => stock('F' + j, -0.02, 70 + j, 0.5)),
  ];
  const D = loadData(lines);
  const picks = altPicks(D);
  const rising = (ci) => D.comps[ci].t.startsWith('R');
  assert.deepEqual(picks.momentum[5], [], 'no momentum before 12 months of prices');
  assert.ok(picks.momentum[20].length === 5 && picks.momentum[20].every(rising), `momentum picks the best 20% of trends: ${picks.momentum[20]}`);
  assert.ok(picks.quality[20].length === 5 && !picks.quality[20].some(rising), 'quality picks the best quality scores (here the falling stocks)');
  assert.ok(picks.listTrend[20].length === 12 && picks.listTrend[20].every(rising), 'the list with a trend filter keeps the rising stocks');
  const rep = report(D, { randomRuns: 10 });
  assert.deepEqual(Object.keys(rep.alternatives), Object.keys(ALTERNATIVES));
  const m = rep.alternatives.momentum;
  assert.ok(m.forward.h12.vsUniverse.mean > 0 && m.checks.beatsAverage && m.checks.bothHalves && m.checks.beatsRandom && m.pass, `momentum passes all three checks here: ${JSON.stringify(m.checks)}`);
  const q = rep.alternatives.quality;
  assert.ok(q.forward.h12.vsUniverse.mean < 0 && !q.checks.beatsAverage && !q.pass, 'quality fails here');
  assert.ok(['momentum', 'listTrend', 'qualityMomentum'].includes(rep.alternativePassed), `the passing alternative with the highest t is named: ${rep.alternativePassed}`);
  assert.ok(rep.forwardHalves.half1.months > 0 && rep.forwardHalves.half2.months > 0 && rep.middle, 'the current list is tested on both halves too');
});

test('long-term backtest: the trend label of the replay is the one the chart page shows', () => {
  // a year of rising prices, then a slide, then a recovery: the labels must match lib/technical.js evaluate()
  const daily = [];
  let p = 50;
  for (let i = 0; i < 520; i++) {
    p *= i < 260 ? 1.003 : i < 380 ? 0.996 : 1.004;
    p *= 1 + Math.sin(i / 7) * 0.004;
    daily.push({ date: `d${i}`, o: p, h: p * 1.01, l: p * 0.99, c: p, v: 1e6 });
  }
  const P = prepare(daily);
  const C = daily.map((d) => d.c);
  const s50 = sma(C, 50);
  const s200 = sma(C, 200);
  const seen = new Set();
  for (const i of [120, 230, 270, 300, 340, 379, 400, 430, 470, 519]) {
    const want = evaluate(P, i).trend;
    assert.equal(trendAt(C, s50, s200, i), want, `bar ${i}`);
    seen.add(want);
  }
  assert.ok(seen.size >= 3, `the test covers several trends: ${[...seen]}`);
  assert.equal(trendAt(C, s50, s200, 30), null, 'no label before 50 days');
});

test('long-term backtest: the Portfolio page picks, tested with its own buying and selling rules', () => {
  // 30 stocks over 48 months in 3 sectors: quality, growth and health decide the long-term ideas; at most 2 a sector
  const months = 48;
  const date = (k) => `20${String(10 + Math.floor(k / 12)).padStart(2, '0')}-${String((k % 12) + 1).padStart(2, '0')}-28`;
  const sectors = ['Tech', 'Health', 'Energy'];
  const row = (k, o) => SNAP_FIELDS.map((f) => ({ date: date(k), verdict: 'BUY', quality: 80, health: 70, valuation: 'U', fair: 200, buyBelow: 100, trimAbove: 400, dq: 'H', shariah: 'pass', price: 100, upside: 0.3, confidence: 'High', cap: 5000, growth: 60, trend: 'up', ...o })[f]);
  const stock = (j, drift, snap) => {
    const px = Array.from({ length: months }, (_, k) => 100 * (1 + drift) ** k);
    return JSON.stringify({ t: 'S' + j, sector: sectors[j % 3], rows: px.map((x, k) => row(k, { price: x, ...snap(k, x) })), px: px.map((x, k) => [date(k), x, x]) });
  };
  const lines = [JSON.stringify({ t: '$SPY', px: Array.from({ length: months }, (_, k) => [date(k), 100, 100]) })];
  // S0..S9: the best scores (quality 95) and rising 2% a month; S10..S29: lower scores, flat
  for (let j = 0; j < 30; j++) lines.push(stock(j, j < 10 ? 0.02 : 0, () => ({ quality: j < 10 ? 95 : 72, growth: j < 10 ? 80 : 55 })));
  const D = loadData(lines);
  const ideas = planIdeas(D, 5, 'long', 6);
  assert.equal(ideas.length, 6);
  const bySector = new Map();
  ideas.forEach((ci) => bySector.set(D.comps[ci].sector, (bySector.get(D.comps[ci].sector) || 0) + 1));
  assert.ok([...bySector.values()].every((n) => n <= 2), 'at most 2 ideas per sector');
  assert.ok(ideas.every((ci) => Number(D.comps[ci].t.slice(1)) < 10), 'the best-scored stocks come first');
  // a stock below quality 70, or one in a falling trend for the medium term, is not an idea
  assert.equal(PLAN_POOLS.long.filter({ verdict: 'BUY', quality: 65, growth: 80, health: 80, shariah: 'pass', price: 10, dq: 'H', cap: 5000 }), false);
  assert.equal(PLAN_POOLS.mid.filter({ verdict: 'BUY', quality: 80, growth: 80, health: 80, shariah: 'pass', price: 90, buyBelow: 100, upside: 0.3, dq: 'H', cap: 5000, trend: 'down' }), false);
  // the money, under the rules before 3 Nov 2026: one stock a month while there are fewer than 10, then top-ups; never
  // more than 12 stocks here
  const trades = [];
  const r = simulatePlan(D, { from: 0, to: months - 1, monthly: 300, pool: 'long', policy: false, onTrade: (t) => trades.push(t) });
  const buysByMonth = new Map();
  trades.filter((t) => t.side === 'buy').forEach((t) => buysByMonth.set(t.k, (buysByMonth.get(t.k) || 0) + 1));
  assert.ok([...buysByMonth.values()].every((n) => n === 1), 'one buy a month (no sales here, so only new money)');
  assert.equal(new Set(trades.filter((t) => t.side === 'buy').slice(0, 10).map((t) => t.t)).size, 10, 'the first 10 months each start a new stock');
  assert.ok(r.positions >= 10 && r.positions <= 12 && r.fundShare === 0, `10 to 12 stocks, nothing left for the fund: ${JSON.stringify(r)}`);
  const random = simulatePlan(D, { from: 0, to: months - 1, monthly: 300, pool: 'long', pick: 'random', seed: 3, policy: false });
  assert.ok(r.yearly > random.yearly, `the page's picks (the rising stocks) beat random ones here: ${r.yearly} vs ${random.yearly}`);
  // the limits as first built on 3 Nov 2026 (version 1, kept to compare with): no buy in a stock already 10% of the
  // portfolio or in a sector already 40% of the stocks, and winners above 15% cut back to 10% once there are 10 stocks
  const pt = [];
  const rp = simulatePlan(D, { from: 0, to: months - 1, monthly: 300, pool: 'long', policy: 1, onTrade: (t) => pt.push(t) });
  const pbuys = pt.filter((t) => t.side === 'buy');
  assert.ok(pbuys.length > 0 && pbuys.every((t) => t.weightBefore < 0.1 + 1e-9), 'version 1: no buy in a stock already 10% of the portfolio');
  assert.ok(pbuys.some((t) => t.weightAfter > 0.1 + 1e-9), 'version 1: a buy could still take a stock past 10% (what version 2 fixes)');
  assert.ok(pbuys.every((t) => t.sectorBefore < 0.4 + 1e-9), 'no buy in a sector already 40% of the stocks');
  assert.ok(rp.sellsSize > 0 && pt.some((t) => t.side === 'sell' && t.why === 'size'), `winners above 15% are trimmed: ${JSON.stringify(rp)}`);
  assert.ok(rp.positions >= 10, `the policy still builds a full portfolio: ${rp.positions} stocks`);
  // the approved rules (version 2, the default): no buy takes a stock past 10%, counting the month's money
  const p2 = [];
  const r2 = simulatePlan(D, { from: 0, to: months - 1, monthly: 300, pool: 'long', onTrade: (t) => p2.push(t) });
  const b2 = p2.filter((t) => t.side === 'buy');
  assert.equal(POLICY_VERSION, 2);
  assert.ok(b2.length > 0 && b2.every((t) => t.weightAfter <= 0.1 + 1e-9), `version 2: no stock above 10% after a buy (largest ${Math.max(...b2.map((t) => t.weightAfter))})`);
  assert.ok(b2.every((t) => t.value >= POLICY_RULES.minOrder - 1e-9), 'version 2: no order under $100');
  assert.ok(b2.every((t) => t.sectorBefore < 0.4 + 1e-9), 'version 2: the sector rule as before');
  assert.ok(b2[0].k >= 3, `version 2: the first three months ($300, $600, $900 in all) leave no stock $100 of room, so they go to the fund: first buy in month ${b2[0].k}`);
  // (no size trims here: with every buy capped at 10%, the rising stocks never reach 15%; version 1 overshot and had to trim)
  assert.ok(r2.positions >= 10, `version 2 still builds a full portfolio: ${JSON.stringify(r2)}`);
  // a held stock whose halal status turns "review" gets no more money under the policy, but did under the old rules
  const rv = loadData([lines[0], ...Array.from({ length: 12 }, (_, j) => stock(j, 0, (k) => ({ shariah: j === 0 && k >= 3 ? 'review' : 'pass' })))]);
  const before = [];
  simulatePlan(rv, { from: 0, to: months - 1, monthly: 300, pool: 'long', policy: false, onTrade: (t) => before.push(t) });
  const after = [];
  simulatePlan(rv, { from: 0, to: months - 1, monthly: 300, pool: 'long', onTrade: (t) => after.push(t) });
  assert.ok(before.some((t) => t.side === 'buy' && t.t === 'S0' && t.k >= 3), 'the old rules topped up a stock under review');
  assert.ok(after.filter((t) => t.side === 'buy').every((t) => t.shariah === 'pass'), 'the policy buys only clear halal passes');
  // medium term: sold at fair value. A stock reaching its fair value of 200 is sold once
  const mid = loadData([lines[0], ...Array.from({ length: 12 }, (_, j) => stock(j, 0.03, (k, x) => ({ fair: 150, buyBelow: 110, upside: 150 / x - 1 })))]);
  const mt = [];
  simulatePlan(mid, { from: 0, to: months - 1, monthly: 300, pool: 'mid', onTrade: (t) => mt.push(t) });
  assert.ok(mt.some((t) => t.side === 'sell' && t.why === 'fair value'), 'medium-term holdings are sold at fair value');
  // the report judges each kind of pick by rule 1
  const rep = report(D, { randomRuns: 10 });
  assert.ok(rep.plan.long && rep.plan.mid && rep.plan.long.decision.verdict && rep.decision.method && rep.review && rep.pools, 'the report carries the Portfolio page test and the split it sets');
});

test('position-size rules: every boundary (PREREGISTERED.md, section 6)', () => {
  assert.deepEqual(POLICY_RULES, { buyCap: 0.1, trimAt: 0.15, trimTo: 0.1, sectorMax: 0.4, minOrder: 100 });
  // new purchase: capped at what keeps the stock at or under 10% of the whole portfolio after the buy
  close(buyRoom(0, 10000), 1000, 1e-9, 'a new stock in a $10,000 portfolio: up to $1,000');
  close(buyRoom(990, 10000), 10, 1e-9, '9.9%: room for $10');
  assert.equal(worthAnOrder(buyRoom(990, 10000)), false, '9.9% of $10,000: $10 is under the $100 an order needs, so no buy');
  close(buyRoom(9900, 100000), 100, 1e-9, '9.9% of $100,000: room for exactly $100');
  assert.equal(worthAnOrder(buyRoom(9900, 100000)), true, '... which is an order');
  assert.equal(buyRoom(1000, 10000), 0, 'exactly 10%: no room');
  assert.equal(buyRoom(0.1 * 3, 3), 0, '10% plus a rounding error is still 10%');
  assert.equal(buyRoom(1200, 10000), 0, 'an existing position at 12% (grown there): no new money');
  close(buyRoom(900, 9000 + 1000), 100, 1e-9, 'the money about to be invested counts: $900 of $9,000, with $1,000 coming in');
  assert.equal(buyRoom(500, 0), 0, 'no portfolio, no room');
  // trim: above 15% (not at it), back to 10%, at any number of stocks (the functions do not even know the number)
  assert.equal(trimSale(1500, 10000), 0, 'exactly 15%: not trimmed');
  assert.equal(trimSale(0.15 * 7, 7), 0, '15% plus a rounding error is not above 15%');
  close(trimSale(1501, 10000), 501, 1e-9, '15.01%: sell $501, back to 10%');
  close(trimSale(2000, 10000), 1000, 1e-9, '20%: sell $1,000');
  assert.equal(trimSale(1200, 10000), 0, 'between 10% and 15%: held, not trimmed');
  close(trimSale(2000, 10000, 0.15, 0.1) / 2000, 0.5, 1e-12, 'half of a 20% position goes');
  // sector: no new money once it is 40% or more of the stocks
  assert.equal(sectorOpen(400, 1000), false, 'exactly 40%: closed');
  assert.equal(sectorOpen(399.99, 1000), true, 'just under 40%: open');
  assert.equal(sectorOpen(0, 0), true, 'the first stock of a new portfolio is always allowed');
  // a portfolio of 5, 10 and 15 stocks, $10,000 in all with the rest in the fund: the same rules at every size
  const book = (vals, fund) => ({ vals, total: vals.reduce((a, b) => a + b, 0) + fund });
  for (const [n, b] of [[5, book([2000, 1000, 1000, 1000, 1000], 4000)], [10, book([1600, ...Array(9).fill(600)], 3000)], [15, book([1500, 1550, ...Array(13).fill(300)], 3050)]]) {
    assert.equal(b.vals.length, n);
    close(b.total, 10000, 1e-9, `${n} stocks: $10,000 in all`);
    const sales = b.vals.map((v) => trimSale(v, b.total));
    const rooms = b.vals.map((v) => buyRoom(v, b.total));
    if (n === 5) { close(sales[0], 1000, 1e-9, '5 stocks: the 20% one is cut to 10%'); assert.ok(sales.slice(1).every((x) => x === 0) && rooms.slice(1).every((x) => x === 0), '5 stocks: the others sit at exactly 10%: no trim, no buy'); }
    if (n === 10) { close(sales[0], 600, 1e-9, '10 stocks: the 16% one is cut to 10%'); assert.ok(rooms.slice(1).every((x) => Math.abs(x - 400) < 1e-9), '10 stocks: each 6% one can take $400 more'); }
    if (n === 15) { assert.equal(sales[0], 0, '15 stocks: exactly 15% is kept'); close(sales[1], 550, 1e-9, '15 stocks: 15.5% is cut to 10%'); assert.ok(rooms.slice(2).every((x) => Math.abs(x - 700) < 1e-9), '15 stocks: each 3% one can take $700 more'); }
  }
});

test('position-size rules: the page runs exactly the same rules as the 10-year test', () => {
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const a = page.indexOf('// ---- policy.js (start)');
  const b = page.indexOf('// ---- policy.js (end)');
  assert.ok(a > 0 && b > a, 'the page has the policy.js block');
  const inPage = page.slice(page.indexOf('\n', a) + 1, b).replace(/\s+$/, '').split('\n').map((l) => l.replace(/^  /, '')).join('\n');
  const mod = fs.readFileSync(new URL('../lib/policy.js', import.meta.url), 'utf8').split('\nexport {')[0].replace(/\s+$/, '');
  assert.equal(inPage, mod, 'index.html and lib/policy.js must hold the same rules, character for character');
});

test('position-size rules: the 10-year test trims at any number of stocks, and keeps the old versions apart', () => {
  // 4 stocks in 4 sectors; S0 rises 8% a month, the rest are flat. Under version 1 (trim only from 10 stocks) S0 is never
  // trimmed; under version 2 it is cut back to 10% whenever it passes 15%
  const months = 36;
  const date = (k) => `20${String(10 + Math.floor(k / 12)).padStart(2, '0')}-${String((k % 12) + 1).padStart(2, '0')}-28`;
  const row = (k, o) => SNAP_FIELDS.map((f) => ({ date: date(k), verdict: 'BUY', quality: 90, health: 70, valuation: 'U', fair: 1e9, buyBelow: 1e9, trimAbove: null, dq: 'H', shariah: 'pass', price: 100, upside: 0.3, confidence: 'High', cap: 5000, growth: 70, trend: 'up', ...o })[f]);
  const stock = (j, drift) => {
    const px = Array.from({ length: months }, (_, k) => 100 * (1 + drift) ** k);
    return JSON.stringify({ t: 'S' + j, sector: ['Tech', 'Health', 'Energy', 'Retail'][j], rows: px.map((x, k) => row(k, { price: x })), px: px.map((x, k) => [date(k), x, x]) });
  };
  const lines = [JSON.stringify({ t: '$SPY', px: Array.from({ length: months }, (_, k) => [date(k), 100, 100]) }), stock(0, 0.08), stock(1, 0), stock(2, 0), stock(3, 0)];
  const D = loadData(lines);
  const run = (policy) => { const t = []; const r = simulatePlan(D, { from: 0, to: months - 1, monthly: 1000, pool: 'long', policy, onTrade: (x) => t.push(x) }); return { r, t }; };
  const v1 = run(1);
  const v2 = run(2);
  assert.ok(v1.r.positions <= 4 && v2.r.positions <= 4, 'never more than the 4 stocks there are');
  assert.equal(v1.r.sellsSize, 0, 'version 1: no size trim with fewer than 10 stocks');
  assert.ok(v2.r.sellsSize > 0 && v2.t.some((x) => x.side === 'sell' && x.why === 'size' && x.t === 'S0'), `version 2: S0 is trimmed at 4 stocks: ${JSON.stringify(v2.r)}`);
  assert.deepEqual(run(true).r, v2.r, 'policy: true is the approved version');
  assert.equal(run(false).r.sellsSize, 0, 'the original rules have no size rule at all');
});

test('system health: what the nightly run could and could not do', () => {
  const base = {
    builtAt: '2026-11-04T03:30:00Z', priceDate: '2026-11-03', commit: 'abc1234def', universe: 2000, analysed: 1990,
    failed: [{ t: 'AAA', err: 'timeout' }], noHistory: 20, historyOff: false, verdicts: { BUY: 100, UNRELIABLE: 50, 'NA:foreign': 300 },
    shariah: { pass: 900, review: 80, fail: 1000, other: 10 }, earnings: { companies: 700, failures: 0, days: 60 }, spyDate: '2026-11-03',
    lt: { generated: '2026-11-03T16:08:42Z', to: '2026-10', rulesVersion: 2 }, policyVersion: 2, record: { days: 3, chain: { ok: true } },
  };
  const by = (H) => Object.fromEntries(H.checks.map((c) => [c.id, c]));
  let H = healthChecks(base);
  let c = by(H);
  assert.equal(H.worst, 'ok', 'a normal night is all clear (information lines do not count as problems)');
  assert.equal(c.coverage.status, 'ok');
  assert.ok(c.coverage.text.includes('1,990 of 2,000 (99.5%)') && c.coverage.text.includes('1 could not be downloaded tonight (AAA)'), c.coverage.text);
  assert.ok(c.withheld.status === 'info' && c.withheld.text.startsWith('350 companies get no verdict'), c.withheld.text);
  assert.ok(c.halal.text.includes('900 pass, 1,000 fail, 80 unresolved and 10 not screened'), `the four groups add up to the companies analysed: ${c.halal.text}`);
  assert.ok(!by(healthChecks({ ...base, shariah: { pass: 900, review: 80, fail: 1010, other: 0 } })).halal.text.includes('not screened'), 'no empty group');
  // report dates are counted among the companies analysed, never the whole calendar (it lists more companies than the site follows)
  assert.ok(c.earnings.text.startsWith('700 of the 1,990 companies analysed report in the next 12 weeks.'), c.earnings.text);
  assert.ok(by(healthChecks({ ...base, earnings: { companies: 700, failures: 1, days: 60 } })).earnings.text.includes('1 day of the calendar could not be read'), 'one day, singular');
  assert.equal(c.lt.status, 'ok');
  assert.ok(c.lt.text.includes('with your approved rules'), c.lt.text);
  assert.equal(H.commit, 'abc1234def');
  // coverage: 97% and up is fine, 90% to 97% a warning, under 90% a problem
  assert.equal(by(healthChecks({ ...base, analysed: 1940 })).coverage.status, 'ok', '97.0%');
  assert.equal(by(healthChecks({ ...base, analysed: 1939 })).coverage.status, 'warn', '96.95%');
  assert.equal(by(healthChecks({ ...base, analysed: 1799 })).coverage.status, 'bad', '89.95%');
  // price history: off is a problem; more than 5% missing a warning
  assert.equal(by(healthChecks({ ...base, historyOff: true })).history.status, 'bad');
  assert.equal(by(healthChecks({ ...base, noHistory: 100 })).history.status, 'warn', '5.03% of 1,990 without history');
  assert.equal(by(healthChecks({ ...base, noHistory: 99 })).history.status, 'ok', '4.97%');
  // the 10-year test: missing, run with older rules, or more than LT_MAX_DAYS old is a warning
  assert.equal(by(healthChecks({ ...base, lt: null })).lt.status, 'warn');
  const old = by(healthChecks({ ...base, lt: { ...base.lt, rulesVersion: 1 } })).lt;
  assert.ok(old.status === 'warn' && old.text.includes('older version of your rules'), old.text);
  assert.equal(by(healthChecks({ ...base, builtAt: '2026-12-14T03:30:00Z' })).lt.status, 'ok', `${LT_MAX_DAYS} days old (40.5, rounded) is still fine`);
  assert.equal(by(healthChecks({ ...base, builtAt: '2026-12-15T03:30:00Z' })).lt.status, 'warn', `older than ${LT_MAX_DAYS} days`);
  // the permanent record: a broken chain is a problem, a skipped night a warning
  const broken = healthChecks({ ...base, record: { days: 3, chain: { ok: false, at: '2026-11-04' } } });
  assert.ok(broken.worst === 'bad' && by(broken).record.text.includes('2026-11-04'), JSON.stringify(by(broken).record));
  assert.equal(by(healthChecks({ ...base, record: { skipped: 'not read' } })).record.status, 'warn');
  // S&P 500 data a day behind, and a calendar with failed days
  assert.equal(by(healthChecks({ ...base, spyDate: '2026-11-02' })).market.status, 'warn');
  assert.equal(by(healthChecks({ ...base, earnings: { companies: 600, failures: 2 } })).earnings.status, 'warn');
});

test('long-term backtest: the plan judged on many five-year periods (PREREGISTERED.md, section 5)', () => {
  const months = 48;
  const date = (k) => `20${String(10 + Math.floor(k / 12)).padStart(2, '0')}-${String((k % 12) + 1).padStart(2, '0')}-28`;
  const sectors = ['Tech', 'Health', 'Energy'];
  const row = (k, o) => SNAP_FIELDS.map((f) => ({ date: date(k), verdict: 'BUY', quality: 80, health: 70, valuation: 'U', fair: 200, buyBelow: 100, trimAbove: 400, dq: 'H', shariah: 'pass', price: 100, upside: 0.3, confidence: 'High', cap: 5000, growth: 60, trend: 'up', ...o })[f]);
  const stock = (j, drift, snap) => {
    const px = Array.from({ length: months }, (_, k) => 100 * (1 + drift) ** k);
    return JSON.stringify({ t: 'S' + j, sector: sectors[j % 3], rows: px.map((x, k) => row(k, { price: x, ...snap(k, x) })), px: px.map((x, k) => [date(k), x, x]) });
  };
  // the S&P 500 rises 0.5% a month; S0..S9 have the best scores and rise 2% a month; S10..S29 are flat
  const spyPx = (k) => 100 * 1.005 ** k;
  const lines = [JSON.stringify({ t: '$SPY', px: Array.from({ length: months }, (_, k) => [date(k), spyPx(k), spyPx(k)]) })];
  for (let j = 0; j < 30; j++) lines.push(stock(j, j < 10 ? 0.02 : 0, () => ({ quality: j < 10 ? 95 : 72, growth: j < 10 ? 80 : 55 })));
  const D = loadData(lines);
  const W = planWindows(D, { from: 0, to: months - 1, pool: 'long', len: 24, runs: 5 });
  assert.equal(W.n, months - 24, 'one period starting at each month-end that has 24 months after it');
  assert.deepEqual([W.first, W.last], [D.months[0], D.months[months - 1 - 24]]);
  assert.deepEqual([W.beatRandom, W.beatSpy], [1, 1], `the rising stocks win in every period here: ${JSON.stringify(W)}`);
  assert.ok(W.vsSpy > 0 && W.worstVsSpy > 0 && W.plan > W.random);
  assert.equal(WINDOW_MONTHS, 60);
  // the pass marks
  const f = (mean, t) => ({ vsUniverse: { mean, t } });
  const strong = { fwd12: f(0.05, 2.5), half1: f(0.01, 0.5), half2: f(0.02, 1) };
  assert.equal(decideWindows({ W, ...strong }).verdict, 'stocks');
  assert.equal(decideWindows({ W, ...strong }).stocks, 0.7);
  assert.equal(decideWindows({ W, ...strong, fwd12: f(0.05, 1.9) }).verdict, 'mixed', 'a t below 2 is not enough for 70%');
  assert.equal(decideWindows({ W, ...strong, half1: f(-0.01, -0.5) }).verdict, 'mixed', 'behind the average stock in one half');
  assert.equal(decideWindows({ W: { ...W, beatRandom: 0.74 }, ...strong }).verdict, 'mixed', 'under three quarters of the periods');
  assert.equal(decideWindows({ W: { ...W, beatSpy: 0.49 }, ...strong }).verdict, 'mixed', 'behind the S&P 500 in most periods');
  assert.equal(decideWindows({ W: { ...W, beatRandom: 0.49 }, ...strong }).verdict, 'fund', 'behind random picks in most periods');
  assert.equal(decideWindows({ W, ...strong, fwd12: f(-0.01, -1) }).verdict, 'fund', 'ideas behind the average stock');
  assert.equal(decideWindows({ W: { n: 0 }, ...strong }).verdict, 'fund', 'no periods, no evidence');
  // the report keeps the single-path result next to the periods
  const rep = report(D, { randomRuns: 5 });
  assert.equal(rep.plan.long.windows.n, 0, 'four years of data hold no five-year period');
  assert.equal(rep.plan.long.decision.verdict, 'fund');
  assert.ok(rep.plan.long.decisionSinglePath.verdict && rep.plan.long.forward.h24 && rep.plan.long.forward.h36, 'rule 1 on one path, and the ideas 2 and 3 years on');
});

test('company news: notable filings of the last 120 days, with 8-K items and links', async () => {
  const { notableFilings } = await import('../lib/data.js');
  const recent = {
    form: ['8-K', '4', '10-Q', 'SC 13G', '8-K', 'NT 10-K', '8-K'],
    filingDate: ['2026-10-20', '2026-10-19', '2026-10-01', '2026-09-30', '2026-08-01', '2026-07-15', '2026-05-01'],
    items: ['2.02,9.01', '', '', '', '4.02', '', '5.02'],
    accessionNumber: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'],
    primaryDocument: ['d1.htm', 'd2.xml', 'd3.htm', 'd4.htm', 'd5.htm', 'd6.htm', 'd7.htm'],
  };
  const out = notableFilings(recent, 120, Date.parse('2026-10-27T12:00:00Z'));
  assert.deepEqual(out.map((f) => f.form), ['8-K', '10-Q', '8-K', 'NT 10-K'], 'insider forms and passive stakes are left out, and filings older than 120 days');
  assert.deepEqual(out[0].items, ['2.02'], 'item 9.01 (exhibits) is not news');
  assert.equal(out[2].items[0], '4.02');
  assert.equal(out[0].accession, 'a1');
  assert.equal(out[0].doc, 'd1.htm');
  assert.deepEqual(notableFilings(undefined), []);
});

test('permanent record: what changed each day, sealed in a chain that shows any edit', () => {
  const fields = ['ticker', 'sector', 'price', 'verdict', 'shariah', 'quality', 'health', 'growth', 'fair', 'upside', 'buyBelow', 'trimAbove', 'trend', 'dq'];
  const row = (o) => fields.map((k) => ({ sector: 'Tech', price: 100, verdict: 'BUY', shariah: 'pass', quality: 80, health: 70, growth: 60, fair: 140, upside: 0.4, buyBelow: 120, trimAbove: 200, trend: 'up', dq: 'high', ...o })[k]);
  const day1 = rowsOf({ fields, rows: [row({ ticker: 'AAA' }), row({ ticker: 'BBB', verdict: 'WATCH', price: 150 }), row({ ticker: 'CCC', price: 210 })] });
  assert.deepEqual(stateOf(day1[0]), { v: 'BUY', s: 'pass', buy: true, trim: false });
  assert.equal(stateOf({ ...day1[0], shariah: 'review' }).buy, false, 'no buy zone without a clear halal pass');
  // the first day is the starting point: every company's verdict, plus the zones it is in
  const e1 = dayEvents(null, day1);
  assert.equal(e1.filter((e) => e.k === 'verdict').length, 3);
  assert.ok(e1.some((e) => e.k === 'buy_in' && e.t === 'AAA') && e1.some((e) => e.k === 'trim_in' && e.t === 'CCC'));
  assert.ok(e1.some((e) => e.k === 'pick_in'), 'the Portfolio page picks are recorded too');
  const s1 = stateFile('2026-11-03', day1);
  assert.deepEqual(s1.co.AAA, ['BUY', 'pass', 1, 0]);
  // the next day: AAA weakens, BBB comes under review (and stops being a pick), CCC falls below its trim price but
  // stays above its buy price; unchanged facts are not repeated
  const day2 = rowsOf({ fields, rows: [row({ ticker: 'AAA', verdict: 'AVOID_WEAK' }), row({ ticker: 'BBB', verdict: 'WATCH', price: 150, shariah: 'review' }), row({ ticker: 'CCC', price: 190 })] });
  const e2 = dayEvents(s1, day2, { before: [['AAA', '2026-11-03', 'pullback', 1, 'pending']], after: [['AAA', '2026-11-03', 'pullback', 1, 'open'], ['CCC', '2026-11-04', 'breakout', 2, 'pending']] });
  const kinds = e2.map((e) => `${e.k}:${e.t}`);
  assert.ok(kinds.includes('verdict:AAA') && kinds.includes('buy_out:AAA') && kinds.includes('halal:BBB') && kinds.includes('trim_out:CCC') && !kinds.includes('buy_in:CCC') && kinds.includes('pick_out:BBB'), kinds.join(' '));
  assert.equal(e2.find((e) => e.k === 'verdict').from, 'BUY');
  assert.equal(e2.filter((e) => e.k === 'signal').length, 2, 'a signal that changed and a new one');
  assert.equal(groupOf(e2.find((e) => e.k === 'verdict')), 'sell_weak');
  assert.equal(groupOf(e2.find((e) => e.k === 'halal')), null, 'a move to review is not a sell call');
  // a weak verdict that only shows because the halal fail or the data problem went away is not a new sell call
  assert.equal(groupOf({ k: 'verdict', t: 'X', v: 'AVOID_WEAK', from: 'AVOID_SHARIAH' }), null);
  assert.equal(groupOf({ k: 'verdict', t: 'X', v: 'SPECULATIVE', from: 'UNRELIABLE' }), null);
  assert.equal(groupOf({ k: 'verdict', t: 'X', v: 'AVOID_WEAK', from: 'WATCH' }), 'sell_weak');
  assert.equal(dayEvents(stateFile('2026-11-04', day2), day2).filter((e) => e.k !== 'pick_in' && e.k !== 'pick_out').length, 0, 'nothing new, nothing recorded');
  // the chain: each file carries the fingerprint of the one before
  const f1 = dayFile({ date: '2026-11-03', built: 'x', prevHash: null, events: e1, baseline: true });
  const f2 = dayFile({ date: '2026-11-04', built: 'y', prevHash: sha256(f1), events: e2 });
  const f3 = dayFile({ date: '2026-11-04', built: 'z', prevHash: sha256(f2), events: [] });
  const files = [{ name: dayName('2026-11-03'), text: f1 }, { name: dayName('2026-11-04'), text: f2 }, { name: dayName('2026-11-04', 2), text: f3 }];
  assert.deepEqual(files.map((f) => f.name).slice().sort(), files.map((f) => f.name), 'a second file for the same day sorts after the first');
  assert.equal(verifyChain(files).ok, true);
  assert.equal(parseDay(f2).events.length, e2.length);
  const edited = [files[0], { ...files[1], text: files[1].text.replace('AVOID_WEAK', 'BUY') }, files[2]];
  assert.deepEqual([verifyChain(edited).ok, verifyChain(edited).at], [false, dayName('2026-11-04', 2)], 'an edited day breaks the chain at the next file');
  assert.equal(verifyChain([files[0], files[2]]).ok, false, 'a removed day breaks the chain');
});

test('permanent record: each call is followed from the next session against the S&P 500', () => {
  const n = 300;
  const d = Int32Array.from({ length: n }, (_, i) => 20260100 + i); // simple increasing day numbers
  const up = { d, c: Float64Array.from({ length: n }, (_, i) => 100 * 1.01 ** i) };
  const flat = { d, c: Float64Array.from({ length: n }, () => 100) };
  const day = (i) => { const x = String(20260100 + i); return `${x.slice(0, 4)}-${x.slice(4, 6)}-${x.slice(6)}`; };
  const calls = [
    { date: day(10), e: { k: 'buy_in', t: 'UP' } },
    { date: day(10), e: { k: 'trim_in', t: 'UP' } },
    { date: day(290), e: { k: 'buy_in', t: 'UP' } }, // too recent for a month
    { date: day(10), e: { k: 'buy_out', t: 'UP' } }, // not a call that is followed
  ];
  const r = followUp(calls, (t) => (t === 'UP' ? up : null), flat);
  assert.equal(r.buy.n, 2);
  assert.equal(r.buy.h['1m'].n, 1, 'only the call old enough is counted');
  assert.ok(Math.abs(r.buy.h['1m'].ret - (1.01 ** 21 - 1)) < 1e-4, 'from the close of the next session, 21 trading days');
  assert.equal(r.buy.h['1m'].spy, 0);
  assert.equal(r.buy.h['1m'].beat, 1);
  assert.equal(r.buy.h['12m'].n, 1, 'day 10 + 1 + 252 is still inside the 300 days');
  assert.equal(r.trim.up, false, 'for a trim call, a rise afterwards counts against it');
  assert.equal(r.sell_weak.n, 0);
});

test('permanent record: every call next to random halal stocks on the same days (section 7.1)', () => {
  const n = 300;
  const d = Int32Array.from({ length: n }, (_, i) => 20260100 + i);
  const series = (f) => ({ d, c: Float64Array.from({ length: n }, (_, i) => 100 * f ** i) });
  const C = { UP: series(1.01), FLAT: series(1), DOWN: series(0.995), BIG: series(0.99) };
  const spy = series(1);
  const closesOf = (t) => C[t] || C[t.replace(/\d+$/, '')] || null; // UP1, UP2... follow UP (a repeat on one company counts once)
  const day = (i) => { const x = String(20260100 + i); return `${x.slice(0, 4)}-${x.slice(4, 6)}-${x.slice(6)}`; };
  // the yardstick of one day: the average of every halal-pass company, and the shares in the tails
  const Y = yardstick(['FLAT', 'DOWN', 'NOPRICE'], day(10), null, closesOf, spy);
  const down1m = 0.995 ** 21 - 1;
  assert.equal(Y[0].n, 2, 'a company without prices is left out');
  assert.ok(Math.abs(Y[0].rel - down1m / 2) < 1e-12 && Y[0].beat === 0 && Y[0].t10 === 0);
  const Y12 = Y[3];
  assert.ok(Math.abs(Y12.t10 - 0.5) < 1e-12, 'DOWN trails by more than 10 points over 12 months (0.995^252 - 1 is about -72%)');
  // calls in two months (these test days number 100 a month), each paired with its own day's yardstick: UP against
  // FLAT and DOWN
  const yardOf = (c) => yardstick(['FLAT', 'DOWN'], c.date, null, closesOf, spy);
  const calls = [10, 11, 12, 110, 111, 112].map((i) => ({ date: day(i), e: { k: 'buy_in', t: `UP${i}` } }));
  const r = followUp(calls, closesOf, spy, { yardOf }).buy.h['1m'];
  const up1m = 1.01 ** 21 - 1;
  assert.equal(r.y.n, 6);
  assert.ok(Math.abs(r.y.diff - down1m / 2) < 1e-4, 'the yardstick over the same calls');
  assert.ok(Math.abs(r.y.gap - (up1m - down1m / 2)) < 1e-4, 'the gap: calls minus yardstick');
  assert.ok(r.y.lo !== null && r.y.lo <= r.y.gap + 1e-9 && r.y.hi >= r.y.gap - 1e-9 && r.y.lo > 0 && r.y.ahead && !r.y.behind, `the same gap every time: a narrow interval above zero ${JSON.stringify(r.y)}`);
  assert.ok(r.y.p < 0.001, 'and a small p-value');
  assert.deepEqual([r.y.months, r.y.need, r.y.short], [2, 2, false], 'the 1-month read needs calls in 2 months');
  // calls in fewer months than twice the horizon: too short to judge
  const few = followUp(calls.slice(0, 3), closesOf, spy, { yardOf }).buy.h['1m'].y;
  assert.deepEqual([few.lo, few.hi, few.p, few.months, few.short, few.ahead], [null, null, null, 1, true, false]);
  // a call no better than its yardstick: the interval includes zero
  const mixed = [10, 11, 12, 110, 111, 112].map((i, j) => ({ date: day(i), e: { k: 'buy_in', t: `${j % 2 ? 'UP' : 'BIG'}${i}` } }));
  const m = followUp(mixed, closesOf, spy, { yardOf: (c) => yardstick(['UP', 'BIG'], c.date, null, closesOf, spy) }).buy.h['1m'].y;
  assert.ok(m.lo < 0 && m.hi > 0 && !m.ahead && !m.behind, `half better, half worse: ${JSON.stringify(m)}`);
  // the calls' own tails: BIG trails by more than 10 points at 12 months, UP beats by more than 20
  const early = [10, 11, 12, 13, 14, 15].map((i, j) => ({ date: day(i), e: { k: 'buy_in', t: `${j % 2 ? 'UP' : 'BIG'}${i}` } }));
  const tails = followUp(early, closesOf, spy).buy.h['12m'];
  assert.deepEqual([tails.n, tails.t10, tails.b10, tails.b20, tails.y], [6, 0.5, 0.5, 0.5, undefined], 'without a yardstick, only the calls');
  // the previous method (section 7.1), kept for comparison only: whole days resampled with the same seed, exactly as
  // before (these values are what the code on main gave on 6 Nov 2026), none under 5 days
  const days = [[0.1, 2], [-0.05, 1], [0.02, 3], [0.2, 1], [-0.1, 2], [0.03, 1]];
  assert.deepEqual(dayInterval(days), [-0.017, 0.06875]);
  assert.equal(dayInterval(days.slice(0, PREV_MIN_DAYS - 1)), null);
  assert.deepEqual([r.y.prev.days, r.y.prev.lo !== null], [6, true], 'the record keeps the previous interval beside the new one');
});

test('permanent record: section 7.3 as amended (7.3.3), one test for calls close together and companies called again', () => {
  // Student's t, against published values
  const near = (a, b, e = 2e-4) => Math.abs(a - b) < e;
  assert.ok(near(tQuantile(0.95, 1), 6.3138) && near(tQuantile(0.95, 2), 2.92) && near(tQuantile(0.95, 10), 1.8125) && near(tQuantile(0.95, 1e5), 1.6449));
  assert.ok(near(tUpper(2, 10), 0.036694, 1e-6) && near(tUpper(3, 5), 0.01505, 1e-5) && near(tUpper(-1, 4), 0.81305, 1e-5) && tUpper(0, 7) === 0.5);
  assert.equal(OVERLAP_FACTOR, 4 / 3, 'neighbouring cohorts share a sixth of their months: the cohort variance is raised by a third');
  // calls: [month number, company, gap to random halal stocks]
  const spread = Array.from({ length: 48 }, (_, k) => [24300 + (k % 24), `C${k}`, 0.02 + 0.01 * Math.sin(k)]);
  const T = gapTest(spread, { horizon: 12, up: true });
  assert.deepEqual(T, gapTest(spread, { horizon: 12, up: true }), 'the same record always gives the same answer');
  assert.deepEqual([T.months, T.need, T.short, T.periods, T.cohorts, T.companies, T.df], [24, 24, false, 2, 2, 48, 1], '24 months of calls: two cohorts, so one degree of freedom');
  assert.ok(T.lo > 0 && T.p > PASS_ALPHA / 6, `ahead every month, but two years are two observations: no pass yet (p ${T.p})`);
  const tenYears = Array.from({ length: 240 }, (_, k) => [24300 + (k % 120), `C${k}`, 0.02 + 0.01 * Math.sin(k)]);
  const L = gapTest(tenYears, { horizon: 12, up: true });
  assert.ok(L.df === 9 && L.p < PASS_ALPHA / 6, `the same edge for ten years passes (p ${L.p})`);
  assert.equal(gapTest(spread.filter((c) => c[0] < 24323), { horizon: 12 }).short, true, '23 months: too short for the 12-month result');
  assert.equal(gapTest([[0, 'A', 1], [5, 'A', 1], [12, 'A', 1], [13, 'A', 1], [30, 'A', 1]], { horizon: 12 }).periods, 3, 'separate periods: from months 0, 12 and 30');
  // one company called again and again: it counts as about one company, not thirty independent calls
  const oneCo = [...Array.from({ length: 30 }, (_, k) => [24300 + (k % 12), 'SAME', 0.1]), ...Array.from({ length: 30 }, (_, k) => [24300 + (k % 12), `X${k}`, -0.01])];
  const manyCo = oneCo.map(([m, , g], i) => [m, `Z${i}`, g]);
  const C = gapTest(oneCo, { horizon: 1, up: true });
  const M = gapTest(manyCo, { horizon: 1, up: true });
  assert.ok(C.p > 0.1 && M.p < 0.001 && C.df < M.df, `the same gaps: from one company p ${C.p}, from sixty p ${M.p}`);
  // a good year then a bad year is two observations that disagree, not 48 calls
  const years = Array.from({ length: 48 }, (_, k) => [24300 + (k % 24), `Y${k}`, (k % 24) < 12 ? 0.08 : -0.04]);
  const mixed = Array.from({ length: 48 }, (_, k) => [24300 + (k % 24), `Y${k}`, k % 2 ? 0.08 : -0.04]);
  const Y = gapTest(years, { horizon: 12, up: true });
  const X = gapTest(mixed, { horizon: 12, up: true });
  assert.ok(Y.lo < 0 && Y.hi > 0 && Y.hi - Y.lo > 5 * (X.hi - X.lo), `the same calls, sorted into a good and a bad year, are far less certain: ${JSON.stringify([Y.lo, Y.hi, X.lo, X.hi])}`);
  // sell and trim calls: a negative gap is good
  const down = gapTest(tenYears.map(([m, t, g]) => [m, t, -g]), { horizon: 12, up: false });
  assert.ok(down.hi < 0 && down.p < PASS_ALPHA / 6);
  assert.deepEqual(MONTHS_PER_HORIZON, { '1m': 1, '3m': 3, '6m': 6, '12m': 12 });
});

test('permanent record: section 7.3, the six kinds at 12 months tested as one family (Holm)', () => {
  const kind = (y, x = {}) => ({ n: 40, matured: 40, wrong: 0.3, ...x, y: { t10: 0.45, b10: 0.32, short: false, ahead: false, behind: false, lo: -0.01, hi: 0.05, ...y } });
  const groups = (k12) => Object.fromEntries(Object.entries(k12).map(([k, v]) => [k, { label: k, h: { '12m': v } }]));
  const G = judgeKinds(groups({
    buy: kind({ p: 0.001, ahead: true, lo: 0.01 }),
    pick_long: kind({ p: 0.01, ahead: true, lo: 0.005 }), // under 2.5% alone, not after five other kinds
    pick_mid: kind({ p: 0.4 }),
    trim: kind({ p: 0.6, behind: true, lo: 0.02, hi: 0.06 }, { wrong: 0.2 }), // a sell-side call whose stocks kept rising
    sell_weak: kind({ p: 0.001 }, { matured: 12, n: 12 }), // too few calls: counted in the family as p = 1
    hold_fall: kind({ p: 0.002, short: true }),
  }));
  const v = (k) => G[k].h['12m'].verdict;
  assert.deepEqual(['buy', 'pick_long', 'pick_mid', 'trim', 'sell_weak', 'hold_fall'].map(v), ['pass', 'undecided', 'undecided', 'warn', 'waiting', 'short']);
  assert.deepEqual([G.buy.h['12m'].holm.rank, G.buy.h['12m'].holm.of], [1, 6]);
  assert.ok(Math.abs(G.buy.h['12m'].holm.alpha - PASS_ALPHA / 6) < 1e-12 && Math.abs(G.pick_long.h['12m'].holm.alpha - PASS_ALPHA / 5) < 1e-12);
  assert.equal(G.buy.h['12m'].provisional, true, 'provisional under 100 matured calls');
  // a pass also needs no more wrong calls than random halal stocks
  const W = judgeKinds(groups({ buy: kind({ p: 0.0001, ahead: true, lo: 0.02 }, { wrong: 0.5 }) }));
  assert.equal(W.buy.h['12m'].verdict, 'undecided');
  assert.equal(MIN_MATURED, 30);
  // the previous method's verdict is kept beside the new one, for comparison only: here the old 90% interval over days
  // was wholly above zero, while the new test is not convinced
  const P = judgeKinds(groups({ buy: kind({ p: 0.2, prev: { lo: 0.004, hi: 0.06, days: 40 } }), trim: kind({ p: 0.9, behind: true, prev: { lo: 0.01, hi: 0.08, days: 40 } }), pick_mid: kind({ p: 0.9, prev: { lo: null, hi: null, days: 3 } }) }));
  assert.deepEqual([P.buy.h['12m'].verdict, P.buy.h['12m'].previous.verdict], ['undecided', 'pass']);
  assert.deepEqual([P.trim.h['12m'].verdict, P.trim.h['12m'].previous.verdict], ['warn', 'fail']);
  assert.deepEqual([P.pick_mid.h['12m'].previous.verdict, P.pick_mid.h['12m'].previous.version], ['short', 3]);
  // one source for the numbers the page shows
  assert.deepEqual([THRESHOLDS.family, THRESHOLDS.alpha, THRESHOLDS.minMatured, THRESHOLDS.finalMatured, THRESHOLDS.monthsPerHorizon['12m'] * 2, FINAL_MATURED, MEASURES_VERSION], [6, 0.025, 30, 100, 24, 100, 4]);
});

test('permanent record: section 7.3, every pass is exactly what an independent Holm step-down allows', () => {
  const kinds = Object.keys(GROUPS);
  assert.deepEqual(kinds, ['buy', 'pick_long', 'pick_mid', 'trim', 'sell_weak', 'hold_fall'], 'the family is these six kinds of call, nothing else');
  // a reference Holm step-down, written separately from lib/records.js
  const holmRef = (ps, alpha) => {
    const idx = ps.map((p, i) => i).sort((a, b) => ps[a] - ps[b]);
    const rejected = new Set();
    for (let j = 0; j < idx.length; j++) { if (ps[idx[j]] <= alpha / (idx.length - j)) rejected.add(idx[j]); else break; }
    return rejected;
  };
  let seed = 12345;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let agree = 0;
  let passes = 0;
  const trials = 3000;
  for (let t = 0; t < trials; t++) {
    // tiny, borderline and large p-values, and some kinds not testable yet (too few matured calls)
    const ps = kinds.map(() => { const r = rnd(); return r < 0.3 ? rnd() * 0.006 : r < 0.5 ? 0.0035 + rnd() * 0.003 : rnd(); });
    const testable = kinds.map(() => rnd() > 0.2);
    const G = Object.fromEntries(kinds.map((k, i) => [k, { label: k, h: { '12m': { n: 40, matured: testable[i] ? 40 : 29, wrong: 0.1, y: { p: ps[i], t10: 0.5, b10: 0.5, short: false, ahead: true, behind: false, lo: 0.01, hi: 0.05 } } } }]));
    judgeKinds(G);
    const ref = holmRef(kinds.map((k, i) => (testable[i] ? ps[i] : 1)), 0.025);
    const got = kinds.map((k, i) => (G[k].h['12m'].verdict === 'pass' ? i : -1)).filter((i) => i >= 0);
    if (got.length === ref.size && got.every((i) => ref.has(i))) agree++;
    passes += got.length;
  }
  assert.equal(agree, trials, 'the same kinds pass as under the reference, in every trial');
  assert.ok(passes > 500, `the trials include passes (${passes}), so the comparison is not empty`);
  assert.ok(Math.abs(PASS_ALPHA / kinds.length - 0.0041667) < 1e-6, 'the strictest threshold: 2.5% / 6 = 0.42%');
});

test('permanent record: the nightly step pairs each call with the halal-pass companies of its own day', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recyard-'));
  const fields = ['ticker', 'sector', 'price', 'verdict', 'shariah', 'quality', 'health', 'growth', 'fair', 'upside', 'buyBelow', 'trimAbove', 'trend', 'dq'];
  const row = (o) => fields.map((k) => ({ sector: 'Tech', price: 100, verdict: 'BUY', shariah: 'pass', quality: 80, health: 70, growth: 60, fair: 140, upside: 0.4, buyBelow: 120, trimAbove: 200, trend: 'up', dq: 'high', ...o })[k]);
  // AAA is in the buy zone; BBB passes the screen but is not a buy (WATCH, above its buy price); CCC fails the screen
  const rows = rowsOf({ fields, rows: [row({ ticker: 'AAA' }), row({ ticker: 'BBB', verdict: 'WATCH', price: 150 }), row({ ticker: 'CCC', shariah: 'fail' })] });
  updateRecord({ dir, date: '2026-11-04', built: '2026-11-05T03:30:00Z', rows });
  const n = 40;
  const d = Int32Array.from({ length: n }, (_, i) => 20261105 + i);
  const series = (f) => ({ d, c: Float64Array.from({ length: n }, (_, i) => 100 * f ** i) });
  const C = { AAA: series(1.01), BBB: series(0.99), CCC: series(1.05), SPY: series(1) };
  const R = updateRecord({ dir, date: '2026-12-10', built: '2026-12-11T03:30:00Z', rows, closesOf: (t) => C[t] || null, spy: C.SPY });
  const h1 = R.standing.buy.h['1m'];
  const a = 1.01 ** 21 - 1;
  const yard = (a + (0.99 ** 21 - 1)) / 2; // AAA and BBB passed the screen that day; CCC did not, so it is not in it
  assert.equal(h1.n, 1);
  assert.ok(Math.abs(h1.diff - a) < 1e-4, JSON.stringify(h1));
  assert.ok(h1.y && h1.y.n === 1 && Math.abs(h1.y.diff - yard) < 1e-4 && Math.abs(h1.y.gap - (a - yard)) < 1e-4, JSON.stringify(h1.y));
  assert.deepEqual([h1.y.months, h1.y.short, h1.y.lo], [1, true, null], 'calls in one month: no verdict');
  // section 7.3: only the 12-month results of the calls made since the start get a verdict; the starting point and the
  // 1, 3 and 6-month reads never do
  for (const g of Object.keys(GROUPS)) {
    assert.equal(R.groups[g].h['12m'].verdict, 'waiting');
    for (const h of ['1m', '3m', '6m']) assert.equal(R.groups[g].h[h].verdict, undefined, `${g} ${h}`);
    for (const h of ['1m', '3m', '6m', '12m']) assert.equal(R.standing[g].h[h].verdict, undefined, `standing ${g} ${h}`);
  }
  assert.deepEqual([R.measures, R.previousMeasures, R.returns, R.thresholds], [4, 3, 'price', THRESHOLDS]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('permanent record: section 7.2, sessions, companies that stop trading, unpriceable calls and dividends', async () => {
  const n = 300;
  const d = Int32Array.from({ length: n }, (_, i) => 20260100 + i);
  const spy = { d, c: Float64Array.from({ length: n }, () => 100) };
  const day = (i) => { const x = String(20260100 + i); return `${x.slice(0, 4)}-${x.slice(4, 6)}-${x.slice(6)}`; };
  const cut = (k, f = 1) => ({ d: d.slice(0, k), c: Float64Array.from({ length: k }, (_, i) => 100 * f ** i) });
  const C = {
    LIVE: cut(n, 1.001),
    GONE: cut(50, 0.99), // stopped trading after 50 sessions (taken over, delisted or bankrupt)
    LATE: cut(n - 3, 1), // three sessions behind the S&P 500: not stopped, the latest horizon waits
  };
  const call = (t, i = 10) => ({ date: day(i), e: { k: 'buy_in', t } });
  const r = followUp([call('LIVE'), call('GONE'), call('NOPRICE')], (t) => C[t] || null, spy).buy.h;
  // GONE: 12 months after the call it has been stopped for far more than STOP_SESSIONS sessions: its return runs to its
  // last close and is 0% after that; it counts at that return
  const gone = 0.99 ** 38 - 1; // entered at session 11, last close at session 49
  assert.equal(r['12m'].st, 1);
  assert.equal(r['12m'].n, 2, 'LIVE and GONE are followed; NOPRICE is not');
  assert.ok(Math.abs(r['12m'].ret - ((1.001 ** 252 - 1) + gone) / 2) < 1e-4, JSON.stringify(r['12m']));
  // NOPRICE: unpriceable at every horizon that has come. It counts as wrong, never as a success, and is left out of
  // the averages
  assert.deepEqual([r['12m'].up, r['12m'].matured], [1, 3]);
  assert.ok(Math.abs(r['12m'].wrong - 2 / 3) < 1e-4, `GONE trailed by more than 10 points and NOPRICE is wrong: ${r['12m'].wrong}`);
  // a company a few sessions behind is not stopped: its latest horizon waits for its prices
  const late = followUp([call('LATE', n - 25)], (t) => C[t] || null, spy).buy.h['1m']; // its 1-month session comes after its last close
  assert.deepEqual([late.n, late.up || 0], [0, 0], 'waiting, not stopped and not unpriceable');
  assert.equal(STOP_SESSIONS, 10);
  // dividends (section 7.3): one switch for every figure, off for now, so prices only for the call and the S&P 500
  // alike even when both histories are there
  const flat = { FLAT: cut(n, 1) };
  const div = { asOf: 20260400, div: [[20260120, 2]] }; // 2% paid on session 20
  const spyDiv = { asOf: 20260400, div: [[20260130, 1]] }; // 1% on session 30
  assert.equal(TOTAL_RETURNS, false);
  const off = followUp([call('FLAT')], (t) => flat[t] || null, spy, { divOf: () => div, spyDiv }).buy.h['1m'];
  assert.deepEqual([off.ret, off.spy, off.po], [0, 0, 1], 'the switch off: dividends are never used, never mixed');
  const offYard = yardstick(['FLAT'], day(10), null, (t) => flat[t] || null, spy, () => div, spyDiv)[0];
  assert.deepEqual([offYard.ret, offYard.spy], [0, 0], 'random halal stocks: prices only too');
  // with the switch on (a dated amendment), dividends are reinvested at the ex-day close
  const tr = followUp([call('FLAT')], (t) => flat[t] || null, spy, { divOf: () => div, spyDiv, total: true }).buy.h['1m'];
  assert.ok(Math.abs(tr.ret - 0.02) < 1e-9 && Math.abs(tr.spy - 0.01) < 1e-9 && tr.po === 0, JSON.stringify(tr));
  const stale = followUp([call('FLAT')], (t) => flat[t] || null, spy, { divOf: () => ({ ...div, asOf: 20260120 }), spyDiv, total: true }).buy.h['1m'];
  assert.deepEqual([stale.ret, stale.spy, stale.po], [0, 0, 1], 'dividends read only up to before the horizon: prices only for both, and counted');
  // the record's price archive: one file a night, never replaced; a second write that day keeps only what is new
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recprice-'));
  assert.deepEqual(writePrices(dir, '2026-11-04', { closes: { AAA: 10, BBB: 20 }, div: { AAA: { asOf: 20261104, div: [[20261001, 0.5]] } } }), { file: '2026-11-04.json', closes: 2, div: 1 });
  assert.equal(writePrices(dir, '2026-11-04', { closes: { AAA: 11 } }), null, 'the first observation of a day is kept');
  assert.equal(writePrices(dir, '2026-11-04', { closes: { AAA: 11, CCC: 5 } }).file, '2026-11-04_2.json');
  writePrices(dir, '2026-11-05', { closes: { AAA: 12 }, div: { AAA: { asOf: 20261105, div: [[20261001, 0.5], [20261105, 0.5]] } } });
  const A = readPrices(dir);
  assert.deepEqual([...A.series.get('AAA').d], [20261104, 20261105]);
  assert.deepEqual([...A.series.get('AAA').c], [10, 12], 'the first observation of the 4th, not the later 11');
  assert.deepEqual(A.divs.get('AAA'), { asOf: 20261105, div: [[20261001, 0.5], [20261105, 0.5]] });
  assert.deepEqual([...A.series.get('CCC').d], [20261104]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('permanent record: a company that leaves the price source is still followed from the record\'s own archive', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recarch-'));
  const fields = ['ticker', 'sector', 'price', 'verdict', 'shariah', 'quality', 'health', 'growth', 'fair', 'upside', 'buyBelow', 'trimAbove', 'trend', 'dq'];
  const row = (o) => fields.map((k) => ({ sector: 'Tech', price: 100, verdict: 'BUY', shariah: 'pass', quality: 80, health: 70, growth: 60, fair: 140, upside: 0.4, buyBelow: 120, trimAbove: 200, trend: 'up', dq: 'high', ...o })[k]);
  const rows = rowsOf({ fields, rows: [row({ ticker: 'AAA' }), row({ ticker: 'BBB', verdict: 'WATCH', price: 150 })] });
  updateRecord({ dir, date: '2026-11-04', built: '2026-11-05T03:30:00Z', rows });
  assert.deepEqual(trackedTickers(dir, '2026-11-04'), ['AAA', 'BBB'], 'companies in a call, and every halal-pass company of a yardstick');
  assert.deepEqual(trackedTickers(dir, '2027-12-31'), followedTickers(dir), 'a yardstick older than PRICE_DAYS no longer needs prices; a call always does');
  // AAA is archived for 30 nights while it trades, then the source stops giving it (taken over at 130)
  const dates = Array.from({ length: 300 }, (_, i) => 20261105 + i);
  const spy = { d: Int32Array.from(dates), c: Float64Array.from(dates, () => 100) };
  for (let i = 0; i < 30; i++) {
    const x = String(dates[i]);
    writePrices(dir, `${x.slice(0, 4)}-${x.slice(4, 6)}-${x.slice(6)}`, { closes: { AAA: 100 + i } });
  }
  const R = updateRecord({ dir, date: '2027-12-01', built: '2027-12-02T03:30:00Z', rows: rowsOf({ fields, rows: [row({ ticker: 'BBB', verdict: 'WATCH', price: 150 })] }), closesOf: () => null, spy });
  const h12 = R.standing.buy.h['12m'];
  assert.equal(h12.n, 1, 'followed from the archive');
  assert.ok(Math.abs(h12.ret - (129 / 100 - 1)) < 1e-9 && h12.st === 1, `to its last close (129), then cash: ${JSON.stringify(h12)}`);
  assert.equal(R.standing.buy.gone, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('permanent record: the save script adds files and refuses to change an old one', async () => {
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rec-'));
  const run = (args, opts = {}) => execFileSync(args[0], args.slice(1), { cwd: dir, encoding: 'utf8', ...opts });
  run(['git', 'init', '-q', '-b', 'records']);
  const script = path.resolve('tools/save-record.sh');
  fs.mkdirSync(path.join(dir, 'days', '2026'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'days', '2026', '2026-11-03.ndjson'), 'a\n');
  run(['bash', script, dir]);
  assert.equal(run(['git', 'log', '--oneline']).trim().split('\n').length, 1, 'the first day is saved');
  fs.writeFileSync(path.join(dir, 'days', '2026', '2026-11-04.ndjson'), 'b\n');
  run(['bash', script, dir]);
  assert.equal(run(['git', 'log', '--oneline']).trim().split('\n').length, 2, 'a new day is added');
  fs.writeFileSync(path.join(dir, 'days', '2026', '2026-11-03.ndjson'), 'changed\n');
  fs.writeFileSync(path.join(dir, 'days', '2026', '2026-11-05.ndjson'), 'c\n');
  assert.throws(() => run(['bash', script, dir], { stdio: 'pipe' }), 'changing an old day is refused');
  assert.equal(run(['git', 'log', '--oneline']).trim().split('\n').length, 2, 'and nothing is saved');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('permanent record: the nightly step adds a file only when something changed, and keeps the chain', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recday-'));
  const fields = ['ticker', 'sector', 'price', 'verdict', 'shariah', 'quality', 'health', 'growth', 'fair', 'upside', 'buyBelow', 'trimAbove', 'trend', 'dq'];
  const row = (o) => fields.map((k) => ({ sector: 'Tech', price: 100, verdict: 'BUY', shariah: 'pass', quality: 80, health: 70, growth: 60, fair: 140, upside: 0.4, buyBelow: 120, trimAbove: 200, trend: 'up', dq: 'high', ...o })[k]);
  const rows = (o2) => rowsOf({ fields, rows: [row({ ticker: 'AAA' }), row({ ticker: 'BBB', ...o2 })] });
  const r1 = updateRecord({ dir, date: '2026-11-03', built: 't1', rows: rows({}) });
  assert.deepEqual([r1.days, r1.today.baseline, r1.chain.ok], [1, true, true], 'the empty record gets its starting point');
  const r2 = updateRecord({ dir, date: '2026-11-04', built: 't2', rows: rows({}) });
  assert.deepEqual([r2.days, r2.today], [1, null], 'no change, no file');
  const r3 = updateRecord({ dir, date: '2026-11-04', built: 't3', rows: rows({ verdict: 'AVOID_WEAK' }) });
  assert.deepEqual([r3.days, r3.today.file, r3.chain.ok, r3.kinds.verdict], [2, '2026-11-04.ndjson', true, 3]);
  const r4 = updateRecord({ dir, date: '2026-11-04', built: 't4', rows: rows({ verdict: 'AVOID_WEAK', shariah: 'fail' }) });
  assert.deepEqual([r4.days, r4.today.file, r4.chain.ok], [3, '2026-11-04_2.ndjson', true], 'a second change on the same day gets its own file');
  assert.equal(r4.kinds.halal, 1, 'the halal fail is in the record');
  assert.equal(r4.recent[0].g, 'sell_weak', 'but it is not judged by later prices (the screen is a rule, not a forecast)');
  assert.equal(r4.groups.sell_weak.n, 1, 'the weakened business counts as a sell call');
  assert.ok(fs.existsSync(path.join(dir, 'state', '2026-11-04_2.json')));
  // editing an old file is caught on the next run
  const f = path.join(dir, 'days', '2026', '2026-11-04.ndjson');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('AVOID_WEAK', 'BUY'));
  const r5 = updateRecord({ dir, date: '2026-11-05', built: 't5', rows: rows({ verdict: 'AVOID_WEAK', shariah: 'fail' }) });
  assert.deepEqual([r5.chain.ok, r5.chain.okBefore, r5.chain.at], [false, false, '2026-11-04_2.ndjson']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('permanent record: a stock 20% below its buy call with the business still sound gets a hold call (section 7, measure 4)', async () => {
  const fields = ['ticker', 'sector', 'price', 'verdict', 'shariah', 'quality', 'health', 'growth', 'fair', 'upside', 'buyBelow', 'trimAbove', 'trend', 'dq'];
  const row = (o) => fields.map((k) => ({ sector: 'Tech', price: 100, verdict: 'BUY', shariah: 'pass', quality: 80, health: 70, growth: 60, fair: 140, upside: 0.4, buyBelow: 120, trimAbove: 200, trend: 'up', dq: 'high', ...o })[k]);
  const day = (o, only = ['AAA', 'BBB', 'CCC']) => rowsOf({ fields, rows: only.map((t) => row({ ticker: t, ...(o[t] || {}) })) });
  assert.equal(HOLD_FALL, 0.2);
  // AAA: bought at 100, 80.01 is not yet 20% down, 80 is; one hold call per buy call. BBB: the business weakens (a sell
  // call ends the wait), then a new buy call at 70 starts a new one, and 56 is 20% below it. CCC: a halal fail ends the
  // wait; passing again at 60 is a new buy call
  const steps = [
    ['2026-11-04', {}],
    ['2026-11-05', { AAA: { price: 80.01 }, BBB: { price: 90, verdict: 'AVOID_WEAK' }, CCC: { price: 75, shariah: 'fail' } }],
    ['2026-11-06', { AAA: { price: 80 }, BBB: { price: 70 }, CCC: { price: 70, shariah: 'fail' } }],
    ['2026-11-09', { AAA: { price: 60 }, BBB: { price: 56 }, CCC: { price: 60 } }],
  ];
  let prev = null;
  const days = [];
  const out = [];
  for (const [d, o] of steps) {
    const { events, next } = dayChange(prev, day(o), null, d);
    days.push({ head: { date: d }, events });
    out.push({ holds: events.filter((e) => e.k === 'hold_fall'), fall: next.fall });
    prev = next;
  }
  assert.deepEqual(out[0].fall, { AAA: [100, '2026-11-04'], BBB: [100, '2026-11-04'], CCC: [100, '2026-11-04'] }, 'every buy call waits for a fall');
  assert.deepEqual([out[1].holds.length, Object.keys(out[1].fall)], [0, ['AAA']], '19.99% down is not yet a hold call; a weak verdict or a halal fail ends the wait');
  assert.equal(out[2].holds.length, 1);
  assert.deepEqual([out[2].holds[0].t, out[2].holds[0].px, out[2].holds[0].from, out[2].holds[0].since, out[2].holds[0].v], ['AAA', 80, 100, '2026-11-04', 'BUY'], 'exactly 20% down');
  assert.deepEqual(out[2].fall, { BBB: [70, '2026-11-06'] }, 'the hold call ends the wait; a new buy call starts one');
  assert.deepEqual(out[3].holds.map((e) => [e.t, e.from]), [['BBB', 70]], 'AAA at 60 gets no second hold call from the same buy call');
  assert.deepEqual(out[3].fall, { CCC: [60, '2026-11-09'] });
  assert.equal(groupOf(out[2].holds[0]), 'hold_fall');
  // judged like a buy: a rise afterwards is good
  const fu = followUp([{ date: '2026-11-06', e: out[2].holds[0] }], () => null, null);
  assert.deepEqual([fu.hold_fall.n, fu.hold_fall.up], [1, true]);
  // a company missing from tonight's analysis keeps its wait for MISSING_DAYS, like the rest of its state
  const miss = dayChange(prev, day({}, ['AAA', 'BBB']), null, '2026-11-10').next;
  assert.deepEqual(miss.fall, { CCC: [60, '2026-11-09'] });
  assert.deepEqual(dayChange(miss, day({}, ['AAA', 'BBB']), null, '2026-12-15').next.fall, {}, `dropped after ${MISSING_DAYS} days`);
  // a record made before the list existed: the list is worked out from the day files, with the same result
  assert.deepEqual(fallFrom(days), out[3].fall);
  assert.deepEqual(fallFrom(days.slice(0, 2)), out[1].fall);
  const { fall: _, ...oldState } = dayChange(dayChange(null, day(steps[0][1]), null, '2026-11-04').next, day(steps[1][1]), null, '2026-11-05').next;
  assert.equal(dayChange(oldState, day(steps[2][1]), null, '2026-11-06').events.filter((e) => e.k === 'hold_fall').length, 0, 'without the list nothing waits');
  assert.equal(dayChange(oldState, day(steps[2][1]), null, '2026-11-06', fallFrom(days.slice(0, 2))).events.filter((e) => e.k === 'hold_fall').length, 1, 'with it, the same hold call');
  // and the nightly step does that by itself, for a record whose last state has no list
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rechold-'));
  updateRecord({ dir, date: '2026-11-04', built: '2026-11-05T03:30:00Z', rows: day({}) });
  const sf = path.join(dir, 'state', '2026-11-04.json');
  const st = JSON.parse(fs.readFileSync(sf, 'utf8'));
  assert.ok(st.fall && st.fall.AAA, 'the state keeps the list');
  delete st.fall;
  fs.writeFileSync(sf, JSON.stringify(st)); // as a version 1 state was written
  // the fall is measured on split-adjusted closes: AAA fell 21%; BBB's price halved in a 2-for-1 split (its adjusted
  // closes did not move), and CCC has no closes tonight, so it keeps waiting
  const closes = { AAA: [100, 79], BBB: [50, 50] };
  const closesOf = (t) => (closes[t] ? { d: Int32Array.from([20261104, 20261105]), c: Float64Array.from(closes[t]) } : null);
  const r2 = updateRecord({ dir, date: '2026-11-05', built: '2026-11-06T03:30:00Z', rows: day({ AAA: { price: 79 }, BBB: { price: 50 }, CCC: { price: 70 } }), closesOf });
  assert.deepEqual([r2.kinds.hold_fall, r2.groups.hold_fall.n, r2.recent[0].g, r2.chain.ok], [1, 1, 'hold_fall', true]);
  const ev2 = parseDay(fs.readFileSync(path.join(dir, 'days', '2026', '2026-11-05.ndjson'), 'utf8')).events.filter((e) => e.k === 'hold_fall');
  assert.deepEqual(ev2.map((e) => [e.t, e.move]), [['AAA', -0.21]], 'a split is not a fall, and no closes means no call tonight');
  const st2 = JSON.parse(fs.readFileSync(path.join(dir, 'state', '2026-11-05.json'), 'utf8'));
  assert.deepEqual([st2.fall.AAA, st2.fall.BBB, st2.fall.CCC, st2.v], [undefined, [100, '2026-11-04'], [100, '2026-11-04'], 2]);
  assert.ok(followedTickers(dir).includes('AAA'), 'its prices are kept even if the company leaves the companies analysed');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('permanent record: a night without data is not a new call, and lapsed swing signals are recorded', () => {
  const fields = ['ticker', 'sector', 'price', 'verdict', 'shariah', 'quality', 'health', 'growth', 'fair', 'upside', 'buyBelow', 'trimAbove', 'trend', 'dq'];
  const row = (o) => fields.map((k) => ({ sector: 'Tech', price: 100, verdict: 'BUY', shariah: 'pass', quality: 80, health: 70, growth: 60, fair: 140, upside: 0.4, buyBelow: 120, trimAbove: 200, trend: 'up', dq: 'high', ...o })[k]);
  const S = LOG_FIELDS.indexOf('status');
  const sr = (t, d, status, x = null) => { const r = new Array(LOG_FIELDS.length).fill(null); r[0] = t; r[1] = d; r[S] = status; r[S + 1] = x; return r; };
  const both = rowsOf({ fields, rows: [row({ ticker: 'AAA' }), row({ ticker: 'BBB', sector: 'Health' })] });
  const onlyB = rowsOf({ fields, rows: [row({ ticker: 'BBB', sector: 'Health' })] });
  const sig1 = [sr('AAA', '2026-11-03', 'pending'), sr('OLD', '2026-08-01', 'closed')];
  const d1 = dayChange(null, both, { after: sig1 }, '2026-11-03');
  assert.ok(d1.next.picks.long.includes('AAA') && d1.next.co.AAA[2] === 1, 'AAA is a pick in its buy zone');
  assert.deepEqual(d1.events.filter((e) => e.k === 'signal').map((e) => e.t), ['AAA'], 'the first day: the signals still standing');
  // AAA has no data tonight: nothing about it is recorded, and its state and pick are kept; its signal order lapsed
  const sig2 = [sr('CCC', '2026-11-04', 'pending'), sr('OLD', '2026-08-01', 'closed'), sr('DDD', '2026-11-04', 'closed')];
  const d2 = dayChange(d1.next, onlyB, { after: sig2 }, '2026-11-04');
  assert.equal(d2.events.filter((e) => e.t === 'AAA' && e.k !== 'signal_lapsed').length, 0, d2.events.map((e) => `${e.k}:${e.t}`).join(' '));
  assert.deepEqual(d2.next.co.AAA, ['BUY', 'pass', 1, 0, '2026-11-04'], 'kept, with the date it went missing');
  assert.ok(d2.next.picks.long.includes('AAA'), 'still a pick until it is analysed again');
  const sk = d2.events.filter((e) => e.k.startsWith('signal')).map((e) => `${e.k}:${e.t}`).sort();
  assert.deepEqual(sk, ['signal:CCC', 'signal:DDD', 'signal_lapsed:AAA'], 'a new signal, one opened and closed between two nights, a lapsed one; an old closed one is not new');
  // AAA is back, unchanged: no new call. CCC fills
  const sig3 = [sr('CCC', '2026-11-04', 'open', '2026-11-05'), sr('OLD', '2026-08-01', 'closed'), sr('DDD', '2026-11-04', 'closed')];
  const d3 = dayChange(d2.next, both, { after: sig3 }, '2026-11-05');
  assert.deepEqual(d3.events.map((e) => `${e.k}:${e.t}`), ['signal:CCC'], 'only the fill');
  assert.deepEqual(d3.next.co.AAA, ['BUY', 'pass', 1, 0]);
  // missing for longer than MISSING_DAYS: dropped, and a return later is a new company
  const late = new Date(Date.parse('2026-11-04T00:00:00Z') + (MISSING_DAYS + 1) * 86400000).toISOString().slice(0, 10);
  const d4 = dayChange(d2.next, onlyB, { after: sig2 }, late);
  assert.equal(d4.next.co.AAA, undefined);
  assert.ok(d4.events.some((e) => e.k === 'pick_out' && e.t === 'AAA' && e.gone), 'the pick is dropped, marked gone');
  const d5 = dayChange(d4.next, both, { after: sig2 }, late);
  assert.ok(d5.events.some((e) => e.k === 'verdict' && e.t === 'AAA' && e.from === null) && d5.events.some((e) => e.k === 'buy_in' && e.t === 'AAA'));
});

test('permanent record: a repeat within a month counts once, the S&P 500 is taken on the same days, and missing prices are counted', () => {
  const dates = [];
  for (let t = Date.parse('2026-01-02T00:00:00Z'); dates.length < 320; t += 86400000) {
    const w = new Date(t).getUTCDay();
    if (w !== 0 && w !== 6) dates.push(new Date(t).toISOString().slice(0, 10));
  }
  const num = (d) => Number(d.replace(/-/g, ''));
  const X = { d: Int32Array.from(dates, num), c: Float64Array.from(dates, () => 50) };
  // the S&P 500 misses one day (day 30), and rises 1% a trading day
  const sd = dates.filter((_, i) => i !== 30);
  const spy = { d: Int32Array.from(sd, num), c: Float64Array.from(sd, (_, i) => 100 * 1.01 ** i) };
  const calls = [
    { date: dates[5], e: { k: 'buy_in', t: 'X' } },
    { date: dates[15], e: { k: 'buy_in', t: 'X' } }, // 14 days later: a repeat
    { date: dates[40], e: { k: 'buy_in', t: 'X' } }, // more than 30 days after the first: a new call
    { date: dates[5], e: { k: 'buy_in', t: 'GONE' } }, // no prices tonight
  ];
  const r = followUp(calls, (t) => (t === 'X' ? X : null), spy);
  assert.deepEqual([r.buy.n, r.buy.rep, r.buy.gone], [3, 1, 1]);
  assert.ok(REPEAT_DAYS === 30);
  // the first call: filled at dates[6], a month later is dates[27]; both are before the missing day, so the S&P 500
  // index is the same. The second counted call: dates[41] -> dates[62], one index lower in the S&P 500's own list
  const exp = (a, b) => (100 * 1.01 ** b) / (100 * 1.01 ** a) - 1;
  const want = (exp(6, 27) + exp(40, 61)) / 2;
  assert.ok(Math.abs(r.buy.h['1m'].spy - want) < 1e-4, `${r.buy.h['1m'].spy} vs ${want}`);
  // the same company in two groups is two calls
  const r2 = followUp([{ date: dates[5], e: { k: 'buy_in', t: 'X' } }, { date: dates[6], e: { k: 'pick_in', pool: 'long', t: 'X' } }], () => X, spy);
  assert.deepEqual([r2.buy.n, r2.pick_long.n, r2.buy.rep], [1, 1, 0]);
});

test('permanent record: removing the latest day shows, and the companies with calls stay followed', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recgap-'));
  const fields = ['ticker', 'sector', 'price', 'verdict', 'shariah', 'quality', 'health', 'growth', 'fair', 'upside', 'buyBelow', 'trimAbove', 'trend', 'dq'];
  const row = (o) => fields.map((k) => ({ sector: 'Tech', price: 100, verdict: 'BUY', shariah: 'pass', quality: 80, health: 70, growth: 60, fair: 140, upside: 0.4, buyBelow: 120, trimAbove: 200, trend: 'up', dq: 'high', ...o })[k]);
  updateRecord({ dir, date: '2026-11-03', built: 't1', rows: rowsOf({ fields, rows: [row({ ticker: 'AAA' })] }) });
  const r2 = updateRecord({ dir, date: '2026-11-04', built: 't2', rows: rowsOf({ fields, rows: [row({ ticker: 'AAA', price: 210 }), row({ ticker: 'ZZZ', price: 300 })] }) });
  assert.deepEqual([r2.days, r2.chain.ok], [2, true]);
  assert.deepEqual(followedTickers(dir), ['AAA', 'ZZZ'], 'every company with a call is priced each night, even outside the companies analysed');
  fs.rmSync(path.join(dir, 'days', '2026', '2026-11-04.ndjson'));
  const r3 = updateRecord({ dir, date: '2026-11-05', built: 't3', rows: rowsOf({ fields, rows: [row({ ticker: 'AAA', price: 210 }), row({ ticker: 'ZZZ', price: 300 })] }) });
  assert.deepEqual([r3.chain.ok, r3.chain.why, r3.chain.at, r3.chain.okBefore], [false, 'missing', '2026-11-04', false]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('permanent record: a call counts from the first close after it was published', () => {
  // the nightly runs: 03:15 UTC (after the New York close) and 10:45 UTC (before the open) both act on that day's close
  assert.equal(actFrom('2026-11-03T03:15:00Z'), 20261103);
  assert.equal(actFrom('2026-11-03T10:45:00Z'), 20261103);
  // published on Monday evening in New York (00:45 UTC Tuesday): Monday's close has passed, so Tuesday's counts
  assert.equal(actFrom('2026-11-03T00:45:00Z'), 20261103);
  // published mid-afternoon in New York, too close to the close: the next day's
  assert.equal(actFrom('2026-11-03T19:00:00Z'), 20261104);
  assert.equal(actFrom(undefined), 0, 'no time known: the session after the call');
  // a call dated with Friday's closes but published on Monday evening: filled at Tuesday's close, not Monday's
  const dates = ['2026-10-29', '2026-10-30', '2026-11-02', '2026-11-03'];
  for (let t = Date.parse('2026-11-04T00:00:00Z'); dates.length < 40; t += 86400000) {
    const w = new Date(t).getUTCDay();
    if (w !== 0 && w !== 6) dates.push(new Date(t).toISOString().slice(0, 10));
  }
  const num = (d) => Number(d.replace(/-/g, ''));
  const jump = { d: Int32Array.from(dates, num), c: Float64Array.from(dates, (d) => (d >= '2026-11-03' ? 120 : 100)) };
  const flat = { d: Int32Array.from(dates, num), c: Float64Array.from(dates, () => 100) };
  const call = { date: '2026-10-30', e: { k: 'buy_in', t: 'J' } };
  const lagged = followUp([{ ...call, built: '2026-11-03T00:45:00Z' }], () => jump, flat);
  const plain = followUp([call], () => jump, flat);
  assert.ok(Math.abs(lagged.buy.h['1m'].ret) < 1e-9, 'entered at 120 on Tuesday, after the jump');
  assert.ok(Math.abs(plain.buy.h['1m'].ret - 0.2) < 1e-9, 'without a publication time it would have been credited with the jump');
});

test('estimated points: the data-quality note appears exactly when 15 or more score points are estimated, and scores are untouched', () => {
  for (const opts of [{}, { noDebtEver: true }, { noCashLatest: true }]) {
    const r = company(opts);
    const all = [...r.sections.quality, ...r.sections.health, ...r.sections.growth];
    const est = all.filter((m) => m.rating === 'na' && Number.isFinite(m.points) && m.points > 0).reduce((a, m) => a + m.points, 0);
    const noted = [...(r.dataQuality.reasons || []), ...(r.dataQuality.limits || [])].some((x) => /points in the quality, balance-sheet and growth scores are estimated/.test(x));
    assert.equal(noted, est >= 15, `note iff 15+ estimated points (estimated ${est})`);
    assert.equal(r.labels.quality.score, Math.round(r.sections.quality.reduce((a, m) => a + (m.points || 0), 0)), 'quality score is still the plain sum of points');
  }
});
