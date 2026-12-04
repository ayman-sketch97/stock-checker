# Changelog

Dated record of changes that affect what the site tells you. The full history is in the git log; how each change was
checked is in `VALIDATION.md`.

## 2 December 2026: Dip check on stock pages

Display only. It decides nothing and feeds no score, rule or alert. A card on a stock page when the stock is 10% or more under its 12-month high: how far it fell and whether its sector fell too, what dips of that size did across the 800 largest companies since 2015 (study in `studies/dip-recovery-2026-12/`), today's quality and health, and the fair value gap, with a plain label. The study shows buying dips did not beat the S&P 500 in the typical case, and the card says so. Past dips come from today's largest companies, so recovery rates are too high; the card says that too.

## 2 December 2026: Journal: "why it lost" tag

Display only. It decides nothing and feeds no score, rule or alert.

- When you close a trade you can tag why it lost (stop hit as planned, market fell, earnings or news, chased the entry, broke my own rule, sold too early, other). The tag shows on the closed trade and in the CSV export as a last column.

## 2 December 2026: unseen-data labels on the Tested ideas page

Display only. Every label restates a result already in VALIDATION.md or studies/.

- Each idea carries a label saying whether it was tried on years or periods its rules were not written on, and how that went. Only the all-halal-signals result is positive there; the strength-and-market filter and the scanner ranking score did worse. The summary counts ideas that passed an unseen-data test separately from ideas that passed all the tool's bars (none).

## 2 December 2026: two more position-size alerts

Alerts only. Nothing is sold or ordered, and no limit changed.

- A swing position above the 10% swing limit (the one the scanner and Portfolio page already use) now raises the same kind of size alert long-term stocks had.
- A long-term holding whose sector is at or above your sector limit (40% by default, measured on your long-term stocks, from 3 stocks up) now raises a sector alert.

## 2 December 2026: "Tested ideas" page

Display only. Nothing computed on the page and no rule changed.

- A page under Journal listing every idea the tool has tested on past prices (pullback, breakout, range and reversal setups, all halal signals, the strength-and-market filter, the scanner ranking score, five ways to build the long-term list, the Treasury-linked discount rate, and the live swing test), with what was tested, what happened, and why it failed or survived. Every figure is copied from VALIDATION.md or studies/.

## 2 December 2026: scanner: optional "tested mix" filter

Display only. Off by default. No scanner rule, weight or threshold changed.

- A checkbox on the scanner keeps only setups with relative strength 70 or more and hides all setups when the market trend is down. The note beside it states the published backtest result for this mix and that single setups showed no edge.

## 2 December 2026: scanner: same-sector note and Zoya link on the top picks

Display only. No scanner rule, weight or threshold changed.

- Each of the Top 3 picks has an "Open on Zoya" button and, when other ready setups share its sector, a note that they tend to move together. A line above the picks appears when one sector holds 30% or more of tonight's ready setups.

## 1 December 2026: "In plain words" card on the company page

Display only. No score, verdict, formula or threshold changed.

- A short card of past-tense sentences written by fixed rules from the filed figures: sales, net income and profit per share over the last years, years of positive free cash flow, share count, debt against cash, and dividend record. No forecasts and no advice.

## 1 December 2026: terminal look, and the last two accessibility faults

Display only. No score, verdict, formula, threshold, risk limit, Shariah rule or stored record changed. Both same-advice
comparisons (current ledger and empty ledger) report 54 page views, 539 sections, identical word for word.

- The warm cream-and-serif theme of 29 November is replaced by a neutral terminal palette: near-black in dark mode
  instead of warm brown, plain white in light mode instead of cream. One block at the end of the stylesheet, so
  reverting that block restores the warm look exactly.
- Blue is now the colour of things you can press. Green and red are kept for gains and losses only. Before, the brand
  colour and the gain colour were the same green, so a button and a rise looked alike.
- Headings use the font the site actually loads. The warm theme asked for Source Serif, which is not in `fonts/` and is
  never fetched, so every serif heading had been falling back to Georgia on a computer and Times on an iPhone.
- Two accessibility faults are fixed, both "visible text is not part of the accessible name": the RS chip on a company
  page, and the "I own it" button in the Alert Centre. An axe-core scan of all ten pages now reports 0 violations, where
  it reported 2 before.
- Nothing carrying words is below 12px any more, and on a touch screen a ticker link is at least 38px of tappable height.
- Headings and the space between cards are smaller, so more fits on one screen.

## 1 December 2026: dividend bar on the company page

Display only. Nothing that feeds a score or verdict changed.

