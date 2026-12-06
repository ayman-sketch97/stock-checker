// Paper bot: a pretend account that follows the site's forward signal log (data/signals.json) with fixed rules, so the
// user can see what the signals would have done with real position sizing, costs and limits. It is bookkeeping only:
// no order is placed, no broker or money is involved, and every figure is simulated. It reads the log and changes nothing in it.
//
// Rules (all fixed, none tuned):
//   - start with 10,000 paper dollars on the log's first day; size each trade so its stop loses 0.5% of the account's
//     realised equity on the fill day, never more than 10% of the account in one stock, whole shares only;
//   - on a fill day, take signals best checklist score first, only while fewer than 6 trades are open (6 x 0.5% = the 3% total
//     risk limit) and fewer than 2 are open in one sector; any other signal is counted as skipped, never hidden;
//   - costs: 0.5% of the entry value per round trip, the "realistic cost" of the live-record gate;
//   - a closed trade uses the log's own fill and exit prices; an open trade is marked at the latest close given by the page;
//   - the halal tag is shown on every trade and is a flag only: it neither adds nor removes a trade.
// Worst drop is measured on the realised account value at each trade close plus today's marked value, not on daily prices.
// index.html carries the same text between the paperbot.js markers (without the export keywords), and
// test/paperbot.test.mjs fails if the two copies differ in any way. This file imports nothing.
const PB_RULES = Object.freeze({ start: 10000, risk: 0.005, maxOpen: 6, perSector: 2, maxWeight: 0.1, cost: 0.005 });
const pbNum = (x) => typeof x === 'number' && Number.isFinite(x);
const pbR2 = (x, d = 2) => (pbNum(x) ? Math.round(x * 10 ** d) / 10 ** d : null);

// recs: signal log records as objects (see LOG_FIELDS in lib/signals.js). sectorOf(ticker) gives a sector or null,
// lastPx(ticker) the latest close or null. Returns every taken trade, the skipped count and the totals.
function pbRun(recs, opts = {}) {
  const R = { ...PB_RULES, ...(opts.rules || {}) };
  const sectorOf = opts.sectorOf || (() => null);
  const lastPx = opts.lastPx || (() => null);
  const filled = (Array.isArray(recs) ? recs : []).filter((r) => r && typeof r.fillDate === 'string' && pbNum(r.fillPx) && pbNum(r.stop) && r.fillPx > r.stop);
  const days = [...new Set(filled.map((r) => r.fillDate))].sort();
  const taken = [];
  let skipped = 0;
  const closedBefore = (d) => taken.filter((t) => t.exitDate && t.exitDate < d);
  const realised = (d) => R.start + closedBefore(d).reduce((a, t) => a + t.net, 0);
  for (const d of days) {
    const eq = realised(d);
    const openNow = taken.filter((t) => !t.exitDate || t.exitDate >= d);
    const cand = filled.filter((r) => r.fillDate === d).sort((a, b) => (b.score - a.score) || (a.ticker < b.ticker ? -1 : 1));
    for (const r of cand) {
      const sec = sectorOf(r.ticker) || r.ticker;
      const nOpen = openNow.length;
      const nSec = openNow.filter((t) => t.sectorKey === sec).length;
      if (nOpen >= R.maxOpen || nSec >= R.perSector) { skipped++; continue; }
      const perShare = r.fillPx - r.stop;
      let shares = Math.floor((eq * R.risk) / perShare);
      const capped = shares * r.fillPx > eq * R.maxWeight;
      if (capped) shares = Math.floor((eq * R.maxWeight) / r.fillPx);
      if (shares < 1) { skipped++; continue; }
      const closed = r.status === 'closed' && typeof r.exitDate === 'string' && pbNum(r.exitPx);
      const exitPx = closed ? r.exitPx : pbNum(lastPx(r.ticker)) ? lastPx(r.ticker) : null;
      const cost = R.cost * shares * r.fillPx;
      const gross = exitPx === null ? null : shares * (exitPx - r.fillPx);
      const t = {
        ticker: r.ticker, setup: r.setup, shariah: r.shariah, sector: sectorOf(r.ticker) || null, sectorKey: sec, score: r.score,
        fillDate: d, fillPx: r.fillPx, stop: r.stop, shares, capped, risk: pbR2(shares * perShare), cost: pbR2(cost),
        exitDate: closed ? r.exitDate : null, exitPx, open: !closed, gross: pbR2(gross), net: gross === null ? 0 : gross - cost, marked: exitPx !== null,
      };
      t.netR = gross === null ? null : pbR2((gross - cost) / (shares * perShare));
      taken.push(t); openNow.push(t);
    }
  }
  const closedT = taken.filter((t) => !t.open).sort((a, b) => (a.exitDate < b.exitDate ? -1 : a.exitDate > b.exitDate ? 1 : 0));
  const openT = taken.filter((t) => t.open);
  const realisedTotal = closedT.reduce((a, t) => a + t.net, 0);
  const unreal = openT.reduce((a, t) => a + (t.marked ? t.net : 0), 0);
  let v = R.start, peak = R.start, maxDD = 0;
  const curve = [[opts.start || null, R.start]];
  for (const t of closedT) {
    v += t.net; curve.push([t.exitDate, pbR2(v)]);
    peak = Math.max(peak, v); maxDD = Math.max(maxDD, (peak - v) / peak);
  }
  const value = R.start + realisedTotal + unreal;
  curve.push([opts.today || null, pbR2(value)]);
  peak = Math.max(peak, value); maxDD = Math.max(maxDD, (peak - value) / peak);
  const wins = closedT.filter((t) => t.net > 0).length;
  const rs = closedT.map((t) => t.netR).filter(pbNum);
  return {
    rules: R, trades: taken, closed: closedT, open: openT, skipped,
    start: R.start, value: pbR2(value), realised: pbR2(realisedTotal), unrealised: pbR2(unreal),
    netReturn: pbR2((value - R.start) / R.start, 4), maxDrawdown: pbR2(maxDD, 4),
    nClosed: closedT.length, winRate: closedT.length ? pbR2(wins / closedT.length, 3) : null,
    avgR: rs.length ? pbR2(rs.reduce((a, b) => a + b, 0) / rs.length) : null,
    costs: pbR2(taken.reduce((a, t) => a + t.cost, 0)), curve,
  };
}
export { PB_RULES, pbRun };
