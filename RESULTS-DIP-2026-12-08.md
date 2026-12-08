# User-style dip test results (2026-12-08) - verdict: PARTIAL, not proven

Run per PREREG-DIP-2026-12-08.md (commit 6bd0c88). Style tested: buy quality (>= $10B cap) Shariah-pass stocks
15%+ under their 52-week high, average down at -10% and -20% (up to 3 tranches), no stops, exit after 500
trading days (~2 years). Same data and caveats as the scanner replay. Primary variant: 2,820 closed positions
(319 censored), 5 matched random controls per position, cost 0.5% round trip per tranche.

Primary variant (0.85/500):
- D1: mean net return per position +58.3% over ~2 years, t 16.1. PASS (80% of positions win; avg 2.1 tranches).
- D2: beats matched random entries (same dates, same universe) by +10.7 pts, t 4.3. PASS in-sample.
- D3: beats SPY same-window by +39.1 pts, t 14.8. PASS.
- D4: 2008 +24.6 pts over random PASS; COVID 2020 -20.7 pts FAIL; 2022 +3.0 pts PASS. FAIL overall.
- D5: account $10,000 -> $87,390 over 20 years, max drawdown 29% (mark-to-market is approximate). PASS.
- OOS (2019+): D1 +73.5% t 10.8 PASS; D2 +5.6 pts t 0.94 FAIL.
Verdict per the preregistered rule: PARTIAL (D1, D2 overall hold; D4 and OOS fail).

Robustness variants (fixed in the prereg) tell the same story:
- 0.90/500: D2 +7.0 pts t 3.2 in-sample; OOS -3.9 pts t -0.8; COVID -12.0 pts.
- 0.75/500: D2 +16.5 pts t 3.5 in-sample; OOS +14.9 pts t 1.8; COVID -15.3 pts.
- 0.85/250 (1-year hold): D2 +4.4 pts t 4.7 in-sample; OOS +2.1 pts t 1.0; COVID -14.7 pts.

Honest read:
- The style makes money and beats buy-and-hold SPY in every variant. That part is real but mostly beta: holding
  large caps for 1-2 years in 2007-2026 was profitable almost regardless of entry.
- The edge over random entries on the same days is significant in-sample but vanishes out-of-sample in three of
  four variants, and the style did WORSE than random during COVID in every variant.
- Survivorship bias favors this exact style: the universe is today's >= $10B survivors, and dip-buying
  concentrates in stocks at their weakest; companies that dipped and died are missing. Part of the in-sample
  edge is very likely this bias.
- Not proven. It cannot be recommended as a reliable edge; it is a reasonable discipline with unproven stock
  selection.
