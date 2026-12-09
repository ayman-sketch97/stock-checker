# Correction: wrong prices recorded for 12 companies on 2026-12-09

Written 2026-12-09 by the stock checker maintenance task, as a new file. No existing record file was changed.

## What happened
The nightly build that ran at 2026-12-09T05:25Z (commit 86011d4, priceDate 2026-12-08) received another company's daily
prices from Nasdaq's history service for 12 companies and used them as these companies' prices. The build did not check
the Nasdaq series against the screener price (only the backup source was checked). The wrong prices also changed
the halal screen result and verdicts of some of them, so wrong events were written to `days/2026/2026-12-08.ndjson`
(header built 2026-12-09T05:25:53Z).

## The correction
Fixed in commit 8181635 (the Nasdaq series is now checked against the screener price; a series that is not the
company's is never used). The re-run at 2026-12-09T06:49Z, priceDate 2026-12-08, appended
`days/2026/2026-12-08_2.ndjson` with the correct prices, and the events in it reverse the wrong ones. Both files stay in
the record. The prices below were checked against Yahoo Finance's last close on 2026-12-09.

| Ticker | Wrong price recorded in 2026-12-08.ndjson | Correct price (2026-12-08 close) |
|---|---|---|
| AZO | 10.49 | 3018.95 |
| BAX | 8.59 | 26.24 |
| BKR | 9.95 | 48.16 |
| COO | 103.86 | 59.94 |
| EFX | 31.19 | 182.81 |
| ELV | 34.59 | 383.02 |
| FDXF | 24.01 | 122.92 |
| FISV | 35.24 | 52.33 |
| FTV | 26.59 | 66.23 |
| GIS | 364.7 | 32.72 |
| IBKR | 20.59 | 77.98 |
| VYLR | 235.65 | 69.86 |

## How to read the record
Events in `days/2026/2026-12-08.ndjson` for these 12 tickers come from wrong prices and must not be counted as calls in
any result. Calls among them (buy, pick, trim and weak-verdict events), which the results code would count:

- trim_in GIS (recorded px 364.7, verdict AVOID_WEAK)

All events in that file for these tickers (not signal rows):

- verdict AZO px=10.49 v=AVOID_SHARIAH s=fail from=AVOID_WEAK
- halal AZO px=10.49 v=AVOID_SHARIAH s=fail from=pass
- trim_out AZO px=10.49 v=AVOID_SHARIAH s=fail from=None
- trim_out BKR px=9.95 v=AVOID_SHARIAH s=fail from=None
- verdict EFX px=31.19 v=AVOID_SHARIAH s=fail from=PASS
- halal EFX px=31.19 v=AVOID_SHARIAH s=fail from=pass
- verdict FTV px=26.59 v=AVOID_SHARIAH s=fail from=PASS
- halal FTV px=26.59 v=AVOID_SHARIAH s=fail from=pass
- trim_out FTV px=26.59 v=AVOID_SHARIAH s=fail from=None
- verdict FDXF px=24.01 v=AVOID_SHARIAH s=fail from=AVOID_WEAK
- halal FDXF px=24.01 v=AVOID_SHARIAH s=fail from=pass
- trim_out FDXF px=24.01 v=AVOID_SHARIAH s=fail from=None
- verdict GIS px=364.7 v=AVOID_WEAK s=pass from=AVOID_SHARIAH
- halal GIS px=364.7 v=AVOID_WEAK s=pass from=fail
- trim_in GIS px=364.7 v=AVOID_WEAK s=pass from=None
- verdict BAX px=8.59 v=AVOID_SHARIAH s=fail from=UNRELIABLE
- halal BAX px=8.59 v=AVOID_SHARIAH s=fail from=review

`days/2026/2026-12-08_2.ndjson` is the corrected version of that day. The results code (lib/records.js followUp) does not
read this file yet; excluding the calls above needs an owner-approved change to that pinned file, which was not made here.