- A fifth bar for companies that pay a dividend: the yield, and how much of the year's free cash flow the dividend uses (green up to 60%, amber to 90%, red above).

## 1 December 2026: year-on-year change on the company page

Display only. No score, verdict, formula or threshold changed.

- Under the key stats, the latest fiscal year against the year before for sales, net income, free cash flow and profit per share, from the filings
  the page already shows. A line is left out when last year's figure is zero or negative.

## 1 December 2026: swing scanner, tighter maximum stop and a clearer top of the page

- Scanner rules version 1.2 (4 Dec 2026, owner-approved): a setup is left out when earnings fall within 10 weekdays (it was 7). The Technical tab applies the same 10-day block, a 10% stop limit and checks on the daily candles; a stop wider than 10% is never tightened, the setup becomes "no trade". Records logged before this stay exactly as they were and are marked legacy.
- Scanner rules version 1.1: a setup is left out when its stop is more than 10% below the entry (it was 15%). Chosen for a beginner's
  risk, not tuned to results. Tonight's list would have been 156 setups instead of 193. No other rule or weight changed.
- The scanner page now opens on the setups that are ready now, and starts with "Top 3 for tomorrow": entry set, stop within 8%,
  no earnings in 15 days, one per sector. It is a sorted view of the same signals, not a new signal.
- Every row can show a share count that fits the risk limit on the Portfolio page, capped at 10% of the portfolio per swing trade.

## 26 November 2026: price-data safety for the nightly build (proposed, not merged)

Data reliability only. No recommendation, formula, threshold, risk limit, Shariah rule or stored record changed.

- If Nasdaq's daily history fails for a company, the build now tries Yahoo Finance's free chart data for that company only. The series is
  refused unless it has at least 250 bars, is in date order and its latest close is within 25% of the Nasdaq screener price. A company
  served this way names Yahoo Finance as its price source, and the Record page lists it.
- New "Price data" card on the Record page: how many trading days behind the prices are, which companies used the backup source, how many
  backup series were refused, and any price that moved more than 40% since the last published build (a split or a data error).
- A build more than 4 trading days behind the latest close stops before publishing (set STALE_FAIL_DAYS to change it), so the live site
  keeps its last good version and the existing "advice paused" rule applies.
