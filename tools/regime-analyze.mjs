// Analysis for the regime replay (PREREG-REGIME-2026-12-08.md). Reads OUT_DIR from regime-replay.mjs plus
// DATA_DIR/SPY.csv. Prints the verdict and every criterion. New file; changes no rules.
// Usage: node tools/regime-analyze.mjs OUT_DIR DATA_DIR
import fs from 'node:fs';
import path from 'node:path';
import { pbRun } from '../lib/paperbot.js';

const [OUT, DATA, UNIV] = process.argv.slice(2);
const COST = 0.005;
const OOS_FROM = '2019-01-01';
const WINDOWS = {
  GFC2008: ['2008-01-01', '2009-06-30'],
  COVID2020: ['2020-02-01', '2020-04-30'],
  BEAR2022: ['2022-01-01', '2022-10-31'],
};

const load = (f) => fs.readFileSync(path.join(OUT, f), 'utf8').trim().split('\n').map(JSON.parse);
const trades = load('trades.jsonl').filter((t) => !t.open);
const control = load('control.jsonl').filter((t) => !t.open);

const netR = (t) => t.R - COST / Math.max(t.riskPct, 0.005);
const netPct = (t) => t.R * t.riskPct - COST;

// SPY same-window returns
const spyRows = fs.readFileSync(path.join(DATA, 'SPY.csv'), 'utf8').trim().split('\n').map((l) => l.split(','));
const spyD = spyRows.map((r) => r[0]);
const spyC = spyRows.map((r) => +r[4]);
const spyIdx = new Map(spyD.map((d, j) => [d, j]));
const spyRet = (d1, d2) => {
  const a = spyIdx.get(d1); const b = spyIdx.get(d2);
  return a == null || b == null || b <= a ? null : spyC[b] / spyC[a] - 1;
};

const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length;
function nwT(x, lag = 20) {
  const n = x.length;
  if (n < 30) return { n, mean: n ? mean(x) : null, t: null };
  const m = mean(x);
  let v = 0;
  for (let l = 0; l <= lag; l++) {
    let g = 0;
    for (let k = l; k < n; k++) g += (x[k] - m) * (x[k - l] - m);
    g /= n;
    v += (l === 0 ? 1 : 2 * (1 - l / (lag + 1))) * g;
  }
  return { n, mean: m, t: m / Math.sqrt(Math.max(v, 1e-12) / n) };
}
const byExit = (a, b) => (a.exitDate < b.exitDate ? -1 : a.exitDate > b.exitDate ? 1 : a.ticker < b.ticker ? -1 : 1);

// matched control mean per signal
const ctrlBySignal = new Map();
for (const c of control) {
  const k = c.forTicker + '|' + c.signal;
  if (!ctrlBySignal.has(k)) ctrlBySignal.set(k, []);
  ctrlBySignal.get(k).push(c);
}
const pairs = trades
  .map((t) => {
    const cs = ctrlBySignal.get(t.ticker + '|' + t.signal);
    if (!cs || !cs.length) return null;
    return { t, d: netR(t) - mean(cs.map(netR)), exitDate: t.exitDate, ticker: t.ticker, fillDate: t.fillDate };
  })
  .filter(Boolean)
  .sort(byExit);

function block(name, list) {
  const ts = [...list].sort(byExit);
  const r = nwT(ts.map(netR));
  const p = nwT(ts.map(netPct));
  return { name, n: r.n, meanNetR: +r.mean?.toFixed(4), t: r.t == null ? null : +r.t.toFixed(2), winRate: +(ts.filter((x) => netR(x) > 0).length / Math.max(ts.length, 1)).toFixed(3), meanNetPct: +p.mean?.toFixed(5) };
}

