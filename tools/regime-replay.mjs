// Regime replay (PREREG-REGIME-2026-12-08.md): run the site's exact signal rules over 20+ years of free daily
// data, plus matched random-entry controls. New file: no pinned rule, weight or threshold is touched.
// Usage: node tools/regime-replay.mjs DATA_DIR UNIVERSE_TSV OUT_DIR
// DATA_DIR: SYM.csv files (date,o,h,l,c,v). UNIVERSE_TSV: ticker<TAB>sector<TAB>capM (Shariah-pass list).
import fs from 'node:fs';
import path from 'node:path';
import { prepare, evaluate, simulateTrade } from '../lib/technical.js';
import { regimeFinder, TRADED } from '../lib/backtest.js';

const [DATA, UNIV, OUT] = process.argv.slice(2);
const COST = 0.005; // round trip, paper-bot "realistic cost"
const FILL_FROM = '2007-01-01';
const OOS_FROM = '2019-01-01';

// --- seeded PRNG (mulberry32), seed fixed by the prereg
const mulberry32 = (a) => () => {
  a |= 0; a = (a + 0x6D2B79F5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const rand = mulberry32(20261208);

const loadCsv = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => {
  const [date, o, h, l2, c, v] = l.split(',');
  return { date, o: +o, h: +h, l: +l2, c: +c, v: +v };
}).filter((r) => r.date && r.c > 0);

const univ = new Map(fs.readFileSync(UNIV, 'utf8').trim().split('\n').map((l) => {
  const [t, sec, cap] = l.split('\t');
  return [t, { sector: sec || null, capM: +cap || null }];
}));

// --- SPY regime + benchmark
const spyP = prepare(loadCsv(path.join(DATA, 'SPY.csv')));
const regimeAt = regimeFinder(spyP);
const spyIdx = new Map(spyP.dates.map((d, j) => [d, j]));
const spyRet = (d1, d2) => {
  let a = spyIdx.get(d1); let b = spyIdx.get(d2);
  if (a == null || b == null || b <= a) return null;
  return spyP.C[b] / spyP.C[a] - 1;
};

// --- tradability gates for the secondary arm and the control (computed at day i, data <= i only)
const advAt = (P, i, n = 50) => {
  let usd = 0; let cnt = 0;
  for (let j = Math.max(0, i - n + 1); j <= i; j++) { if (P.V[j] > 0) { usd += P.V[j] * P.C[j]; cnt++; } }
  return cnt >= 40 ? usd / cnt : null;
};
const gatesAt = (P, i) => {
  const adv = advAt(P, i);
  const atrPct = P.a[i] != null && P.C[i] > 0 ? P.a[i] / P.C[i] : null;
  return { ok: P.C[i] >= 5 && adv != null && adv >= 10e6 && atrPct != null && atrPct <= 0.08, adv, atrPct };
};

// --- replay one stock; returns { trades: [...], prepared: P }
function replayStock(ticker, P) {
  const trades = [];
  if (!P || P.n < 300) return trades;
  let i = 300;
  while (i < P.n - 1) {
    const ev = evaluate(P, i);
    const p = ev.setup;
    if (p.status === 'active' && TRADED.includes(p.setup)) {
      const t = simulateTrade(P, i, p);
      if (t.status === 'closed' || t.status === 'open') {
        const fillDate = P.dates[t.fillIdx];
        if (fillDate >= FILL_FROM) {
          const g = gatesAt(P, i);
          const risk = t.entry - (t.entry - t.risk);
          trades.push({
            ticker, setup: p.setup, signal: P.dates[i], fillDate,
            fillIdx: t.fillIdx, entry: t.entry, stop: t.entry - t.risk, riskPct: t.riskPct,
            rr1: (p.target1 - p.entry) / (p.entry - p.stop),
            rr2: p.target2 ? (p.target2 - p.entry) / (p.entry - p.stop) : null,
            exitDate: t.exitIdx == null ? null : P.dates[t.exitIdx], exitIdx: t.exitIdx,
            exitPx: t.exitPx, R: t.R, hitT1: t.hitT1, days: t.days, score: ev.score,
            regime: regimeAt(P.dates[i]), open: t.status === 'open',
            scanGate: g.ok,
          });
        }
        if (t.status === 'open') break;
        i = t.exitIdx;
        continue;
      }
    }
    i++;
  }
  return trades;
}

// --- main (chunked: MODE=part START END writes trades-START.jsonl; MODE=control builds control + meta)
const T0 = Date.now();
const MODE = process.argv[5] || 'part';
const fileOf = (t) => t.replace(/\./g, '-') + '.csv';
const tickers = [...univ.keys()].filter((t) => fs.existsSync(path.join(DATA, fileOf(t))));
const prepared = new Map();
if (MODE === 'part') {
  const a = +process.argv[6]; const b = +process.argv[7];
  const allTrades = [];
  for (const t of tickers.slice(a, b)) {
    const P = prepare(loadCsv(path.join(DATA, fileOf(t))));
    if (!P) continue;
    allTrades.push(...replayStock(t, P));
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `trades-${a}.jsonl`), allTrades.map((t) => JSON.stringify(t)).join('\n') + '\n');
  console.log(JSON.stringify({ part: a, trades: allTrades.length }));
  process.exit(0);
}
const allTrades = fs.readdirSync(OUT).filter((f) => /^trades-\d+\.jsonl$/.test(f))
  .flatMap((f) => fs.readFileSync(path.join(OUT, f), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse));
