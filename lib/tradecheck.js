// Trade check: suggest an entry, a reference stop and a target from a stock's own daily price history, then count how often
// its own past price paths reached the target before the stop. A starting point built from past price action, not a forecast:
// the site's own testing found no proven edge. Real candles only: with too little history it says so and suggests nothing.
// candles are [date, open, high, low, close, volume], oldest first (data/tech/<ticker>.json, chart.candles).
// index.html carries the same text between the tradecheck.js markers (without the export keywords), and
// test/tradecheck.test.mjs fails if the two copies differ in any way. This file imports nothing.
const TC_VERSION = 1;
const TC_RULES = Object.freeze({ minCandles: 120, window: 40, pivot: 5, swingLookback: 60, resistLookback: 250, atrN: 14, minStopAtr: 1, maxStopAtr: 3.5, minReward: 1.5, minStarts: 60 });
const tcNum = (x) => typeof x === 'number' && Number.isFinite(x);
const tcMoney = (x) => (x >= 100 ? x.toFixed(2) : x >= 1 ? x.toFixed(2) : x.toFixed(4));
const tcOk = (c) => Array.isArray(c) && c.length >= 6 && [1, 2, 3, 4].every((i) => tcNum(c[i]) && c[i] > 0) && c[2] >= c[3];

function tcClean(candles) {
  return Array.isArray(candles) ? candles.filter(tcOk) : [];
}

// Wilder's ATR over the last n sessions (the same smoothing as the chart analysis)
function tcAtr(cs, n = 14) {
  if (cs.length <= n) return null;
  const tr = cs.map((c, i) => (i === 0 ? c[2] - c[3] : Math.max(c[2] - c[3], Math.abs(c[2] - cs[i - 1][4]), Math.abs(c[3] - cs[i - 1][4]))));
  let a = tr.slice(0, n).reduce((s, v) => s + v, 0) / n;
  for (let i = n; i < cs.length; i++) a = (a * (n - 1) + tr[i]) / n;
  return a;
}

function tcSma(cs, n) {
  if (cs.length < n) return null;
  return cs.slice(-n).reduce((s, c) => s + c[4], 0) / n;
}

// pivot lows and highs: the lowest low (highest high) of the 2k+1 sessions around it
function tcPivots(cs, k, kind) {
  const out = [];
  for (let i = k; i < cs.length - k; i++) {
    let ok = true;
    for (let j = i - k; j <= i + k && ok; j++) {
      if (j === i) continue;
      if (kind === 'low' ? cs[j][3] < cs[i][3] : cs[j][2] > cs[i][2]) ok = false;
    }
    if (ok) out.push({ i, price: kind === 'low' ? cs[i][3] : cs[i][2], date: cs[i][0] });
  }
  return out;
}

