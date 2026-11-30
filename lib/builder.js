// Portfolio Builder: turns four plain answers into a rules-based starting list of halal-screened funds and stocks.
//
// What it is: an educational starting point. The same fixed rules run every time on the same end-of-day data, and every
// rule that fired is listed next to the result, so nothing is hand-picked and nothing is hidden. It never places an
// order, never predicts, and its output is a list of ideas to research, not advice. The rules:
//   - The mix (fund core, stocks, safe part) comes from the answers alone. Money needed within 3 years stays out of
//     single stocks, and saying "I would sell after a 30% fall" halves the stock part: a share sold at the bottom is a
//     loss locked in. The cautious answer always wins over the ambitious one.
//   - Stocks are today's buy candidates on the fundamentals (the same verdicts as the "Quality on sale" shortlist:
//     BUY_STRONG, BUY, CONTRARIAN) with business quality of at least 50. "Halal only" keeps only stocks that pass the
//     tool's screen; off, the others are allowed in and the page tags them. The tool's screen never blocks a view.
//   - Order: strongest verdict first, then the cheapest against the tool's own estimate of fair value, then business
//     quality. No analyst targets or consensus anywhere: the site has no free, legal source for them.
//   - Diversification is a rule, not a hope: one sector may not take more than the sector limit share of the picks
//     (the same 40% default as the owner's approved limits), and no stock may take more of the list than the one-stock
//     limit (the same 10% default). What is left out for a rule is named, with the reason.
//   - Funds come from the site's halal fund list, ranked as on the Portfolio page (low fees, wide spread, size).
// index.html carries the same text between the builder.js markers (without the export line), and
// test/builder.test.mjs fails if the two copies differ in any way.
const BUILDER_VERSION = 1;
const BUILDER_BUY = Object.freeze(['BUY_STRONG', 'BUY', 'CONTRARIAN']);
const BUILDER_MIN_QUALITY = 50;

const bdNum = (x) => typeof x === 'number' && Number.isFinite(x);
const bdRound = (x) => Math.round(x * 100) / 100;

// the mix from the answers: fund core, stocks, safe part. Every rule that moved a share says so in why.
function builderMix(a) {
  const why = [];
  let fund = 0.5, stocks = 0.4, safe = 0.1;
  if (a.focus === 'fund') { fund = 0.7; stocks = 0.2; safe = 0.1; why.push('Mostly funds: the core is a halal index fund, with a small stock part around it.'); }
  else if (a.focus === 'stocks') { fund = 0.3; stocks = 0.6; safe = 0.1; why.push('Mostly stocks: a halal index fund stays as the base, most of the money goes to single stocks.'); }
  else why.push('About half funds, half stocks, with a small safe part.');
  if (a.horizon === 'short') {
    if (stocks > 0) why.push('Money needed within 3 years stays out of single stocks: they can be down just when you need it. Their share moves to the safe part.');
    safe += stocks; stocks = 0;
  }
  if (a.drop === 'sell' && stocks > 0) {
    const cut = bdRound(stocks / 2);
    stocks = bdRound(stocks - cut); fund = bdRound(fund + cut);
    why.push('Saying you would sell after a 30% fall halves the stock part: a share sold at the bottom is a loss locked in. That share moves to the fund core.');
  }
  if (a.horizon === 'long' && a.drop === 'buy' && a.focus === 'stocks') why.push('Your answers (10 years or more, buying after a fall, mostly stocks) support the higher stock part.');
  return { fund: bdRound(fund), stocks: bdRound(stocks), safe: bdRound(1 - bdRound(fund) - bdRound(stocks)), why };
}

// how many stocks the list holds: the time you have caps it, and equal weight must stay under the one-stock limit.
function builderStockCount(a, stocksShare, buyCap) {
  let n = a.time === 'low' ? 4 : a.time === 'high' ? 8 : 6;
  if (bdNum(stocksShare) && stocksShare > 0 && bdNum(buyCap) && buyCap > 0) n = Math.max(n, Math.ceil(stocksShare / buyCap - 1e-9));
  if (bdNum(stocksShare) && stocksShare > 0) n = Math.min(n, Math.max(1, Math.floor(stocksShare / 0.01 + 1e-9)));
  return n;
}