console.error('tickers:', tickers.length, 'trades:', allTrades.length, 't=', Date.now() - T0);
for (const t of tickers) {
  const P = prepare(loadCsv(path.join(DATA, fileOf(t))));
  if (!P) continue;
  prepared.set(t, { C: P.C, H: P.H, L: P.L, O: P.O, V: P.V, e21: P.e21, n: P.n, dates: P.dates });
}
console.error('prepared all, t=', Date.now() - T0);

// per-stock date->index map and tradable flags, built once (O(n) per stock)
const meta = new Map();
for (const [t, P] of prepared) {
  const idx = new Map(P.dates.map((d, j) => [d, j]));
  const ok = new Uint8Array(P.n);
  const usd = new Float64Array(P.n + 1);
  const cnt = new Int32Array(P.n + 1);
  for (let j = 0; j < P.n; j++) {
    const has = P.V[j] > 0 && Number.isFinite(P.C[j]);
    usd[j + 1] = usd[j] + (has ? P.V[j] * P.C[j] : 0);
    cnt[j + 1] = cnt[j] + (has ? 1 : 0);
  }
  for (let j = 300; j < P.n; j++) {
    if (P.C[j] < 5) continue;
    const lo = Math.max(0, j - 49);
    const c = cnt[j + 1] - cnt[lo];
    if (c >= 40 && (usd[j + 1] - usd[lo]) / c >= 10e6) ok[j] = 1;
  }
  meta.set(t, { idx, ok });
}
console.error('meta built, t=', Date.now() - T0);
const tradableCache = new Map();
const tradableOn = (date) => {
  if (tradableCache.has(date)) return tradableCache.get(date);
  const list = [];
  for (const [t, m] of meta) {
    const j = m.idx.get(date);
    if (j != null && m.ok[j]) list.push([t, j]);
  }
  tradableCache.set(date, list);
  return list;
};

// --- random-entry control: 5 draws per signal trade (chunked; per-trade derived seed keeps draws
// identical however the work is split: base seed 20261208 from the prereg XOR a hash of the trade key)
const fnv = (str) => { let h = 0x811c9dc5; for (let k = 0; k < str.length; k++) { h ^= str.charCodeAt(k); h = Math.imul(h, 0x01000193); } return h >>> 0; };
const CS = +process.argv[6] || 0; const CE = +process.argv[7] || allTrades.length;
const control = [];
let ci = 0;
for (const tr of allTrades.slice(CS, CE)) {
  if (++ci % 5000 === 0) console.error('control at', ci, 't=', Date.now() - T0);
  if (tr.open) continue;
  const cands = tradableOn(tr.signal).filter(([t]) => t !== tr.ticker);
  if (!cands.length) continue;
  const trand = mulberry32((20261208 ^ fnv(tr.ticker + '|' + tr.signal)) >>> 0);
  for (let d = 0; d < 5; d++) {
    const [t, j] = cands[Math.floor(trand() * cands.length)];
    const P = prepared.get(t);
    const c0 = P.C[j];
    const plan = {
      setup: tr.setup, fill: 'open', entry: c0,
      stop: c0 * (1 - tr.riskPct),
      target1: c0 * (1 + tr.riskPct * tr.rr1),
      target2: tr.rr2 != null ? c0 * (1 + tr.riskPct * tr.rr2) : null,
    };
    const ct = simulateTrade(P, j, plan);
    if (ct.status !== 'closed' && ct.status !== 'open') continue;
    control.push({
      forTicker: tr.ticker, signal: tr.signal, ticker: t,
      fillDate: P.dates[ct.fillIdx], exitDate: ct.exitIdx == null ? null : P.dates[ct.exitIdx],
      R: ct.R, riskPct: ct.riskPct, days: ct.days, open: ct.status === 'open',
      regime: regimeAt(tr.signal),
    });
  }
}
console.error('control trades:', control.length);
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, `control-${CS}.jsonl`), control.map((t) => JSON.stringify(t)).join('\n') + '\n');
console.log(JSON.stringify({ chunk: CS, control: control.length }));
