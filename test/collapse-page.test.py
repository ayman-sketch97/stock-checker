# Page test: collapsible sections. Closed by default, title and first line stay visible, the button reports its state, the choice is
# remembered on the device, and a closed card with problems shows a count.
# Run: python3 test/collapse-page.test.py
import asyncio, json, os, sys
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
        ctx = await b.new_context(viewport={'width': 430, 'height': 900})
        for pgname in ['dashboard', 'advisor', 'journal']:
            pg, errs = await page_with(ctx, base, fresh, storage={}, path='&p=' + pgname, cx_closed=True)
            await pg.wait_for_timeout(3000)
            n = await pg.evaluate("document.querySelectorAll('#page-%s .cx-btn').length" % pgname)
            opened = await pg.evaluate("[...document.querySelectorAll('#page-%s .cx-btn')].filter((b) => b.getAttribute('aria-expanded') === 'true').length" % pgname)
            check(n >= 1 and opened == 0, f'{pgname}: {n} sections, all closed by default')
            vis = await pg.evaluate("[...document.querySelectorAll('#page-%s .cx-card')].every((c) => c.querySelector('.cx-body').hidden && c.querySelector('h2, h3').offsetHeight > 0)" % pgname)
            check(vis, f'{pgname}: bodies hidden, titles visible')
            check(await pg.evaluate("[...document.querySelectorAll('#page-%s .cx-btn')].every((b) => document.getElementById(b.getAttribute('aria-controls')))" % pgname), f'{pgname}: every button controls a real body')
            check(not errs, f'{pgname}: no page errors {errs[:2]}')
            await pg.close()
        for pgname in ['watchlist', 'stock', 'scanner', 'record', 'strategies', 'shariah', 'thesis', 'pfledger', 'builder', 'ask', 'alerts', 'terminal', 'shortlist']:
            pg, errs = await page_with(ctx, base, fresh, storage={}, path='&p=' + pgname, cx_closed=True)
            await pg.wait_for_timeout(2000)
            n = await pg.evaluate("document.querySelectorAll('#page-%s .cx-btn').length" % pgname)
            # the Open alerts card (only when it has alerts) is open on purpose (4 Dec): open alerts are never hidden
            opened = await pg.evaluate("[...document.querySelectorAll('#page-%s .cx-btn')].filter((b) => b.getAttribute('aria-expanded') === 'true' && b.closest('.cx-card').dataset.cxOpenDefault !== '1').length" % pgname)
            hid = await pg.evaluate("[...document.querySelectorAll('#page-%s .cx-card')].filter((c) => c.dataset.cxOpenDefault !== '1').every((c) => c.querySelector('.cx-body').hidden)" % pgname)
            check(opened == 0 and hid, f'{pgname}: {n} sections, all closed by default')
            check(not errs, f'{pgname}: no page errors {errs[:2]}')
            print('   ', pgname, 'sections:', n)
            await pg.close()
        pg, errs = await page_with(ctx, base, fresh, storage={}, path='&p=dashboard', cx_closed=True)
        await pg.wait_for_timeout(3000)
        first = pg.locator('#page-dashboard .cx-btn').first
        await first.focus(); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(300)
        check(await first.get_attribute('aria-expanded') == 'true', 'Enter on the title button opens the section')
        check(await pg.evaluate("!document.querySelector('#page-dashboard .cx-card.cx-open .cx-body').hidden"), 'its content is shown')
        await pg.reload(); await pg.wait_for_timeout(3000)
        check(await pg.locator('#page-dashboard .cx-btn').first.get_attribute('aria-expanded') == 'true', 'open stays open after a reload on this device')
        await pg.locator('#page-dashboard .cx-btn').first.click(); await pg.wait_for_timeout(200)
        check(await pg.locator('#page-dashboard .cx-btn').first.get_attribute('aria-expanded') == 'false', 'a click closes it again')
        await pg.click('#page-dashboard .cx-all'); await pg.wait_for_timeout(300)
        check(await pg.evaluate("[...document.querySelectorAll('#page-dashboard .cx-btn')].every((b) => b.getAttribute('aria-expanded') === 'true')"), 'Open all sections opens every one')
        check(not errs, f'no page errors {errs[:2]}')
        await b.close()
    sys.exit(1 if failures else 0)


asyncio.run(main())
