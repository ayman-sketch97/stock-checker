// Display rules shared by the page and the build check (the page keeps an identical copy between GATE markers in index.html).
// Nothing here is the analysis: the nightly engine keeps its own verdict. These rules decide what a page may SHOW.
// A swing signal is listed only when its stop is within 10% of the entry (a wider stop breaks the 10% position and risk limits). No stop figure, no listing.
export const SWING_MAX_STOP = 0.1;
export const stopOk = (r) => typeof r.riskPct === 'number' && Number.isFinite(r.riskPct) && r.riskPct <= SWING_MAX_STOP + 1e-9;
export const GATE_BUY = new Set(['BUY_STRONG', 'BUY', 'CONTRARIAN']);
export const GATE_MODEL = new Set(['BUY_STRONG', 'BUY', 'CONTRARIAN', 'WATCH', 'LOOK', 'PASS']);
export const GATE_RATIO = Object.freeze({ low: 0.25, high: 2.5 });
export function gateVerdict(code, px, fair, buyBelow, shariah) {
  const n = (x) => typeof x === 'number' && Number.isFinite(x);
  if (!n(px) || !(px > 0)) return { code, why: null };
  if (GATE_MODEL.has(code) && n(fair) && fair > 0 && (fair / px < GATE_RATIO.low || fair / px > GATE_RATIO.high)) return { code: 'NOMODEL', why: 'model' };
  if (GATE_BUY.has(code) && n(buyBelow) && buyBelow > 0 && px > buyBelow) return { code: 'WATCH', why: 'above' };
  // an unresolved halal check ('review' or not screened) is never a Buy: only a clear pass is. A clear fail stays as it is (tagged, never hidden).
  if (GATE_BUY.has(code) && shariah !== undefined && shariah !== 'pass' && shariah !== 'fail') return { code: 'WATCH', why: 'halal' };
  return { code, why: null };
}

// What the page shows for one published screen row (the same steps loadScreen runs after the live-price overlay).
export function shownVerdict(row) {
  return gateVerdict(row.verdict, row.price, row.fair, row.buyBelow, row.shariah || '').code;
}

// Dataset invariants over every published row, on the verdict the page SHOWS (not the engine's raw one).
// Returns a list of plain-language violations; an empty list means the data is clean.
export function checkScreenInvariants(screen, shown = shownVerdict) {
  const out = [];
  if (!screen || !Array.isArray(screen.rows) || !Array.isArray(screen.fields)) return ['screen.json: no rows or fields'];
  const F = Object.fromEntries(screen.fields.map((k, i) => [k, i]));
  for (const k of ['ticker', 'price', 'verdict', 'fair', 'buyBelow', 'shariah']) if (!(k in F)) return [`screen.json: field "${k}" is missing`];
  const num = (x) => typeof x === 'number' && Number.isFinite(x);
  const seen = new Set();
  for (const r of screen.rows) {
    const t = r[F.ticker];
    if (seen.has(t)) out.push(`${t}: listed twice`);
    seen.add(t);
    const row = { verdict: r[F.verdict], price: r[F.price], fair: r[F.fair], buyBelow: r[F.buyBelow], shariah: r[F.shariah] };
    const code = shown(row);
    if (GATE_BUY.has(code) && num(row.buyBelow) && num(row.price) && row.price > row.buyBelow) out.push(`${t}: shows ${code} at ${row.price}, above its buy price ${row.buyBelow}`);
    if (GATE_BUY.has(code) && row.shariah !== 'pass') out.push(`${t}: shows ${code} but its halal check is "${row.shariah || 'not screened'}", not a clear pass`);
    if (GATE_MODEL.has(code) && num(row.fair) && num(row.price) && row.price > 0 && row.fair > 0 && (row.fair / row.price < GATE_RATIO.low || row.fair / row.price > GATE_RATIO.high)) out.push(`${t}: shows ${code} although its fair value ${row.fair} is not reliable against the price ${row.price}`);
    if (num(row.price) && !(row.price > 0)) out.push(`${t}: price ${row.price} is not above zero`);
    if ('riskPct' in F && 'status' in F && r[F.status] === 'active' && num(r[F.riskPct]) && !(r[F.riskPct] > 0)) out.push(`${t}: stop distance ${r[F.riskPct]} is not above zero`);
  }
  return out;
}