// Suggested levels. Entry is the latest close (a starting point you can change). Returns { ok:false, why } when the history is too short.
function tcSuggest(candles) {
  const cs = tcClean(candles);
  if (cs.length < TC_RULES.minCandles) return { ok: false, why: `Only ${cs.length} days of price history are on file (at least ${TC_RULES.minCandles} are needed), so no levels are suggested.` };
  const last = cs[cs.length - 1];
  const entry = last[4];
  const atr = tcAtr(cs, TC_RULES.atrN);
  if (!tcNum(atr) || atr <= 0) return { ok: false, why: 'The price history could not give a usual daily range, so no levels are suggested.' };
  const lows = tcPivots(cs, TC_RULES.pivot, 'low').filter((p) => p.i >= cs.length - TC_RULES.swingLookback && p.price < entry);
  const swing = lows.length ? lows[lows.length - 1] : null;
  // stop
  let stop;
  let stopBasis;
  if (swing) {
    const raw = swing.price - 0.25 * atr;
    const d = (entry - raw) / atr;
    if (d < TC_RULES.minStopAtr) { stop = entry - TC_RULES.minStopAtr * atr; stopBasis = `The last swing low (${tcMoney(swing.price)}, ${swing.date}) is closer than 1 usual daily range, so the stop is set 1.0 ATR below the entry instead.`; }
    else if (d > TC_RULES.maxStopAtr) { stop = entry - TC_RULES.maxStopAtr * atr; stopBasis = `The last swing low (${tcMoney(swing.price)}, ${swing.date}) is far away, so the stop is capped at ${TC_RULES.maxStopAtr} ATR below the entry.`; }
    else { stop = raw; stopBasis = `Just below the last swing low (${tcMoney(swing.price)}, ${swing.date}), ${d.toFixed(1)} ATR under the entry.`; }
  } else {
    stop = entry - 2 * atr;
    stopBasis = 'No clear recent swing low under the price, so the stop is set 2.0 ATR below the entry.';
  }
  const risk = entry - stop;
  // target: the nearest earlier peak at least 1.5 times the risk above the entry, else 2 times the risk
  const highs = tcPivots(cs, TC_RULES.pivot, 'high').filter((p) => p.i >= cs.length - TC_RULES.resistLookback && p.price >= entry + TC_RULES.minReward * risk).sort((a, b) => a.price - b.price);
  let target;
  let targetBasis;
  if (highs.length) {
    target = highs[0].price;
    targetBasis = `The nearest earlier peak (${tcMoney(highs[0].price)}, ${highs[0].date}) that is at least 1.5 times the stop distance above the entry: ${((target - entry) / atr).toFixed(1)} ATR up, ${((target - entry) / risk).toFixed(1)} times the risk.`;
  } else {
    target = entry + 2 * risk;
    targetBasis = `No earlier peak sits that far above the price, so the target is 2.0 times the stop distance above the entry (${((target - entry) / atr).toFixed(1)} ATR up).`;
  }
  const s50 = tcSma(cs, 50);
  const s200 = tcSma(cs, 200);
  const trend = s50 && s200 ? (entry > s50 && s50 > s200 ? 'above both its 50-day and 200-day averages' : entry < s50 && s50 < s200 ? 'below both its 50-day and 200-day averages' : 'between its 50-day and 200-day averages') : s50 ? (entry > s50 ? 'above its 50-day average' : 'below its 50-day average') : null;
  const r2 = (x) => Math.round(x * 100) / 100;
  return {
    ok: true, version: TC_VERSION, asOf: last[0], entry: r2(entry), stop: r2(stop), target: r2(target), atr: r2(atr), atrPct: atr / entry,
    entryBasis: `The latest close (${last[0]}). Change it to the price you plan to pay.`,
    stopBasis, targetBasis, trend,
    caveat: 'These levels are a starting point from past price action, not a forecast. Our own testing found no proven edge in chart patterns. The stop is for reference only: this tool never places an order.',
  };
}

// How often the stock's own past paths reached the target before the stop. Every past start day is used; the price move
// from that day is rescaled to start at the entry, so the levels are tested as distances. A day that touches both counts as
// the stop first (the cautious reading). Only start days with a full window of later days are counted.
function tcOdds(candles, entry, stop, target, window) {
  const cs = tcClean(candles);
  const W = tcNum(window) && window >= 5 ? Math.floor(window) : TC_RULES.window;
  if (![entry, stop, target].every(tcNum) || !(stop < entry && entry < target)) return { ok: false, why: 'Check the levels: the stop must be below the entry and the target above it.' };
  if (cs.length < TC_RULES.minCandles) return { ok: false, why: `Only ${cs.length} days of price history are on file, so no odds are shown.` };
  let t = 0, s = 0, nth = 0, n = 0;
  const ends = [];
  for (let i = 0; i + W < cs.length; i++) {
    const base = cs[i][4];
    const k = entry / base;
    let res = 'neither';
    for (let j = i + 1; j <= i + W; j++) {
      const hi = cs[j][2] * k, lo = cs[j][3] * k;
      if (lo <= stop) { res = 'stop'; break; }
      if (hi >= target) { res = 'target'; break; }
    }
    n++;
    if (res === 'target') t++; else if (res === 'stop') s++; else nth++;
    ends.push(res);
  }
  if (n < TC_RULES.minStarts) return { ok: false, why: `Only ${n} past start days fit a ${W}-day window, so no odds are shown.` };
  const first = cs[0][0], lastD = cs[cs.length - 1][0];
  const yr = cs[cs.length - 1][4] / cs[0][4] - 1;
  return { ok: true, version: TC_VERSION, window: W, n, target: t / n, stop: s / n, neither: nth / n, counts: { target: t, stop: s, neither: nth }, first, last: lastD, stockChange: yr };
}

export { TC_VERSION, TC_RULES, tcClean, tcAtr, tcPivots, tcSuggest, tcOdds };
