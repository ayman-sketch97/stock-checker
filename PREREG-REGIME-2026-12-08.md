# Regime replay: rules written before any result (2026-12-08)

Main asked (2026-12-08 13:13 +04): within free data, replay the swing scanner signals through past downturns
and mixed regimes, with costs, random-entry and benchmark controls, an out-of-sample split, and this pass rule
written before running. Verdict due in about 3 days, honest even if it fails. The proof-gate banner on the site
is NOT changed by this run without Main's say-so.

This file is committed before any replay output exists. The git timestamp is the proof.

## What is replayed

- The exact signal and trade rules the site ships today: `evaluate` + `simulateTrade` in `lib/technical.js`
  (pinned, unchanged), harness copied from `lib/backtest.js` (pinned): each day sees only data up to that day,
  one open position per stock, traded setups TRADED = pullback, breakout, reversal, range.
- Primary arm = the same rule the live forward log and Paper bot follow: every active TRADED setup on a
  Shariah-pass stock, one position per stock. No scanner-page gates (the live log does not apply them either).
- Secondary arm (descriptive only): adds the scanner page's computable gates (price >= $5, 50-day dollar volume
  >= $10M, ATR <= 8% of price, stop <= 10% under entry). The earnings block cannot be replayed (no free
  historical earnings calendar); both arms skip it, which slightly overstates signal counts vs the live page.
- Code: new files only (`tools/regime-*.mjs`). No pinned file, signal rule, weight or threshold is touched.

## Data and its honest limits

- Free daily OHLCV, 2000-01-01 to the latest close. Source: Yahoo Finance chart API (anonymous, free) via the
  user's cloud browser; Stooq CSV was the first choice but blocks this network. Split-adjusted, not
  dividend-adjusted, matching the site's own Nasdaq data (see lib/backtest.js). Split adjustment checked against
  AAPL 2020-08-31 4:1. If prices are not dividend-adjusted, benchmark SPY is used the same way, so per-trade
  comparisons are consistent; long pooled spans miss dividends on both sides except the account holds stocks.
- Universe: the 656 stocks whose automated Shariah screen is "pass" on the live screen.json of 2026-12-08.
  Two biases, stated up front: (1) survivorship - companies that died or shrank since 2006 are missing, so
  absolute results look better than reality; the random control uses the SAME universe, so signal-vs-random
  comparisons are unaffected; (2) historical Shariah status is approximated by today's screen.
- Benchmark: SPY from the same source. Regime per trade from SPY vs its 50/200-day averages (lib/backtest.js
  regimeFinder), plus the fixed calendar windows below.

## Window and splits

- Trades counted with fill dates 2007-01-01 onward (data from 2000 gives the 300-bar warmup).
- In-sample: fills before 2019-01-01. Out-of-sample: fills from 2019-01-01. Stated honestly: the rules were
  designed in 2026 with knowledge of broad market history, so "out-of-sample" is a partial check, not a clean one.
- Named stress windows (fixed): 2008 GFC 2008-01-01..2009-06-30; 2011 2011-07-01..2011-10-31;
  2015-16 2015-08-01..2016-02-29; 2018 Q4 2018-10-01..2018-12-31; 2020 COVID 2020-02-01..2020-04-30;
  2022 bear 2022-01-01..2022-10-31. Bulls: 2009-07-01..2018-09-30; 2020-05-01..2021-12-31;
  2023-01-01..end. A trade belongs to the window of its fill date.

## Costs, controls, sizing

- Costs: 0.5% of position value per round trip (the Paper bot's "realistic cost", harsher than the page's 0.2%).
- Random-entry control: for every signal trade, 5 draws of a random stock from the same universe tradable that
  day (>= 300 bars, close >= $5, 50-day dollar volume >= $10M), same fill date, entry at the next open, stop and
  targets scaled to the same riskPct and reward ratios as the signal, same exit mechanics and costs via
  simulateTrade with fill 'open'. This tests stock selection + setup timing against arbitrary entries managed
  with the same discipline. Seeded PRNG (seed fixed here: 20261208); draw list stored with results.
- Account sim: the Paper bot's own rules (lib/paperbot.js, unchanged): start $10,000 in paper, 0.5% risk per
  trade, max 6 open, max 2 per sector, best checklist score first, 0.5% round-trip cost.
- Statistics: mean netR (R minus cost/riskPct) per closed trade; Newey-West t with lag 20, trades ordered by
  exit date. Per-trade net percent vs SPY over the identical fill-to-exit window for the benchmark test.

## Pass rule (fixed before running)

- C1 edge: at least 1,000 closed trades overall, mean netR > 0 with NW t >= 2.
- C2 selection: mean netR beats the matched random control by at least 0.10R, paired NW t >= 2.
- C3 benchmark: mean per-trade net return minus SPY same-window return > 0, NW t >= 2.
- C4 stress: in each of 2008, 2020 and 2022 windows, signal mean netR >= random-control mean.
- C5 account: pooled Paper-bot equity ends above its start and max drawdown <= 25%.
- OOS: C1 and C2 hold again on out-of-sample fills only.

Verdict: PASS = all of the above. PARTIAL = C1 and C2 overall but any of C3, C4, C5 or OOS fails.
FAIL = C1 or C2 fails. PASS here still does not prove live reliability and does not change the site banner;
FAIL or PARTIAL confirms the banner stays.

## Compute note

Scan grid: every trading day. If full compute exceeds 6 hours, every 5th trading day; the grid used is reported
with the results and changes nothing above.