- The last good published prices (the live site's data/screen.json) are the cached comparison; nothing new is stored.
- New tests: test/pricesafety.test.mjs (added to `npm test` and the formulas job).
- Final corrections: the phone tab bar uses 12 px labels again (never smaller than 12 px down to 350 px wide), and the Search page no
  longer repeats the "Today" stack. The daily brief, the market card and "Ideas today" now live on the Dashboard; Search keeps the
  search box and every search feature. No advice, formula or data source changed.

## Visual polish after stage 11 (15 November 2026)

Display only. The Dashboard portfolio card gains a holdings mix bar, green and red gain and loss colours, a larger total tile and a soft tint on each card. No words, figures, rules or storage changed; the same-advice comparison, accessibility scan (0 violations) and every test suite pass.

## 15 November 2026: trust, clarity and accessibility (stage 11, on branch `improve/v1-trust-and-usability`, not merged)

Display and wording only. No recommendation, formula, threshold, risk limit (10% per stock, trim above 15% back to about 10%, 40% per sector),
Shariah rule, storage key or data source changed, and `lib/` is untouched.

- One pause rule everywhere: when the nightly update is two or more trading days late, one "Advice paused" banner shows at the top of every
  page, and every buy, sell, trim, entry and exit line is hidden on every page, including the Dashboard alerts card and the company page.
  The numbers stay readable. The pause rule itself (`staleOf`) is the one that already existed.
- One data stamp: where the numbers come from and the date of the close, worded the same on every page. Prices are end-of-day closes from
  Nasdaq (a company's page names its source if a backup was used); nothing is called live or real-time.
- Loading problems say which of three things happened (you are offline, the file is not on the site, the file is damaged), say how old the last good
  data is, and offer Try again. Nothing is shown rather than old figures.
- Unreliable company data is never drawn as healthy: the score tiles go grey with a note that they are not a rating.
- Your records: a card on the Dashboard shows what is saved on this device, the date of the last backup file (a reminder after 14 days or when none
  exists) and what the browser has promised. The site asks the browser to keep its data once there is something to keep; the answer is shown as
  "accepted" or "not promised", never as a guarantee. An iPhone and iPad note explains Add to Home Screen and says it does not guarantee anything.
  The Journal note no longer says Home Screen apps keep the data.
- A note on the Watchlist, Journal, Portfolio and Portfolio ledger pages explains which record is which. Tab and page names are unchanged.
- Dashboard: each figure and alert appears once. Company page: the Fundamental/Technical switch and a row of section shortcuts sit under the header
  and stay in reach while you scroll.
- Phones: tables that scroll sideways say so and fade at the edge; chips and links meet the 44 px touch size on touch screens.
- Accessibility: the page title follows the page, focus moves to the new page, a skip link works, one main landmark is exposed at a time, sideways-
  scrolling tables can be reached with the keyboard, empty table headers are named, chart bars have a valid role, the chart container no longer
  wraps controls in an image role, and low-contrast chart-signal captions were fixed.
- `npm test` now runs all 11 Node suites (401 tests); `npm run test:pages` runs the six Python page suites.

## 7 November 2026: final validation for Version 1.0 (stage 10, merged and live)

- Fixed a bug that could erase your Portfolio ledger on this browser: opening the Technical tab of a stock saved the trade calculator's
  amount under the same storage name as the ledger. The calculator now has its own. If you recorded ledger entries and later opened a
  Technical tab, check the Portfolio ledger page and restore from your latest backup file if it is empty.
- A ledger that has lost its newest entries can no longer be hidden by adding another one: the Shariah, thesis and Portfolio add forms and
  the backup import now check the saved anchor first and refuse (or, for an import, do not save) until the missing entries are restored
  from a backup file (Journal page, Load a backup).
- Damaged saved data (a bad recent-searches list, a damaged ledger entry, a bad backup record) no longer crashes a page; the record's own
  integrity check reports the damage instead.
- The dividend form says that cash received is entered after tax, and that the tax box is for the record only.
- No recommendation, formula, threshold, Shariah rule or data source changed.

## 7 November 2026: professional redesign and Dashboard (stage 9, merged and live)

- New Dashboard, now the page the site opens on. It keeps three kinds of information apart, each in its own labelled card: your
  holdings (saved on this device), the swing scanner's candidates (paper only until the live record passes its gate, with the
  same labels and order as the scanner page) and system alerts (nightly data checks, your Shariah ledger, and watchlist and
  earnings alerts). A one-line market trend sits above them. It works nothing out of its own: it reads the same data and
  functions as the other pages, and a block with nothing to show says so instead of showing example figures.
- Navigation: a Dashboard tab and a Search tab (the old Stock tab). On phones and tablets the tabs are a bar docked to the
  bottom edge, clear of the home indicator, and no page content is covered. The Swing scanner now sits under the Shortlist, and
  the Shariah ledger, Thesis and Portfolio ledger under Portfolio, each with a strip of links to the pages of its group.
- Every address still works: `?p=dashboard` is new, `?p=stock` and `?t=TICKER` open the Search page as before, and all page ids
  are unchanged.
- Look: tighter corners, one type and spacing scale, numbers that line up in tables and tiles, one focus ring, a 1120 px column on
  desktop (reading pages stay at 820 px; the Shortlist uses two columns), 12 px minimum labels, 44 px touch targets on touch
  screens. Light and dark themes both kept and tested.
- No recommendation, formula, threshold, Shariah rule or data source changed. The same data shows the same advice word for word
  (checked against main on 54 page views, with the ledger current and empty). Stage 1 to 8 libraries are byte-identical.
- New Alert Centre (`?p=alerts`, under the Dashboard tab). It lists, in one place and with a history you can manage: price levels you
  set yourself (custom price alerts), swing scanner setups that have an entry set for the next session (tonight's top five and any
  stock you follow; paper-only wording kept), portfolio risks (the Watchlist's own alerts for what you hold, and the Journal's flags on
  your open real trades: stop reached, trim level, size limit, weaker business, earnings soon) and Shariah warnings (the nightly screen
  for stocks you follow or hold, and your Shariah ledger's own flags). Every alert says when it opened, which price or data it used
  (the close of a day, the delayed last sale with its New York time, or a price you entered) and how old that is. Late or missing data
  pauses a kind of alert without closing the ones already open.
- Notifications: if you turn them on, the browser shows one notification per new alert while the site is open (checked after the
  page loads and each time live prices refresh, about every four minutes). The same unchanged condition is never announced twice:
  a changing number does not make a new alert, a price level re-arms only after the price is 1% back through it, and a condition that
  returns within a day re-opens its earlier alert silently. Turning notifications on does not announce what is already open. There
  is no email, text message, server or paid service; alerts and settings are saved on this device only.
- Alerts are information. Nothing in the Alert Centre places, suggests or changes an order, and no alert is a buy signal. The alert
  rules are one new pure library, `lib/alerts.js` (22 unit tests); the conditions come from functions the site already used
  (`itemAlerts`, the Journal's flags, the Shariah ledger's flags, the scanner file and its Zoya gate), two of which were moved into
  named functions (`journalFlags`, `ledgerAlerts`) so the Journal, the Dashboard and the Alert Centre share one copy.
- Fix found by the first CI run: the "Dashboard" tab label could be cut off on a 360 to 390 px screen when the site's own Inter font
  was not loaded and a wider system font was used instead. The page tests now serve the font as the real site does, and the label is
  a little tighter on screens under 380 px.

## 7 November 2026: swing scanner, strategy filter and weekly chart (stage 8, merged into main and live on 7 November 2026, Abu Dhabi time)

- New Swing scanner page: setups that could play out over days to weeks (pullback, breakout, reversal and momentum) taken
  from the nightly chart analysis, checked against data gates (fresh price, enough history, price and trading volume,
  daily range, a complete entry, stop and target, a readable earnings calendar and no earnings within 7 weekdays) and
  ranked by a fixed 11-check, 100-point evidence checklist. Each row says why it is listed, what is missing and what
  would make it wrong. The ranking never uses a predicted or past return.
- The rules and weights were committed before the scanner ran on any real data and have not been changed since. They are
  listed in `VALIDATION.md`, section 24.
- Every scanner idea is a paper trade until the existing live record passes its gate. A stock that passes the automated
  Shariah screen is still not approved until a current Zoya check is in the Shariah ledger; one that fails it is hidden.
- The Shortlist has a strategy filter (long-term, position, swing). The chart has a Daily/Weekly switch and Bollinger
  Bands. "Track on Watchlist" follows a scanner idea on paper from end-of-day prices, in R before costs, and the
  Technical tab links to the Stage 7 swing report.
- Prices are labelled as end-of-day or delayed, never live: a few sentences and labels changed word for word (listed in
  `VALIDATION.md`, section 24), and `lib/intel.js` now says "delayed last-sale price" instead of "delayed live price".
- Two status labels were renamed so they cannot be mistaken for real-time prices: "Buy signal live" is now "Buy signal
  active" and "Live swing setups" is now "Swing setup candidates". Wording only.
- No recommendation, policy, Shariah calculation or Portfolio advice changed. The same data shows the same advice word for
  word apart from those labels. No new data provider; the nightly build adds `data/scanner.json` and `data/tech-ext/`.

## 7 November 2026: investment reports on the company page (stage 7, merged into main and live on 7 November 2026, Abu Dhabi time)

- Every company page now has an Investment report card with three strategies: long-term investing (1 to 5 years or
  more), position investing (weeks to months) and swing trading (days to weeks). Position investing is not the existing
  Medium term (1 to 3 years). Opening a report writes nothing.
- A report separates what is sourced (with its source and date), what is calculated and what is not available. It never
  invents a catalyst: where no reliable catalyst information exists it says so, and the only dated event it shows is
  the results date the data already holds.
- A report withholds its call when critical data is missing, late or unreliable, and lists every blocker (for example a
  price or screen that is late, a missing health record, insufficient data quality, statements older than 270 days, a
  failed record check, or no chart for the two shorter strategies). When it gives a call, the call follows the rules the
  Portfolio advice already uses; nothing was added or changed there. A page test checks that the report and the Portfolio
  advice agree in five owner situations.
- Position investing reuses the short-hold rules and is marked unvalidated. Swing trading is a paper buy until the
  existing performance gate passes.
- "Save this call as a decision" shows a preview first and then adds a Stage 5 decision entry. "Draft a thesis from this
  report" produces a clearly labelled tool-written draft; nothing is saved until you edit it, tick the confirmation and
  save. The original thesis and every earlier version stay as they are.
- The report says which record it used for exposure and size (Portfolio page and Watchlist holdings, not the Stage 6
  ledger) and that it is not a complete portfolio-risk picture.
- Nothing that advises changed: Portfolio advice, recommendations, policies and calculations are as before, and the same
  data shows the same advice word for word apart from the new card. The nightly archive is deferred to Stage 7b; the
  records branch and the public pick list were not touched. How it was checked and the limits are in `VALIDATION.md`,
  section 23.

## 7 November 2026: a ledger for your cash, trades, dividends and fees (stage 6)

- A new Portfolio ledger page records the money you put in and take out, your buys and sells, dividends, fees, and
  positions you already held. From that record alone it works out what you hold, the average cost of each position
  (buying fees included), the cash left, your realized profit from sales, your unrealized profit, dividends, fees and
  your total gain. A stock with no price is valued at what it cost, marked, and the total gain is withheld until every
  position has a price.
- It shows each position and each sector against your own limits (one stock up to 10% and trimmed back from 15%, one
  sector up to 40% of your long-term stocks, orders of at least $100, or whatever limits you saved). Before you record a
  buy it shows which rules the buy would break, including the Shariah ledger's answer. A buy that breaks a rule is
  recorded only after you confirm you did it anyway, and the rule check is saved with it. Selling shares you did not
  hold, or spending cash you did not record (borrowing), is refused.
- The record cannot be changed quietly: entries are never edited or removed, each carries the hash of the one before it,
  and a mistake is voided by a new entry that keeps the old one visible. The page compares the ledger with "Your
  portfolio now" and offers to start the ledger from the holdings already there.
- A value line is saved for each price date (only from a full valuation, never rewritten after its date), with a chart.
  The ledger and its history are in the backup file, and a backup from before this change still loads.
- Nothing that advises changed. Every verdict, signal, valuation formula, recommendation, risk limit, Shariah gate and
  permanent record is as before: the advice on the Portfolio page still reads the holdings entered there, and the same
  data shows the same advice word for word, apart from the new "Portfolio ledger" card.
- The ledger and "Your portfolio now" stay two separate records: the first records and measures, the second feeds the
  advice. Both places say so, their totals are never added together, and shares held in both are counted once.
- Limits: the ledger and the Portfolio page's holdings are two records you keep in step (the page shows where they
  differ); dividends and fees are what you type; average cost only, no tax lots, no splits or other corporate actions;
  all in US dollars; the value history starts on the first day it is saved. How it was checked and the full list of
  limits are in `VALIDATION.md`, section 22.

## 7 November 2026: why you own each stock, and a saved record of each call (stage 5, merged into main and live on 7 November 2026, Abu Dhabi time)

- A new Thesis page records, for any stock you own or consider, your reason, the case, the catalysts you expect, the
  risks, and the conditions that would prove you wrong, with the price and the data of the day it was written. Holdings
  with no thesis are listed on the Portfolio page.
- A change of mind is a new version with its reason. The original and every earlier version stay exactly as written, and
  the page shows what changed. A mistake is struck through, never removed, and an edited or removed entry is detected
  (the same tamper-evident chain as the Shariah ledger).
- A "Decision report" on the Portfolio page and on a company page explains a buy, hold, trim or sell call: the page's own
  reasons word for word, the fundamental, valuation, chart, risk and Shariah data of the day, and your thesis, with each
  condition you wrote marked met, not met or for you to judge. Press Save to keep the call and its evidence for judging
  it later. Decisions can only be saved for today.
- It records and explains only. No call, verdict, valuation, limit or Shariah check changed: the same-advice comparison
  against the current site is identical apart from the two new cards. It lives on this device and in the backup file.

## 6 November 2026: a Shariah compliance ledger that gates new buys (stage 4, merged into main and live on 6 November 2026)

- A new Shariah page records, for each stock you hold, what Zoya shows: the status, the date you checked it, the source
  and your evidence. It reminds you to recheck every 90 days, flags a stock that is missing, stale or unclear, and keeps
  a permanent, append-only history: entries are never edited or deleted, a mistake is struck through by a correction,
  and an edited or removed entry is detected.
- New buys are gated. A stock can be suggested for a new buy only when its newest ledger record is from Zoya, says
  compliant and is 90 days old or less. A missing, stale, uncertain, non-Zoya or not-compliant record blocks the buy and
  the page says why. The gate never sells and never decides compliance itself. Stock money the gate keeps out of
  stocks is shown on the monthly plan as cash held back, with the reason and the need for a current, verified Zoya
  compliant record. It is never moved to the index fund, a sukuk fund or anything else, and the 70/30 target does not
  change. When the record is entered, the normal plan returns.
- The 90-day exit countdown starts only when a stock that was compliant on Zoya is confirmed non-compliant, from the
  status-change date you enter. Missing, stale or uncertain data starts nothing and sells nothing.
- Purification is switched off. The earlier estimate and the calculator are removed; the page says purification waits for
  a method confirmed by a qualified Shariah scholar. You can still record an amount a scholar gave you; it is stored,
  never calculated.
- Valuation, recommendations, risk limits and the performance method did not change (VALIDATION.md, section 20).

## 6 November 2026: a data-problem warning on every advice page, and a way back for every deployment

- Every page that shows investment advice now carries a warning when the nightly health check has a failed item. It
  names which checks failed and what each can mean for the advice: price history unavailable (charts, swing signals and
  chart checks are missing or a day old), companies missing (a company may show yesterday's analysis), the track
  record not trusted, or another data problem. Prices that are late and prices that are merely not late are told
  apart. The Record page keeps its own full card. The warning is display only: no calculation, signal, risk limit or
  pause rule changed, and advice is not paused by it.
- Deployment: a verified copy of the version that is live is required before anything replaces it, and if it cannot be
  verified nothing is deployed. Every run is written to a permanent, append-only deployment log (the `deploy-log`
  branch) that says separately whether the night's recommendations were recorded and whether they were deployed.
  Nothing about the advice, the recommendation records or the performance method changed (VALIDATION.md, section 19).

## 6 November 2026: how sure each result is, with calls that overlap (stage 6)

- A kind of call now passes only if its lead over random halal stocks is unlikely to be chance even with all six kinds
  tested together (a one-sided test at 2.5% with a Holm correction, so 0.42% for the strictest), from a test that
  allows at once for calls made close together and for the same company called again and again. It also still needs
  no more wrong calls than random halal stocks. A 90% interval wholly on the bad side puts it under review, as a
  warning only. Before, a 90% interval decided.
- Checked by simulation before release: with no skill at all, the test passes a kind by chance in at most 1.7% of
  records; the resampling first approved did in 10% to 46%, so it was replaced before going live (PREREGISTERED.md,
  section 7.3.3). The cost: a real edge takes years to show, so most kinds will read "undecided" for a long time.
- A result needs calls made in at least 24 different months, and the page shows how many separate 12-month periods
  they cover. The 1 and 3-month columns are early reads, never a test of skill; the 12-month column shows each kind's
  tested verdict.
- The previous method (a 90% interval over the days of the calls) is still worked out and shown beside each verdict,
  for comparison only.
- One switch for dividends, off: prices only for the calls, random halal stocks and the S&P 500 alike, never mixed.
- The companies the 10-year test cannot see are described neutrally: the 44% gap, how it can affect the picks and
  random halal stocks differently, and that its direction and size cannot be measured with free data. The swing test
  says the same of its own gap. The 10-year test's 59 five-year periods are said to overlap (about two independent
  spans).
- The Treasury-linked discount rate study is closed: it failed all six conditions, the fixed 8%, 9% and 10% stay, and
  the study is kept in `studies/rate-study-2026-11/`.
- Rules: PREREGISTERED.md, sections 7.3 to 7.3.3 and 8.1, all written before any result. Record and display only: no
  advice, valuation, buy zone, sell decision or risk limit changes (checked: VALIDATION.md, section 18).

## 3 November 2026: calls measured to the end, and the missing companies disclosed (stage 6)

- Each kind of call (buy zone, long-term pick, medium-term pick, hold, sell, trim) is now shown after 12 months with
  its actual return, the S&P 500's, random halal stocks', how often it was wrong next to the random share, and pass,
  fail or undecided. Shown from 30 calls that have had their 12 months; provisional until 100. Rules fixed first in
  PREREGISTERED.md, section 7.2, before any result.
- The permanent record keeps its own nightly prices of every company in a call or a yardstick, so a company that is
  taken over, delisted or goes bankrupt is still followed to its last price. A call with no prices counts as wrong,
  never as a success. Dividends are not included yet: no free source gives them reliably, so the calls and the S&P
  500 are both measured on prices only, and the page says so.
- The 10-year test now says which companies it cannot see: of the companies large enough to hold in 2016, 44% are
  missing (34% have disappeared), because free price sources drop them. Measured from SEC filings.
- Record and display only: no advice changes.

## 3 November 2026: every result next to random halal stocks (stage 6)

- Each figure on the Record page now sits next to the same figure for every halal-pass company on the same days, with
  a verdict: better than random, worse, or no better so far (from a 90% interval; no verdict from calls on fewer than
  5 days). Written down first in PREREGISTERED.md, section 7.1, at your request.
- New: how often each kind of call went wrong over 12 months (a buy, pick or hold that trailed the S&P 500 by more
  than 10 points; a sell or trim whose stock beat it by more than 10), shown from 30 matured calls next to the random
  rate. Until then the page counts the calls that have had their 12 months.
- Display only: no advice changes.

## 3 November 2026: the record starts the hold calls (stage 6)

- From the next nightly run the record adds the call PREREGISTERED.md, section 7 asked for (measure 4, sales
  avoided): when a stock is 20% below the price of its first buy call while its verdict stays sound and it does not
  fail the halal screen, the rule says hold, not sell, and the record follows whether holding beat the S&P 500. The
  Record page shows these calls in their own row.
- The fall is measured on split-adjusted closes, so a stock split is not taken for a fall. Buy calls already in the
  record count from their own prices. Record files from now on carry version 2.
- Record only: no advice changes.

## 3 November 2026: system health on the Record page (stage 6)

- The nightly run now reports what it could and could not do: companies analysed and any failed downloads, price
  histories, verdicts withheld, the halal screen's counts, earnings dates, the S&P 500 data, the 10-year test (and
  whether it ran with your approved rules) and the permanent record.
