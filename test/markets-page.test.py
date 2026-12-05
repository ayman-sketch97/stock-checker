# Page tests for the Markets tab (new page, display only): the tab exists, sections are closed by default, only the next 14 days of events show,
# UAE time is first with the New York time underneath, forecasts always say not available, a missing or unreadable source says so and the rest
# of the page still shows, and nothing on the page tells the reader to buy or sell. Run: python3 test/markets-page.test.py
import asyncio, datetime as dt, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
_src = open(os.path.join(HERE, 'scanner-page.test.py'), encoding='utf-8').read().split('async def main', 1)[0]
_ns = {'__file__': os.path.join(HERE, 'scanner-page.test.py')}
exec(compile(_src, 'scanner-page-helpers', 'exec'), _ns)
from playwright.async_api import async_playwright
serve, page_with, weekday_back = _ns['serve'], _ns['page_with'], _ns['weekday_back']
failures = []


def check(cond, msg):
    print(('ok   ' if cond else 'FAIL ') + msg)
    if not cond:
        failures.append(msg)


def ev(i, name, days, hour_utc=13):
    d = dt.datetime.now(dt.timezone.utc).replace(hour=hour_utc, minute=30, second=0, microsecond=0) + dt.timedelta(days=days)
    return {'id': i, 'kind': 'cpi', 'name': name, 'agency': 'BLS', 'status': 'scheduled', 'date': d.date().isoformat(), 'utc': d.isoformat().replace('+00:00', 'Z'),
            'uae': {'date': 'Thu 10 Dec', 'time': '5:30 PM', 'iso': d.date().isoformat()}, 'us': {'date': 'Thu 10 Dec', 'time': '8:30 AM', 'zone': 'EST'},
            'timeNote': None, 'sourceUrl': 'https://www.bls.gov/schedule/2026/12_sched.htm', 'retrieved': '2026-12-05', 'forecast': None}


def reading(i, name, ok=True):
    base = {'id': i, 'name': name, 'unit': 'percent', 'explain': 'Plain words.', 'agency': 'BLS', 'sched': 'cpi', 'forecast': None, 'sourceUrl': 'https://www.bls.gov/developers/'}
    if not ok:
        return {**base, 'status': 'unavailable', 'reason': 'The BLS did not return a readable value for this series.', 'latest': None, 'previous': None}
    return {**base, 'status': 'confirmed', 'latest': {'period': 'October 2026', 'text': '+0.3% on the month, +3.1% on the year', 'preliminary': False},
            'previous': {'period': 'September 2026', 'text': '+0.2% on the month, +3.0% on the year'}, 'next': None}


