// Analysis for the dip test (PREREG-DIP-2026-12-08.md). Usage: node tools/regime-dip-analyze.mjs OUT_DIR DATA_DIR [thresh hold]
import fs from 'node:fs';
import path from 'node:path';
const [OUT, DATA] = process.argv.slice(2);
const THRESH = process.argv[4] || '0.85'; const HOLD = process.argv[5] || '500';
const tag = `dip-${THRESH}-${HOLD}`;
const OOS_FROM = '2019-01-01';
const W = { GFC2008: ['2008-01-01', '2009-06-30'], COVID2020: ['2020-02-01', '2020-04-30'], BEAR2022: ['2022-01-01', '2022-10-31'] };
const load = (f) => fs.readFileSync(path.join(OUT, f), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const all = load(`${tag}-positions.jsonl`);
const pos = all.filter((p) => !p.censored);
const cens = all.length - pos.length;
const ctrlAll = load(`${tag}-control.jsonl`);
const ctrl = ctrlAll.filter((p) => !p.censored);
const spyRows = fs.readFileSync(path.join(DATA, 'SPY.csv'), 'utf8').trim().split('\n').map((l) => l.split(','));
const spyD = spyRows.map((r) => r[0]); const spyC = spyRows.map((r) => +r[4]);
const spyIdx = new Map(spyD.map((d, j) => [d, j]));
const spyRet = (d1, d2) => { const a = spyIdx.get(d1); const b = spyIdx.get(d2); return a == null || b == null || b <= a ? null : spyC[b] / spyC[a] - 1; };
const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length;
function nwT(x, lag = 20) { const n = x.length; if (n < 30) return { n, mean: n ? mean(x) : null, t: null };
  const m = mean(x); let v = 0;
  for (let l = 0; l <= lag; l++) { let g = 0; for (let k = l; k < n; k++) g += (x[k] - m) * (x[k - l] - m); g /= n; v += (l === 0 ? 1 : 2 * (1 - l / (lag + 1))) * g; }
  return { n, mean: m, t: m / Math.sqrt(Math.max(v, 1e-12) / n) }; }
const byExit = (a, b) => (a.exitDate < b.exitDate ? -1 : a.exitDate > b.exitDate ? 1 : 0);
pos.sort(byExit);
// D1
const D1 = nwT(pos.map((p) => p.ret));
// D2 paired
const cm = new Map();
for (const c of ctrl) { const k = c.forTicker + '|' + c.signal; if (!cm.has(k)) cm.set(k, []); cm.get(k).push(c); }
const pairs = pos.map((p) => { const cs = cm.get(p.ticker + '|' + p.signal); if (!cs || !cs.length) return null; return { exitDate: p.exitDate, fillDate: p.fillDate, d: p.ret - mean(cs.map((c) => c.ret)), ctrlMean: mean(cs.map((c) => c.ret)) }; }).filter(Boolean).sort(byExit);
const D2 = nwT(pairs.map((p) => p.d));
// D3 vs SPY same window
const d3 = pos.map((p) => ({ p, ex: spyRet(p.fillDate, p.exitDate) })).filter((x) => x.ex != null).sort((a, b) => (a.p.exitDate < b.p.exitDate ? -1 : 1));
const D3 = nwT(d3.map((x) => x.p.ret - x.ex));
// D4 windows
const D4 = {};
for (const [w, [a, b]] of Object.entries(W)) {
  const sub = pos.filter((p) => p.fillDate >= a && p.fillDate <= b);
  const pr = pairs.filter((p) => p.fillDate >= a && p.fillDate <= b);
  D4[w] = { n: sub.length, mean: sub.length ? +mean(sub.map((p) => p.ret)).toFixed(4) : null, ctrlMean: pr.length ? +mean(pr.map((p) => p.ctrlMean)).toFixed(4) : null, diff: pr.length ? +mean(pr.map((p) => p.d)).toFixed(4) : null };
}
// extras
const avgTr = mean(pos.map((p) => p.nTr));
const winRate = pos.filter((p) => p.ret > 0).length / pos.length;
const medHold = pos.map((p) => p.exitDate).length; // days not tracked; HOLD fixed
// OOS
const oos = pos.filter((p) => p.fillDate >= OOS_FROM);
const oosPairs = pairs.filter((p) => p.fillDate >= OOS_FROM);
const OOS = { D1: nwT(oos.map((p) => p.ret)), D2: nwT(oosPairs.map((p) => p.d)) };
console.log(JSON.stringify({
  tag, nPositions: pos.length, censored: cens, avgTranches: +avgTr.toFixed(2), winRate: +winRate.toFixed(3),
  D1: { n: D1.n, meanRet: +D1.mean?.toFixed(4), t: +D1.t?.toFixed(2) },
  D2: { n: D2.n, meanDiff: +D2.mean?.toFixed(4), t: +D2.t?.toFixed(2) },
  D3: { n: D3.n, meanExcessVsSpy: +D3.mean?.toFixed(4), t: +D3.t?.toFixed(2) },
  D4,
  OOS: { D1: { n: OOS.D1.n, meanRet: +OOS.D1.mean?.toFixed(4), t: +OOS.D1.t?.toFixed(2) }, D2: { n: OOS.D2.n, meanDiff: +OOS.D2.mean?.toFixed(4), t: +OOS.D2.t?.toFixed(2) } },
}, null, 1));