- The Record page shows it first, together with how late today's prices are and whether last night's record reached
  GitHub, so a problem is visible before you read any result.
- Display only: it changes no advice. Late data already pauses advice on its own, and a run that analyses under 80% of
  the companies is not published.
- Corrected the same evening: the first night counted every company on the earnings calendar (3,255, more than the
  2,013 the site follows); it now counts only the companies analysed. The halal line now also shows the companies the
  tool cannot screen, so its four numbers add up to the companies analysed.

## 3 November 2026: the position-size rules made exact, your split next to the evidence, holdings by hand

- No buy may take a stock above 10% of everything you own. Before, a stock at 9.9% could still get a full month's buy
  and end well above 10%. The monthly plan caps each buy and sends what is left to the next stock or to the fund.
- A stock above 15% is trimmed back to 10% whatever the number of stocks (before, only from 10 stocks), with the amount
  to sell, on the Portfolio page, in the daily brief and on the Watchlist. The Watchlist's own portfolio check now
  uses the same limits. The Shortlist marks buy candidates your limits block. Orders under $100 are skipped.
- The Portfolio page shows your split (70% stocks, your choice) next to what the 10-year test supports (50%) and
  explains the gap; it no longer invites you to hand your split to the test. The Record page says the evidence is not
  your plan and names the rule set behind each number, with the original rules kept apart.