// C1
const C1 = block('overall', trades);
// C2
const c2 = nwT(pairs.map((p) => p.d));
// C3
const c3pairs = trades.map((t) => ({ ...t, ex: spyRet(t.fillDate, t.exitDate) })).filter((t) => t.ex != null).sort(byExit);
const C3 = nwT(c3pairs.map((t) => netPct(t) - t.ex));
// C4
const C4 = {};
for (const [w, [a, b]] of Object.entries(WINDOWS)) {
  const sig = trades.filter((t) => t.fillDate >= a && t.fillDate <= b);
  const pr = pairs.filter((p) => p.fillDate >= a && p.fillDate <= b);
  C4[w] = {
    nSignals: sig.length,
    sigMeanNetR: sig.length ? +mean(sig.map(netR)).toFixed(4) : null,
    ctrlMeanNetR: pr.length ? +mean(pr.map((p) => netR(p.t) - p.d)).toFixed(4) : null,
    sigMinusCtrl: pr.length ? +mean(pr.map((p) => p.d)).toFixed(4) : null,
  };
}
// C5: paper-bot account sim
const recs = trades.map((t) => ({
  ticker: t.ticker, setup: t.setup, shariah: 'pass', score: t.score ?? 0,
  fillDate: t.fillDate, fillPx: t.entry, stop: t.stop,
  status: 'closed', exitDate: t.exitDate, exitPx: t.exitPx,
}));
const sectorOf = (tk) => (trades.find((t) => t.ticker === tk) || {}).sector || null;
const univSec = new Map();
if (UNIV) for (const l of fs.readFileSync(UNIV, 'utf8').trim().split('\n')) { const [tk, sec] = l.split('\t'); univSec.set(tk, sec || null); }
const R5 = pbRun(recs, { sectorOf: (tk) => univSec.get(tk) || null, lastPx: () => null, start: '2007-01-01', today: '2026-12-08' });
const C5 = { value: R5.value, maxDrawdown: R5.maxDrawdown, nClosed: R5.nClosed, skipped: R5.skipped, winRate: R5.winRate, avgR: R5.avgR };
// OOS
const oosTrades = trades.filter((t) => t.fillDate >= OOS_FROM);
const oosPairs = pairs.filter((p) => p.fillDate >= OOS_FROM);
const OOS = { C1: block('oos', oosTrades), C2: (() => { const r = nwT(oosPairs.map((p) => p.d)); return { n: r.n, meanDiff: +r.mean?.toFixed(4), t: r.t == null ? null : +r.t.toFixed(2) }; })() };
// secondary arm (scanner gates)
const scanArm = block('scanner-gated', trades.filter((t) => t.scanGate));
// regimes
const byRegime = {};
for (const rg of ['up', 'mixed', 'down', null]) byRegime[rg] = block('regime ' + rg, trades.filter((t) => t.regime === rg));

const pass = {
  C1: C1.n >= 1000 && C1.meanNetR > 0 && C1.t >= 2,
  C2: c2.n >= 1000 && c2.mean >= 0.10 && c2.t >= 2,
  C3: C3.n >= 1000 && C3.mean > 0 && C3.t >= 2,
  C4: Object.values(C4).every((w) => w.nSignals > 0 && w.sigMeanNetR >= w.ctrlMeanNetR),
  C5: C5.value > 10000 && C5.maxDrawdown <= 0.25,
  OOS: OOS.C1.n >= 300 && OOS.C1.meanNetR > 0 && OOS.C1.t >= 2 && OOS.C2.n >= 300 && OOS.C2.meanDiff >= 0.10 && OOS.C2.t >= 2,
};
const verdict = !pass.C1 || !pass.C2 ? 'FAIL' : Object.values(pass).every(Boolean) ? 'PASS' : 'PARTIAL';
console.log(JSON.stringify({ verdict, pass, C1, C2: { n: c2.n, meanDiff: +c2.mean?.toFixed(4), t: +c2.t?.toFixed(2) }, C3: { n: C3.n, meanExcess: +C3.mean?.toFixed(5), t: +C3.t?.toFixed(2) }, C4, C5, OOS, scanArm, byRegime }, null, 1));
