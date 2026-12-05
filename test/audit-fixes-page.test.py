# Page test: audit fixes of 4 Dec. A Buy needs the price at or below the buy price; a fair value under 25% or over 250% of the price gives
# no Buy or Avoid; the Home and Shortlist swing signals need a stop within 10%; open alerts are never hidden; the ladder labels do not overlap.
# All figures here are test-only. Run: python3 test/audit-fixes-page.test.py
import asyncio, os, json, sys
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


def screen_with(price_date, edits):
    s = json.load(open(os.path.join(HERE, 'fixtures', 'screen.json')))
    s['priceDate'] = price_date
    F = {k: i for i, k in enumerate(s['fields'])}
    for row in s['rows']:
        for k, v in edits.get(row[0], {}).items():
            row[F[k]] = v
    return s


async def main():
    httpd, tmp = serve()
    base = f'http://127.0.0.1:{httpd.server_address[1]}/'
    fresh = weekday_back(1)
    edits = {
        # BUY but 14% above its buy price: must show Watch
        'AAPL': {'verdict': 'BUY', 'price': 342, 'fair': 400, 'buyBelow': 300, 'status': 'active', 'setup': 'pullback', 'riskPct': 0.162, 'rs': 90, 'entry': 343, 'stop': 287, 't1': 380},
        # BUY with a fair value of 18% of the price: no verdict
        'MSFT': {'verdict': 'BUY', 'price': 539.44, 'fair': 100, 'buyBelow': 600, 'status': 'active', 'setup': 'pullback', 'riskPct': 0.05, 'earnings': '2027-03-01', 'rs': 90, 'entry': 540, 'stop': 513, 't1': 600},
        # BUY at its buy price: stays Buy
        'KO': {'verdict': 'BUY', 'price': 92, 'fair': 120, 'buyBelow': 100},
    }
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width': 430, 'height': 1000})
        scr = screen_with(fresh, edits)
        pg, errs = await page_with(ctx, base, fresh, {}, '&p=shortlist', extra={'data/screen.json': scr})
        await pg.click('#page-shortlist .strategies button:has-text("All strategies")')
        await pg.wait_for_timeout(800)
        txt = await pg.inner_text('#page-shortlist')
        check('1 company' in txt and 'Coca Cola' in txt, 'Quality on sale lists only the stock at or below its buy price')
        check('Apple' not in txt and 'Microsoft' not in txt, 'a Buy above its buy price (Watch) and a stock with a fair value far from its price are not listed as buy candidates')
        await pg.click('#page-shortlist .strategies button:has-text("Swing trading")')
        await pg.wait_for_timeout(600)
        await pg.click('#page-shortlist .presets button:has-text("Swing signals")')
        await pg.wait_for_timeout(600)
        sig = await pg.inner_text('#page-shortlist')

        check('Apple' not in sig, 'a swing signal with a 16.2% stop is not listed')
        check('Microsoft' in sig, 'a swing signal with a 5% stop is listed')
        await pg.close()
        # company page: Buy above the buy price shows Watch; a far-off fair value shows no verdict; the ladder labels do not overlap
        stk = json.load(open(os.path.join(HERE, 'fixtures', 'stock-ok.json')))
        def variant(price, fair, buy):
            d = json.loads(json.dumps(stk))
            d['price'] = price
            d['verdict']['code'] = 'BUY'; d['verdict']['title'] = 'Buy candidate'
            d['fairValue'].update({'base': fair, 'bull': fair * 1.3, 'bear': fair * 0.7, 'buyBelow': buy})
            d['pricePlan'].update({'buyBelow': buy, 'fair': fair, 'trimAbove': fair * 1.4})
            d['shariah']['status'] = 'review'
            return d
        for name, v, want, notwant in (
            ('above buy price', variant(467.11, 452.77, 384.85), 'Watchlist: wait for the buy price', 'Buy candidate'),
            ('fair value far off', variant(414, 32, 27), 'model is not reliable here', 'Buy candidate'),
            ('halal unresolved', variant(60, 80, 70), 'halal status unresolved', 'Buy candidate'),
        ):
            pg, errs = await page_with(ctx, base, fresh, {}, '&t=KO', extra={'data/KO.json': v})
            await pg.wait_for_timeout(1500)
            t = await pg.inner_text('#result')
            check(want in t and notwant not in t, f'{name}: shows "{want}" and not "{notwant}"')
            if name == 'fair value far off':
                boxes = await pg.evaluate("[...document.querySelectorAll('.lad-r span, .fvf-lb, .cc-mk span')].map(e=>{const r=e.getBoundingClientRect();return [e.className, r.left, r.top, r.right, r.bottom]})")
                bad = [(x, y) for i, x in enumerate(boxes) for y in boxes[i + 1:] if x[0] == y[0] and not (x[3] <= y[1] or y[3] <= x[1] or x[4] <= y[2] or y[4] <= x[2]) and x[3] - x[1] > 0 and y[3] - y[1] > 0]
                check(len(boxes) > 0 and not bad, f'ladder labels do not overlap ({len(boxes)} labels, {len(bad)} overlaps)')
            check(not errs, f'no page errors {errs}')
            await pg.close()
        # one reference price: a pre-market quote never replaces the close the rules use
        q = {'v': 1, 'asOf': fresh + 'T10:40:00Z', 'session': fresh, 'time': 'Pre Market', 'status': 'Pre Market', 'n': 1, 'q': {'KO': [150.0, 0.5, 90.0]}}
        v = json.loads(json.dumps(stk)); v['price'] = 92.0
        pg, errs = await page_with(ctx, base, fresh, {}, '&t=KO', extra={'quotes/quotes.json': q, 'data/KO.json': v})
        await pg.wait_for_timeout(1800)
        t = (await pg.inner_text('#result'))[:900]
        check('$92.00' in t and '$150' not in t and 'delayed last sale' not in t.lower(), f'a pre-market quote is not used as the price; the close is: {t[:200]!r}')
        await pg.close()
        # bell, Home card and Alert Centre say the same number, and open alerts are not hidden
        pg, errs = await page_with(ctx, base, fresh, {}, '#')
        await pg.wait_for_timeout(3000)
        bell = (await pg.inner_text('#bellBtn')).strip()
        await pg.click('#bellBtn')
        await pg.wait_for_timeout(1500)
        vis = await pg.evaluate("[...document.querySelectorAll('#page-alerts .alert-list li')].filter(e=>e.offsetParent!==null).length")
        head = await pg.inner_text('#page-alerts section[aria-label="Open alerts"] h2')
        check(head == f'Open alerts ({bell or 0})', f'Alert Centre count {head!r} matches the bell {bell!r}')
        check(not bell or vis >= int(bell), f'the {bell or 0} open alerts are visible without opening a card ({vis} list rows shown)')
        await pg.close()
        await b.close()
    httpd.shutdown()
    print('FAILED' if failures else 'ALL OK')
    sys.exit(1 if failures else 0)

asyncio.run(main())