- Record a stock you own from its page ("I own it") or on the Portfolio page: shares, average cost and the date you
  bought it. Nothing is read from a broker.
- A halal fail now says your rule everywhere: sell within 90 days if Zoya confirms it.
- The 10-year test runs the same rules (`lib/policy.js`, identical in the page). The split the evidence supports is
  unchanged (half in stocks); details in `VALIDATION.md`, section 10.

## 3 November 2026: a stray "null" removed from "What to do now"

- Since stage 1 this morning, every company page printed the word "null" under "What to do now" whenever the data was
  up to date. The same slip could print it on the Record page and in the Technical tab's help; both are fixed.
- Without chart data, "What to do now" now shows the date of the closing price (it was blank) and can show the live
  price; before, it read "close on 2" as the date and hid live prices.
- The page tests now fail whenever a missing value would be printed as text, on every page they open.

## 3 November 2026: a premium look

- A soft aurora and dot grid behind every page, cards with a gradient edge, a glass navigation bar with a lit pill
  for the current page, and buttons with a sheen.
- A company now opens on a quote card: the price, its change, the last six months as a line and the 52-week range.
- Quality, growth and the balance sheet are shown as score rings; valuation and the halal screen as badges.
- List rows carry a thin stripe in the colour of the verdict, page titles the brand's gradient bar.
- Things rise into place when a page opens and the rings fill once. All motion is off when the phone asks for less
  motion, and every colour still comes from the light and dark themes.