def markets(yields_ok=True):
    pts = [{'label': l, 'years': y, 'y': v, 'prev': v} for l, y, v in [('3 Mo', 0.25, 4.3), ('2 Yr', 2, 4.8), ('10 Yr', 10, 5.0), ('30 Yr', 30, 5.2)]]
    hist = [{'d': f'2026-01-{i + 1:02d}', 'y2': 4.8, 'y10': 5.0, 's': 0.2 + i / 100, 'c': 15 + i} for i in range(28)]
    return {
        'v': 1, 'builtAt': '2026-12-05T08:00:00Z',
        'events': {'status': 'scheduled', 'list': [ev('near', 'Consumer Price Index, November 2026', 3), ev('far', 'Far away release', 40)], 'coverage': {'BLS': {'through': '2027-01-14', 'sourceUrl': 'u', 'retrieved': '2026-12-05'}}, 'note': 'n'},
        'readings': {'status': 'confirmed', 'source': 'US Bureau of Labor Statistics', 'sourceUrl': 'https://www.bls.gov/developers/', 'rights': 'US government data, public domain', 'list': [reading('cpi', 'Consumer prices (CPI)'), reading('corecpi', 'Core CPI (without food and energy)', False)]},
        'yields': ({'status': 'confirmed', 'asOf': '2026-12-03', 'prevAsOf': '2026-12-02', 'points': pts, 'spread10y2y': 0.2, 'prevSpread': 0.21, 'shape': 'Short-term and longer-term rates are close (a flat curve).', 'history': hist, 'source': 'US Treasury, daily par yield curve', 'sourceUrl': 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates', 'rights': 'US government data, public domain'}
                   if yields_ok else {'status': 'unavailable', 'reason': 'HTTP 503'}),
        'vix': {'status': 'confirmed', 'asOf': '2026-12-04', 'last': 21.67, 'prev': 18.46, 'prevAsOf': '2026-12-03', 'high1y': 35.89, 'low1y': 13.47, 'pctOfYearBelow': 0.84, 'level': 'high (nervous)', 'history': hist, 'source': 'Cboe Global Markets, VIX daily history', 'sourceUrl': 'https://www.cboe.com/', 'rights': 'Cboe terms apply: licence check needed before this product is sold'},
        'pending': [{'id': 'gdp', 'name': 'GDP growth', 'reason': 'Needs a free BEA key (not set up yet). Shown as not available until then.'}, {'id': 'pce', 'name': 'PCE inflation', 'reason': 'Needs a free BEA key (not set up yet). Shown as not available until then.'}],
    }


async def open_markets(ctx, base, fresh, data):
    extra = {'data/markets.json': data} if data is not None else {}
    pg, errs = await page_with(ctx, base, fresh, None, '&p=markets', extra=extra, cx_closed=True)
    await pg.wait_for_timeout(1500)
    return pg, errs


async def main():
    httpd, tmp = serve()
    base = f'http://127.0.0.1:{httpd.server_address[1]}/'
    fresh = weekday_back(1)
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width': 390, 'height': 844})

        pg, errs = await open_markets(ctx, base, fresh, markets())
        check(await pg.locator('#nav button[data-page="markets"]').count() == 1, 'the Markets tab is in the navigation')
        check(await pg.locator('#nav button').count() == 6, 'six tabs in the navigation, the existing five kept')
        check(await pg.title() == 'Markets · Stock Checker', f'page title: {await pg.title()!r}')
        cards = pg.locator('#page-markets section.cx-card')
        check(await cards.count() == 8, f'eight sections (the six from phase 1 plus the approved briefing and regime views): {await cards.count()}')
        check(await pg.locator('#page-markets .cx-btn[aria-expanded="true"]').count() == 0, 'every section is closed by default')
        await pg.click('#page-markets .cx-all')
        await pg.wait_for_timeout(300)
        txt = await pg.inner_text('#page-markets')
        check('Consumer Price Index, November 2026' in txt and 'Far away release' not in txt, 'only events inside the next 14 days show')
        check('5:30 PM UAE' in txt and '8:30 AM EST (New York)' in txt and txt.index('5:30 PM UAE') < txt.index('8:30 AM EST'), 'UAE time first, New York time underneath')
        check(await pg.locator('#page-markets a[href="https://www.bls.gov/schedule/2026/12_sched.htm"]').count() >= 1, 'the event links to its official source')
        check(txt.count('Forecast: Not available') >= 2, f'forecast says not available on every event and reading: {txt.count("Forecast: Not available")}')
        check(not re.search(r'Forecast: (?!Not available)', txt), 'no forecast figure anywhere')
        check('Core CPI (without food and energy)' in txt and 'Not available. The BLS did not return' in txt, 'a reading the source did not return says so')
        check('GDP growth' in txt and 'Needs a free BEA key' in txt, 'GDP and PCE say why they are missing')
        check('Official, may be revised' in txt or 'Published figure' in txt, 'readings are labelled as published figures')
        check('Needs licence before selling' in txt, 'sources without commercial rights are flagged')
        check(re.search(r'VIX is 21\.67', txt) and 'Source: Cboe' in txt and 'Source: US Treasury' in txt, 'VIX and yields name their source')
        body = txt.split('Markets data built', 1)[1]
        check(not re.search(r'(?i)\b(you should|buy now|sell now|strong buy|recommend)\b', body), 'nothing on the page tells the reader to buy or sell')
        check(await pg.locator('#page-markets svg.mk-line').count() == 3, f'three charts drawn: {await pg.locator("#page-markets svg.mk-line").count()}')
        check('The next two weeks in plain words' in txt, 'the briefing view is on the page')
        check('1 official event in the next 14 days: 1 official data release.' in txt, f'briefing counts the window events by kind: {[l for l in txt.splitlines() if "official event" in l]}')
        check('Next up: Consumer Price Index, November 2026' in txt, 'briefing names the next event')
        check('Latest official readings: Consumer prices +0.3%' in txt, 'briefing recaps the latest readings')
        check('What kind of market this is' in txt and 'It describes; it does not predict, and it is not advice.' in txt, 'the regime view is on the page with its no-advice line')
        check('VIX is 21.67, which is high (nervous).' in txt, 'regime nerves row comes from the VIX block')
        check('Short-term and longer-term rates are close (a flat curve).' in txt, 'regime rates row comes from the Treasury block')
        ov = await pg.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
        check(ov <= 1, f'no sideways scroll at 390px: {ov}')
        check(not errs, f'no page errors {errs[:2]}')
        await pg.close()

        pg, errs = await open_markets(ctx, base, fresh, markets(yields_ok=False))
        await pg.click('#page-markets .cx-all')
        txt = await pg.inner_text('#page-markets')
        check('Treasury yields is not available right now. HTTP 503' in txt, 'a failed yields block says so with the reason')
        check('VIX is 21.67' in txt and 'Consumer Price Index, November 2026' in txt, 'the other blocks still show')
        check(not errs, f'no page errors with a failed block {errs[:2]}')
        await pg.close()

        pg, errs = await open_markets(ctx, base, fresh, None)
        txt = await pg.inner_text('#page-markets')
        check('Could not load the Markets data' in txt or 'markets.json' in txt, f'a missing data file says so: {txt[:120]!r}')
        check(not errs, f'no page errors with the file missing {errs[:2]}')
        await pg.close()

        # existing pages still open and the old tabs still work
        pg, errs = await page_with(ctx, base, fresh, None, '&p=dashboard')
        await pg.click('#nav button[data-page="advisor"]')
        await pg.wait_for_timeout(400)
        check(await pg.evaluate("document.getElementById('page-advisor').hidden === false && document.getElementById('page-markets').hidden === true"), 'other tabs still open, and Markets hides')
        await pg.close()
        await b.close()
    httpd.shutdown()
    print()
    print(f'{len(failures)} failure(s)' if failures else 'all Markets page checks passed')
    sys.exit(1 if failures else 0)

asyncio.run(main())
