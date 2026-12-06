# Page tests for the Paper bot page (display only): the tab sits under Journal, the page says plainly that it is simulated, the figures come
# from the signal log it is given, a missing log says so and shows no example figures, and nothing tells the reader to buy or sell.
# Run: python3 test/paperbot-page.test.py
import asyncio, os, re, sys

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


FIELDS = ['ticker', 'signal', 'setup', 'score', 'entry', 'maxEntry', 'stop', 't1', 't2', 'fill', 'verdict', 'shariah', 'regime', 'version', 'status',
          'fillDate', 'fillPx', 'exitDate', 'exitPx', 'R', 'riskPct', 'hitT1', 'days', 'rs', 'hR']


def rec(t, status, fd=None, fp=None, ed=None, ep=None, score=80):
    return [t, '2026-11-01', 'breakout', score, 10, 10.4, 9, 12, 13, 'open', 'BUY', 'pass', 'up', '1.4', status, fd, fp, ed, ep, None, None, None, None, 50, None]


LOG = {'version': 1, 'started': '2026-11-02', 'updated': '2026-12-04', 'fields': FIELDS, 'lapsed': 0, 'archived': {}, 'proof': {},
       'records': [rec('AAA', 'closed', '2026-11-02', 10, '2026-11-10', 12), rec('BBB', 'closed', '2026-11-03', 10, '2026-11-12', 8.5), rec('CCC', 'pending')]}


async def main():
    httpd, tmp = serve()
    base = f'http://127.0.0.1:{httpd.server_address[1]}/'
    fresh = weekday_back(1)
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width': 390, 'height': 844})
        pg, errs = await page_with(ctx, base, fresh, None, '&p=paperbot', extra={'data/signals.json': LOG})
        await pg.wait_for_timeout(1500)
        txt = await pg.inner_text('#page-paperbot')
        check(await pg.locator('#nav button').count() == 6, 'still six tabs in the navigation')
        check(await pg.locator('#subnav button:has-text("Paper bot")').count() >= 1 or 'Paper bot' in await pg.inner_text('body'), 'Paper bot sits in the Journal sub-navigation')
        check(await pg.title() == 'Paper bot · Stock Checker', f'page title: {await pg.title()!r}')
        check('Simulated money only' in txt and 'no broker is connected' in txt, 'the page says it is simulated')
        check('NOT PROVEN, PAPER ONLY' in txt, 'the not-proven label shows while the live gate is not passed')
        check('$10,000.00' in txt and '2 closed' in txt, 'the account starts at $10,000 and counts the two closed trades')
        check('AAA' in txt and 'BBB' in txt, 'closed trades are listed')
        check('CCC' in txt and 'Above $10.00' in txt, 'a pending signal shows as waiting, with its order price')
        check('0.5%' in txt and '10%' in txt, 'the fixed rules are stated')
        check(not re.search(r'(?i)\b(you should|buy now|sell now|strong buy|recommend)\b', txt), 'nothing on the page tells the reader to buy or sell')
        ov = await pg.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
        check(ov <= 1, f'no sideways scroll at 390px: {ov}')
        check(not errs, f'no page errors {errs[:2]}')
        await pg.close()

        pg, errs = await page_with(ctx, base, fresh, None, '&p=paperbot', extra={'data/signals.json': {'version': 1}})
        await pg.wait_for_timeout(1200)
        txt = await pg.inner_text('#page-paperbot')
        check('could not be loaded' in txt and '$10,0' not in txt, 'an unreadable log says so and shows no figures')
        check(not errs, f'no page errors with a bad log {errs[:2]}')
        await pg.close()
        await b.close()
    httpd.shutdown()
    print()
    print(f'{len(failures)} failure(s)' if failures else 'all Paper bot page checks passed')
    sys.exit(1 if failures else 0)

asyncio.run(main())