## 3 November 2026: the Portfolio plan judged on many five-year periods (stage 6, part 1)

- One ten-year path depends on which stocks happened to be bought first. The 10-year test now also runs the plan over
  59 overlapping five-year periods, one starting each month, against random picks and the S&P 500, with pass marks
  written down before the run (`PREREGISTERED.md`, section 5).
- The long-term plan beat random picks in 64% of the periods and the S&P 500 in 68%; the medium-term plan in 92% and
  93%. The split if you let the test decide moves from 20% in stocks (one path) to 50%.
- The Record page shows the periods next to the single path, and how the ideas did 2 and 3 years later.

## 3 November 2026: the permanent record counts each call from the first close after it was published

- The first file of the record is dated 30 October (the latest closes the data had) but was published on the evening
  of 2 November. Its calls now count from 3 November's close; before, they were credited with 2 November's, which had
  already happened. The record's files are unchanged: only how results are worked out from them.
- On the first days, the Record page no longer shows an empty table of new calls.
- "Business weakened: sell" now counts only a move to "avoid" from a verdict that judged the business sound. A move
  from "not halal" to "avoid" only reveals a verdict that was hidden, and was being counted as a new sell call.

## 3 November 2026: stage 2 of the robo-advisor plan (the permanent record)

- Every night the tool's calls (verdict changes, halal status changes, buy-zone and trim-zone entries, the Portfolio
  page's picks, swing signals) are added to the `records` branch. Files are only ever added; each carries the
  fingerprint of the one before, and the save step refuses any change to an old file.
