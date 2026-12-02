# Dip recovery study: rules written before any result was computed (2 December 2026)

Question: after a large US stock falls well below its 52-week high, what usually happens next, and does it matter whether
the whole market fell too? Purpose: the numbers shown on the "Dip check" card. Descriptive only. Nothing here is a trading
rule, a score input or a signal, and nothing in the scanner, scoring or Shariah rules changes.

Data: free Yahoo daily adjusted closes, 2014 to 1 Dec 2026, for the 800 largest US companies in data/screen.json (by market
cap today) and SPY. Same universe and source as studies/screener-validation-2026-11.

Event: the first day a stock's adjusted close is at or below 15% under its highest close of the previous 252 trading days,
with no event for that stock in the previous 60 trading days. Events need 252 days of earlier history and 250 days of later
history (so every event can be followed for a year).

Depth groups (drop from the 252-day high on the event day): 15 to 25%, 25 to 40%, over 40%. The event day lands near the
group's lower edge by construction, so groups are by the depth when first flagged.

Market context on the event day: "market also weak" when SPY is at least 8% under its own 252-day high, else "stock-specific".

Measured after each event (trading days): 
- return over 60, 120 and 250 days, minus SPY over the same days;
- extra fall: the worst close in the next 120 days versus the event-day close;
- recovered: share of events that closed back at the old 252-day high within 250 days.

Report per depth group and market context: number of events, number of different stocks, median of each measure, share of
events with a positive 120-day return over SPY, share recovered. No result is dropped. Events from the same stock and the
same month overlap in time, so counts overstate independent evidence: report distinct stocks and distinct event months.

Known bias, stated before looking: the universe is today's 800 largest companies, so firms that fell and never recovered
(and shrank or delisted) are missing. Recovery rates are therefore too high. The card says so.
