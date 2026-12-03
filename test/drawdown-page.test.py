# Page test: drawdown alert. A holding down by the user's limit (default 20%) from his average cost is flagged as an alert only; the limit is editable.
# Run: python3 test/drawdown-page.test.py
import asyncio, os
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


async def main():
    httpd, tmp = serve()
    base = f'http://127.0.0.1:{httpd.server_address[1]}/'
    fresh = weekday_back(1)
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width': 430, 'height': 1000})
        # test-only figures: AAPL is priced at 342 in the fixture. Cost 500 means down about 32%, cost 400 means down about 14%.
        for cost, want in ((500, True), (400, False)):
            storage = {'watch': {'v': 1, 'items': [{'t': 'AAPL', 'added': '2026-01-01', 'shares': 2, 'cost': cost}], 'snap': None, 'prev': None}}
            pg, errs = await page_with(ctx, base, fresh, storage, '#')
            await pg.click('#nav button:has-text("Watchlist")')
            await pg.wait_for_timeout(1200)
            txt = await pg.inner_text('section[aria-label="Portfolio check"]')
            has = 'Down 20% or more from what you paid: AAPL' in txt
            check(has == want, f'cost {cost}: alert shown = {want}: {txt[:300]!r}')
            if want:
                check('not a sell signal' in txt and 'Nothing is sold for you' in txt, 'the alert says it is not a sell signal')
            check(not errs, f'no page errors {errs}')
            await pg.close()
        # the limit is editable on the Portfolio page: 10% makes the cost-400 holding alert
        storage = {'watch': {'v': 1, 'items': [{'t': 'AAPL', 'added': '2026-01-01', 'shares': 2, 'cost': 400}], 'snap': None, 'prev': None}, 'advisor': {'v': 1, 'limits': {'drawdown': 0.1}}}
        pg, errs = await page_with(ctx, base, fresh, storage, '#')
        await pg.click('#nav button:has-text("Watchlist")')
        await pg.wait_for_timeout(1200)
        txt = await pg.inner_text('section[aria-label="Portfolio check"]')
        check('Down 10% or more from what you paid: AAPL' in txt, f'a saved 10% limit is used: {txt[:300]!r}')
        await pg.close()
        await b.close()
    httpd.shutdown()
    print('FAILED' if failures else 'ALL OK')
    sys.exit(1 if failures else 0)

import sys
asyncio.run(main())