- The Record page shows how the calls did after 1, 3, 6 and 12 months against the S&P 500, and whether every file
  still matches its fingerprint. Fixed before the first call: a night of missing data is not a new call, a repeat of
  the same call within 30 days counts once, companies that fall below the size cut-off are still priced, and calls
  that can no longer be priced are shown as left out rather than dropped quietly.
- The Journal keeps what the tool said on the day you log a trade, and your results show trades with the tool and
  against it.

## 3 November 2026: stage 1 of the robo-advisor plan (safety)

From the audit of 3 November (the "Stock Checker audit and robo-advisor plan" document). Limits approved by the owner
the same day.

- One risk check (`buyCheck` in `index.html`) now decides every buy suggestion on every page: the stock page, the daily
  brief, the Watchlist alerts, the Portfolio page advice, the monthly plan and the stock ideas.
- A buy needs a clear halal "pass". A stock under "review" is never suggested and gets no new money; the Portfolio page
  says "Check halal" instead of "Passes the halal screen".
- Your limits: no new buys in a stock already 10% of the portfolio, or in a sector already 40% of your stocks; trim a
  stock above 15% back to about 10% once you hold enough stocks; 0.5% of the portfolio at risk per swing trade (was
  1%). Editable on the Portfolio page ("Your limits").
