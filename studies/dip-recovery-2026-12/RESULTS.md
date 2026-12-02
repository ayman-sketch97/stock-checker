# Dip recovery study: result (2 December 2026)

Rules: `PREREGISTERED.md` (sha256 963f26eacfe501160c1ff494d3223073105d92471048f8be86d77ba7d4242236, written before any
result was computed). Code: `fetch.py` (free Yahoo adjusted closes), `analyze.py`. Numbers: `result.json`.
The study fetches prices into a `px/` folder that is not committed. `screen.json` here is the universe list used (800 largest by market value).

Events: first day a stock closes 15% or more under its 252-day high, at most one per stock per 60 days. 771 stocks, 16,842
events, Jan 2015 to Nov 2025 (each followed for 250 trading days).

What it shows (all stocks, `|all` rows):

| Fall on the first day | Cases | Typical further fall in the next 120 days | Back at the old high within 250 days | Typical 120-day result vs S&P 500 | Cases that beat the S&P 500 |
|---|---:|---:|---:|---:|---:|
| 15 to 25% | 11,601 | 9.9% | 60% | -0.7 pts | 48% |
| 25 to 40% | 3,557 | 11.2% | 36% | +1.1 pts | 52% |
| over 40% | 1,684 | 14.8% | 22% | +6.1 pts | 56% |

Reading: buying after a fall of this size did not beat the S&P 500 in the typical case for mild dips, and a typical
stock fell further before it stopped. Deeper falls had a better typical result but a much lower chance of ever getting back
to the old high, and the spread is wide. The split by whether the whole market was also weak is in `result.json`; the
differences are small next to the spread, so the card does not use it.

Limits: the universe is today's 800 largest companies, so stocks that fell and never recovered are missing, and recovery
rates are too high. Events from the same stock and month overlap, so the case counts overstate independent evidence
(distinct stocks and months are in `result.json`). Descriptive only: nothing here is a trading rule or changes any score.