// today's candidates, best first: strongest verdict, then cheapest against the tool's own fair value, then quality.
function builderCandidates(rows, halalOnly) {
  const rank = (v) => BUILDER_BUY.indexOf(v);
  return (rows || [])
    .filter((r) => r && BUILDER_BUY.includes(r.verdict) && bdNum(r.quality) && r.quality >= BUILDER_MIN_QUALITY && bdNum(r.price) && r.price > 0)
    .filter((r) => (halalOnly ? r.shariah === 'pass' : true))
    .sort((x, y) => rank(x.verdict) - rank(y.verdict)
      || (bdNum(y.upside) ? y.upside : -9) - (bdNum(x.upside) ? x.upside : -9)
      || y.quality - x.quality
      || String(x.ticker).localeCompare(String(y.ticker)));
}

// walk the candidates and fill the list, holding one sector to at most the sector limit's share of the picks.
function builderPick(rows, o) {
  const n = o && o.n, halalOnly = !o || o.halalOnly !== false;
  const sectorMax = o && bdNum(o.sectorMax) ? o.sectorMax : 0.4;
  const cand = builderCandidates(rows, halalOnly);
  const picks = [], skipped = [];
  const perSector = new Map();
  const cap = Math.max(1, Math.floor(n * sectorMax + 1e-9));
  for (const r of cand) {
    if (picks.length >= n) break;
    const s = r.sector || 'Other';
    const c = perSector.get(s) || 0;
    if (c >= cap) { skipped.push({ ticker: r.ticker, sector: s, reason: 'sector' }); continue; }
    perSector.set(s, c + 1);
    picks.push(r);
  }
  return { picks, skipped, considered: cand.length };
}

// one plain sentence about a pick, from fixed word scales on the tool's own numbers. No figures, no prediction.
function builderBrief(r) {
  const size = !bdNum(r.capM) ? 'A' : r.capM >= 200000 ? 'A very large' : r.capM >= 10000 ? 'A large' : 'A mid-sized';
  const quality = r.quality >= 80 ? 'very strong business quality' : r.quality >= 65 ? 'strong business quality' : 'good business quality';
  const verdict = r.verdict === 'BUY_STRONG' ? 'one of the tool’s strongest buy candidates'
    : r.verdict === 'CONTRARIAN' ? 'a possible bargain: a solid business the market has marked down'
    : 'a buy candidate on the fundamentals';
  const value = r.valuation === 'Undervalued' ? 'the shares look cheap against the tool’s estimate of fair value'
    : r.valuation === 'Fairly valued' ? 'the shares look fairly priced against the tool’s estimate of fair value'
    : r.valuation === 'Overvalued' ? 'the shares look expensive against the tool’s estimate of fair value'
    : 'the tool has no fair-value estimate for it';
  return `${size} ${r.sector || 'US'} business${r.industry ? ` (${r.industry})` : ''} with ${quality}: ${verdict}, and ${value}.`;
}

// the whole starting list from the answers and today's rows. Shares are shares of the money this list is for.
function builderPlan(o) {
  const a = o.answers;
  const buyCap = bdNum(o.buyCap) ? o.buyCap : 0.1;
  const sectorMax = bdNum(o.sectorMax) ? o.sectorMax : 0.4;
  const halalOnly = o.halalOnly !== false;
  const mix = builderMix(a);
  const why = [...mix.why];
  let picks = [], skipped = [], considered = 0, perStock = 0;
  if (mix.stocks > 0) {
    const n = builderStockCount(a, mix.stocks, buyCap);
    const r = builderPick(o.rows, { n, halalOnly, sectorMax });
    picks = r.picks; skipped = r.skipped; considered = r.considered;
    if (picks.length) {
      perStock = Math.min(buyCap, Math.floor((mix.stocks / picks.length) * 100 + 1e-9) / 100);
      const leftover = bdRound(mix.stocks - perStock * picks.length);
      if (leftover > 0) {
        mix.fund = bdRound(mix.fund + leftover);
        why.push(picks.length < n
          ? `Only ${picks.length} compan${picks.length === 1 ? 'y' : 'ies'} pass${picks.length === 1 ? 'es' : ''} every rule today, so the spare share goes to the fund core, not to weaker picks.`
          : 'Each stock stays under the one-stock limit; the spare share goes to the fund core.');
      }
    } else {
      mix.fund = bdRound(mix.fund + mix.stocks);
      why.push('No company passes every rule today, so the stock share goes to the fund core for now. The list re-checks every day.');
    }
    mix.stocks = bdRound(perStock * picks.length);
  }
  return { mix: { fund: mix.fund, stocks: mix.stocks, safe: mix.safe }, why, picks, skipped, considered, perStock, halalOnly };
}

export { BUILDER_VERSION, BUILDER_BUY, BUILDER_MIN_QUALITY, builderMix, builderStockCount, builderCandidates, builderPick, builderBrief, builderPlan };