- When the nightly update is two or more trading days late, every action is paused (brief, advice, monthly plan, stock
  page); the numbers stay readable.
- A holding with unreliable data, or a bank or insurer, is marked "Review" instead of "Passes".
- The 10-year test uses the same rules (`POLICY` in `lib/ltstats.js`) and keeps the old rules' result for comparison
  (`PREREGISTERED.md`, section 4).
- Re-run of the 10-year test with these rules (same data as 27 October): the long-term picks returned 9.3% a year
  (11.7% before the limits), against 13.9% for the S&P 500 and 13.1% for random picks under the same rules. By the
  pre-registered rule, "let the test decide" now suggests 20% stocks and 80% fund (it was half and half). Most of the
  drop comes from the 40% sector limit; the 10% limit on new buys alone raised the result. Details in `VALIDATION.md`,
  section 9. The Record page shows the result before and after the limits.

## Near-live quote line (display only)
- Company header shows an extra labelled line from a Finnhub free-tier relay (Cloudflare Worker, `relay/worker.js`). Labels: "Real-time, Finnhub" when the market is open and the last trade is under 2 min old, otherwise the age; "US market closed (holiday)" plus the date when closed; hidden if the relay is unreachable.
- It never feeds scoring, signals, zones or the existing delayed Nasdaq quotes. Free tier: 60 calls/min, US stocks only; the relay caps itself at 50 calls/min and caches 30 s.

## Wording and labels only (no score, threshold or Record-number change)
- How-it-works text now shows the live swing risk limit (0.5% by default) instead of a fixed 1%.
- Footer and data note separate end-of-day closes (analysis, signals) from delayed and display-only quotes.
- Scores with metrics that could not be calculated say how many points are estimated and which metrics.
- Record page: a key separating historical simulation, live paper signals, independent verification and real money; a note under the portfolio replay that it still uses 1% per trade, not the user's 0.5% limit.

## Estimated-points data-quality limit (method 1.6)
- Data quality now lists a limit when 15+ score points are estimated. Scores and verdict codes are unchanged; rescaling was tested and rejected (see VALIDATION.md).

## Record replay at 0.5% risk
- Portfolio replay on the Record page now uses 0.5% of the account per trade (was 1%), matching the owner's swing risk limit. Per-trade results are unchanged; replay growth and worst fall will differ. See VALIDATION.md.

## Reversal plan (information only)
- New card on the Technical tab: a stock that has gone at least 20% below its 252-day high with a bullish reversal bar; quality from the checker's own numbers (unknown is never a pass); a plan that splits a capped position (5% default, never above the portfolio's own buy cap) into a first buy and two adds at -10% and -20% (or support within 4%), average cost, a +25% target to sell half, and a 3 x ATR trail for the rest. No stop loss is shown. Shariah fail shows no plan; the Shariah note says preliminary only. The evidence note is always visible: no proven edge. Settings are adjustable and marked as unconfirmed defaults. Not part of any score or signal.
- Not included: the spec's 3-year uptrend test (the site stores about one year of daily prices).
