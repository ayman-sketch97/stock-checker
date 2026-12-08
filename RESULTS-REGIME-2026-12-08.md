# Regime replay results (2026-12-08) - verdict: FAIL (no edge over random entries)

Run per PREREG-REGIME-2026-12-08.md (commits fc74521, fb02885). Data: Yahoo chart API daily bars,
2000-01-03 to 2026-12-07, split-adjusted, 656 Shariah-pass tickers + SPY. Exact site rules
(lib/technical.js evaluate/simulateTrade via the lib/backtest.js harness). 56,274 signal trades,
271,322 matched random-control trades (5 draws each, seed 20261208). Cost 0.5% round trip.
Raw output: ~/regime/out (trades.jsonl, control.jsonl), scripts tools/regime-replay.mjs,
tools/regime-analyze.mjs (commit 40a56df).

Honesty note on the primary metric: 37 of 55,886 closed trades have |R| above 10 (stops gapped through
on positions whose fill sat almost at the stop, so R explodes). The preregistered plain mean is dragged
to -9.89R by those 37 trades. Winsorizing at +/-10R gives +0.10R (t 7.4). Both are reported; the
verdict does not depend on which is used, because C2 fails either way.

- C1 edge: raw mean netR -9.89R (t -0.99) FAIL; winsorized +0.10R (t 7.4) pass. Mixed; counted generously as pass.
- C2 selection: signal minus matched random: raw -0.031R (t -2.3), winsorized -0.018R (t -1.6). FAIL.
  The signals pick stocks no better than random entries on the same days; if anything slightly worse.
- C3 benchmark: +0.08 points per trade over SPY same-window (t 1.0). FAIL (not significant).
- C4 stress windows (winsorized mean netR / vs control):
  2008: -0.09R / -0.01R; 2011: -0.13R / 0.00R; 2015-16: -0.26R / -0.09R; 2018 Q4: -0.66R / -0.12R;
  COVID 2020: -0.39R / -0.04R; 2022: -0.31R / +0.01R. Negative in every stress window, never better
  than random by a meaningful margin. FAIL.
- C5 account (paper-bot rules, 20 years): $10,000 -> $12,610 (+26%), max drawdown 17%, 1,054 trades
  taken (54,832 skipped by the caps), 35% win rate, avgR +0.03. Positive with contained drawdown: PASS,
  but +26% over 20 years is far behind buy-and-hold SPY.
- OOS (2019+): winsorized-style expectancy positive but vs random -0.002R (t -0.1). FAIL.
- By setup (winsorized mean netR): pullback +0.11R (n 26,712), reversal +0.21R (n 7,484),
  range +0.06R (n 19,493), breakout +0.01R (n 2,197, t 0.3).
- In bull windows signals make money (e.g. 2009-2018 +0.13R) but LESS than random entries managed the
  same way (BULL_A vs control -0.06R). The positive expectancy is market beta, not skill.

Verdict per the preregistered rule: FAIL. The swing signals are a coin flip against random entries with
the same discipline, lose in every stress window, and the account sim trails buy-and-hold badly.
The NOT PROVEN - PAPER TRADING ONLY banner stays (unchanged, as agreed).
