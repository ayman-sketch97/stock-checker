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

// Buy zone. The nearest support area under the price: a cluster of confirmed swing lows (a low is confirmed once 3 later sessions
// stayed above it). Entry is a buy limit at the top of the zone, the stop sits below it, the target is 2 times the risk above.
// The odds replay every past day the price pulled back into a zone that already existed on that day (built only from lows confirmed
// by the day before, so the zone has no hindsight) with the same 2 to 1 stop and target, and count what the next 40 sessions did.
// Same-day order is unknown, so the fill day counts the stop first and never counts a target. A gap down through the limit fills at the open
// (and is a stop at once if the open is under the stop). Events whose 40 sessions are not over yet are kept apart as open. Events are at least
// 6 sessions apart. These are outcomes across earlier support zones, not a win rate for today's exact zone.
const TC_ZONE = Object.freeze({ pivot: 3, lookback: 250, cluster: 0.6, pad: 0.3, stopPad: 0.5, reach: 6, reward: 2, window: 40, gap: 6, minEvents: 8, warmup: 60 });
function tcZoneAt(cs, idx, atr) {
  const px = cs[idx][4];
  const lows = tcPivots(cs.slice(0, idx + 1), TC_ZONE.pivot, 'low').filter((p) => p.i >= idx - TC_ZONE.lookback && p.price < px);
  const cl = [];
  for (const p of lows.sort((a, b) => a.price - b.price)) {
    const c = cl[cl.length - 1];
    if (c && p.price - c.hi <= TC_ZONE.cluster * atr) { c.hi = p.price; c.n++; } else cl.push({ lo: p.price, hi: p.price, n: 1 });
  }
  const pick = cl.filter((c) => c.hi < px).sort((a, b) => b.hi - a.hi).find((c) => px - c.hi <= TC_ZONE.reach * atr);
  return pick ? { lo: pick.lo - TC_ZONE.pad * atr, hi: pick.hi + TC_ZONE.pad * atr, n: pick.n } : null;
}
function tcZone(candles) {
  const cs = tcClean(candles);
  if (cs.length < TC_RULES.minCandles) return { ok: false, why: `Only ${cs.length} days of price history are on file (at least ${TC_RULES.minCandles} are needed), so no buy zone is shown.` };
  const last = cs[cs.length - 1];
  const px = last[4];
  const atr = tcAtr(cs, TC_RULES.atrN);
  if (!tcNum(atr) || atr <= 0) return { ok: false, why: 'The price history could not give a usual daily range, so no buy zone is shown.' };
  const z = tcZoneAt(cs, cs.length - 1, atr);
  if (!z) return { ok: false, why: 'No support area with confirmed lows sits close under the price, so there is no buy zone to show. Nothing was made up.' };
  const r2 = (x) => Math.round(x * 100) / 100;
  const entry = Math.min(px, z.hi);
  const stop = z.lo - TC_ZONE.stopPad * atr;
  const target = entry + TC_ZONE.reward * (entry - stop);
  const status = px < z.lo ? 'below' : px <= z.hi ? 'inside' : (px - z.hi) / atr <= 1 ? 'near' : 'above';
  const ev = [];
  let lastEv = -99;
  for (let i = TC_ZONE.warmup; i < cs.length; i++) {
    // everything that sets the zone, the range and the levels is frozen as of the PRIOR close (session i - 1)
    const a = tcAtr(cs.slice(0, i), TC_RULES.atrN);
    if (!tcNum(a)) continue;
    const zi = tcZoneAt(cs, i - 1, a);
    if (!zi) continue;
    const c = cs[i];
    // the buy limit at the top of the zone fills when the price was above the zone at the prior close and trades down to it.
    // A fill that goes on to break the zone still counts. A gap down through the limit fills at the open.
    if (!(c[3] <= zi.hi && cs[i - 1][4] > zi.hi && i - lastEv >= TC_ZONE.gap)) continue;
    const e = Math.min(c[1], zi.hi), s = zi.lo - TC_ZONE.stopPad * a, t = e + TC_ZONE.reward * (e - s);
    let res = 'open';
    if (e <= s) res = 'stop';
    else {
      const end = Math.min(cs.length - 1, i + TC_ZONE.window);
      for (let j = i; j <= end; j++) {
        if (cs[j][3] <= s) { res = 'stop'; break; }       // the fill day counts the stop first if its low reaches it (the order inside a day is unknown)
        if (j > i && cs[j][2] >= t) { res = 'target'; break; }  // the fill day never counts a target
      }
      if (res === 'open' && i + TC_ZONE.window < cs.length) res = 'neither';
    }
    ev.push({ date: c[0], res });
    lastEv = i;
  }
  const done = ev.filter((x) => x.res !== 'open');
  const n = done.length;
  const cnt = { target: done.filter((x) => x.res === 'target').length, stop: done.filter((x) => x.res === 'stop').length, neither: done.filter((x) => x.res === 'neither').length };
  const openN = ev.length - n;
  return {
    ok: true, version: TC_VERSION, asOf: last[0], price: r2(px), status, zoneLo: r2(z.lo), zoneHi: r2(z.hi), touches: z.n,
    entry: r2(entry), stop: r2(stop), target: r2(target), reward: TC_ZONE.reward, atr: r2(atr), aboveTopPct: px > z.hi ? (px - z.hi) / z.hi : 0,
    events: { n, counts: cnt, open: openN, enough: n >= TC_ZONE.minEvents, window: TC_ZONE.window, first: ev.length ? ev[0].date : null, last: ev.length ? ev[ev.length - 1].date : null },
    stockChange: px / cs[0][4] - 1, days: cs.length,
  };
}

export { TC_VERSION, TC_RULES, tcClean, tcAtr, tcPivots, tcSuggest, tcOdds, TC_ZONE, tcZoneAt, tcZone };
