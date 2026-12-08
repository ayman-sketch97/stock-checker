// User-style dip test (PREREG-DIP-2026-12-08.md): buy quality halal-screened stocks after declines, average
// down, no stops, hold ~2 years. Self-contained: plain math on daily bars, no site rules reused or changed.
// Usage: node tools/regime-dip.mjs DATA_DIR UNIVERSE_TSV OUT_DIR [thresh holdDays]
import fs from 'node:fs';
import path from 'node:path';

const [DATA, UNIV, OUT] = process.argv.slice(2);
const THRESH = +(process.argv[5] || 0.85); // close <= THRESH * 252-day high
const HOLD = +(process.argv[6] || 500); // trading days
const COST = 0.005; // round trip per tranche
const COOLDOWN = 63;
const MINBARS = 300;
const OOS_FROM = '2019-01-01';

const mulberry32 = (a) => () => {
  a |= 0; a = (a + 0x6D2B79F5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const fnv = (str) => { let h = 0x811c9dc5; for (let k = 0; k < str.length; k++) { h ^= str.charCodeAt(k); h = Math.imul(h, 0x01000193); } return h >>> 0; };

const loadCsv = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => {
  const [date, o, h, l2, c, v] = l.split(',');
  return { date, o: +o, c: +c, v: +v };
}).filter((r) => r.date && r.c > 0);

const univ = fs.readFileSync(UNIV, 'utf8').trim().split('\n').map((l) => {
  const [t, sec, cap] = l.split('\t');
  return { t, sec: sec || null, capM: +cap || 0 };
}).filter((u) => u.capM >= 10000);
const fileOf = (t) => t.replace(/\./g, '-') + '.csv';

const stocks = new Map();
for (const u of univ) {
  const f = path.join(DATA, fileOf(u.t));
  if (!fs.existsSync(f)) continue;
  const rows = loadCsv(f);
  if (rows.length < MINBARS + 2) continue;
  stocks.set(u.t, { rows, dates: rows.map((r) => r.date), O: rows.map((r) => (r.o > 0 ? r.o : r.c)), C: rows.map((r) => r.c), V: rows.map((r) => r.v), idx: new Map(rows.map((r, j) => [r.date, j])), sec: u.sec });
}
console.error('quality universe with data:', stocks.size);

// SPY
const spyRows = loadCsv(path.join(DATA, 'SPY.csv'));
const spyD = spyRows.map((r) => r.date);
const spyC = spyRows.map((r) => r.c);
const spyIdx = new Map(spyD.map((d, j) => [d, j]));
const spyRet = (d1, d2) => {
  const a = spyIdx.get(d1); const b = spyIdx.get(d2);
  return a == null || b == null || b <= a ? null : spyC[b] / spyC[a] - 1;
};

// one position from (stock, signal index i): entry next open, averaging, exit at HOLD days or data end
function runPosition(S, i) {
  const { dates, O, C } = S;
  const f = i + 1;
  if (f >= S.n0) return null;
  const t1 = O[f];
  if (!(t1 > 0)) return null;
  const tranches = [[dates[f], t1]];
  let t2 = null; let t3 = null;
  const exitIdx = Math.min(f + HOLD, S.n0 - 1);
  for (let k = f; k < exitIdx; k++) {
    if (t2 === null && C[k] <= 0.9 * t1 && k + 1 < S.n0) t2 = [dates[k + 1], O[k + 1]];
    else if (t2 !== null && t3 === null && C[k] <= 0.8 * t1 && k + 1 < S.n0) t3 = [dates[k + 1], O[k + 1]];
  }
  if (t2) tranches.push(t2);
  if (t3) tranches.push(t3);
  const censored = f + HOLD >= S.n0;
  const exitPx = C[exitIdx];
  let shares = 0;
  for (const [, px] of tranches) shares += 1 / px; // $1 per tranche
  const ret = (exitPx * shares - tranches.length) / tranches.length - COST;
  return { fillDate: dates[f], fillPx: t1, nTr: tranches.length, exitDate: dates[exitIdx], exitPx, ret, censored };
}

// signals per stock
const positions = [];
for (const [t, S] of stocks) {
  S.n0 = S.rows.length;
  let lastCond = -COOLDOWN - 1;
  let busyUntil = -1;
  for (let i = 252; i < S.n0 - 1; i++) {
    if (i <= busyUntil) { continue; }
    let hi = 0;
    for (let j = i - 251; j <= i; j++) hi = Math.max(hi, S.C[j]);
    const cond = S.C[i] <= THRESH * hi;
    if (cond && i - lastCond > COOLDOWN) {
      const p = runPosition(S, i);
      if (p) {
        positions.push({ ticker: t, signal: S.dates[i], ...p });
        busyUntil = S.idx.get(p.exitDate);
      }
    }
    if (cond) lastCond = i;
  }
}
console.error('positions:', positions.length);

// random control: 5 draws per position
const control = [];
for (const p of positions) {
  const cands = [];
  for (const [t, S] of stocks) {
    if (t === p.ticker) continue;
    const j = S.idx.get(p.signal);
    if (j == null || j < MINBARS) continue;
    if (S.C[j] < 5) continue;
    let usd = 0; let cnt = 0;
    for (let k = Math.max(0, j - 49); k <= j; k++) if (S.V[k] > 0) { usd += S.V[k] * S.C[k]; cnt++; }
    if (cnt >= 40 && usd / cnt >= 10e6) cands.push([t, j]);
  }
  if (!cands.length) continue;
  const rnd = mulberry32((20261208 ^ fnv(p.ticker + '|' + p.signal)) >>> 0);
  for (let d = 0; d < 5; d++) {
    const [t, j] = cands[Math.floor(rnd() * cands.length)];
    const S = stocks.get(t);
    const cp = runPosition(S, j);
    if (cp) control.push({ forTicker: p.ticker, signal: p.signal, ticker: t, ...cp });
  }
}
console.error('control positions:', control.length);

// account sim: $10,000, $500 per tranche, max 20 open tranches
const events = [];
for (const p of positions) {
  events.push({ date: p.fillDate, kind: 'open', p });
  events.push({ date: p.exitDate, kind: 'close', p });
}
events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.kind === 'close' ? -1 : 1));
let cash = 10000; let openTr = 0; let skipped = 0;
const openPos = [];
let peak = 10000; let maxDD = 0;
const curve = [];
for (const e of events) {
  if (e.kind === 'open') {
    const cost = 500 * e.p.nTr;
    if (openTr + e.p.nTr > 20 || cash < cost) { skipped++; continue; }
    cash -= cost; openTr += e.p.nTr; openPos.push(e.p);
  } else {
    const k = openPos.indexOf(e.p);
    if (k < 0) continue;
    openPos.splice(k, 1);
    cash += 500 * e.p.nTr * (1 + e.p.ret); openTr -= e.p.nTr;
  }
  // mark to market
  let mtm = cash;
  for (const q of openPos) {
    const S = stocks.get(q.ticker);
    const j = S.idx.get(e.date);
    if (j != null) mtm += 500 * q.nTr * ((S.C[j] / q.fillPx + (q.nTr - 1)) / q.nTr); // rough: tranche 1 marks at price
  }
  peak = Math.max(peak, mtm); maxDD = Math.max(maxDD, (peak - mtm) / peak);
  curve.push([e.date, Math.round(mtm)]);
}
const finalVal = cash + openPos.reduce((a, q) => a + 500 * q.nTr * (1 + q.ret), 0);

fs.mkdirSync(OUT, { recursive: true });
const tag = `dip-${THRESH}-${HOLD}`;
fs.writeFileSync(path.join(OUT, `${tag}-positions.jsonl`), positions.map((p) => JSON.stringify(p)).join('\n') + '\n');
fs.writeFileSync(path.join(OUT, `${tag}-control.jsonl`), control.map((p) => JSON.stringify(p)).join('\n') + '\n');
console.log(JSON.stringify({ tag, positions: positions.length, control: control.length, account: { final: Math.round(finalVal), maxDD: +maxDD.toFixed(4), skipped, openAtEnd: openPos.length } }));
