# The user's own style, tested: rules written before any result (2026-12-08)

Main asked (2026-12-08 13:45 +04): design and test the user's own style the same way as the scanner replay -
prereg, costs, random controls, out-of-sample, stress windows. The style, in the user's words over time: buy
quality halal-screened stocks after declines, averaging down allowed, hold about a week to 2 years, no
stop-losses. Judge by whether it beats random entries and buy-and-hold SPY. Research only; no live-site changes
without telling Main. This file is committed before any run. The git timestamp is the proof.

## Operational definition (fixed now)

- Universe: the 656 Shariah-pass stocks from the live screen.json of 2026-12-08, same data and caveats as the
  scanner replay (PREREG-REGIME-2026-12-08.md): today's survivors, today's Shariah screen, Yahoo daily bars
  2000-01-03 to 2026-12-07, split-adjusted, not dividend-adjusted (understates this style's returns vs SPY
  equally, since SPY is used the same way).
- Quality proxy: market cap >= $10B today (350 stocks). Look-ahead, stated honestly; the random control draws
  from the SAME quality universe, so style-vs-random is unaffected.
- Decline signal: the close is at least 15% under its 252-trading-day high, on a day when that has not been true
  for at least 63 trading days (3 months) - one signal per dip episode, not one per day. Needs >= 300 bars of
  history. Entry: next session's open.
- Averaging down: tranche 2 at the next open after the close is 10% under the tranche-1 entry; tranche 3 after
  20% under. At most 3 tranches. No stop-loss, no other sell rule.
- Exit: all tranches at the close 500 trading days (about 2 years) after tranche 1 fills. Positions still open
  at the data end are censored: counted and reported, excluded from closed statistics.
- One open position per stock at a time.
- Costs: 0.5% round trip per tranche (same "realistic cost" as the scanner replay).

## Controls, benchmark, splits

- Random control: 5 draws per position - same signal date, a random stock from the same quality universe
  tradable that day (>= 300 bars, close >= $5, 50-day dollar volume >= $10M), same averaging and hold rules
  scaled to its prices, entry at the next open. Seeded PRNG (base seed 20261208, per-position derived).
- Benchmark: SPY total price return from tranche-1 fill date to exit date, and SPY buy-and-hold for the account.
- In-sample: tranche-1 fills before 2019-01-01. Out-of-sample: from 2019-01-01. Same honest caveat as before.
- Stress windows (tranche-1 fill date): 2008 (2008-01-01..2009-06-30), 2011, 2015-16, 2018 Q4, 2020 COVID,
  2022 bear; bulls as before.
- Account sim: paper $10,000, $500 per tranche, at most 20 tranches open at once; skipped entries counted.

## Pass rule (fixed before running)

Per-position net return = (weighted exit value - weighted cost basis - costs) / cost basis.
- D1: at least 300 closed positions; mean net return > 0, Newey-West t >= 2 (lag 20).
- D2: mean net return beats the matched random control by at least 1.0 point, paired NW t >= 2.
- D3: mean net return beats SPY same-window by more than 0 points, NW t >= 2.
- D4: in each of 2008, 2020 and 2022: position mean >= random-control mean.
- D5: account ends above start and max drawdown <= 45% (no-stop style; SPY's 2008 drawdown was about 50%).
- OOS: D1 and D2 hold again on out-of-sample fills only.

Verdict: PASS = all. PARTIAL = D1 and D2 but any of D3, D4, D5 or OOS fails. FAIL = D1 or D2 fails.
Robustness variants (fixed now, reported without a verdict): decline threshold 10% and 25%; hold 250 trading
days (about 1 year).
