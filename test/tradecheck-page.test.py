# Page test: Trade check. Type a stock, get suggested levels with their basis in words, edit them, see the odds; no history means no numbers.
# Run: python3 test/tradecheck-page.test.py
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
    tech = json.load(open(os.path.join(HERE, 'fixtures', 'tech-ok.json')))
    tech_own = json.load(open(os.path.join(HERE, 'fixtures', 'tech-active-setup.json')))
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width': 430, 'height': 1000})
        pg, errs = await page_with(ctx, base, fresh, storage={}, path='&p=tradecheck', extra={'data/tech/KO.json': tech, 'data/tech/PEP.json': tech_own})
        await pg.wait_for_timeout(1200)
        check('Trade check' in await pg.inner_text('#page-tradecheck') and await pg.is_visible('#page-tradecheck'), 'the Trade check page opens')
        check('Trade check' in await pg.inner_text('#subnav'), 'it sits in the Journal group of the sub-navigation')
        await pg.fill('input[aria-label="Stock"]', 'zzzz'); await pg.wait_for_timeout(2500)
        t = await pg.inner_text('#page-tradecheck')
        check('no price history' in t and 'made up' in t, f'a stock with no history gets no numbers: {t[-160:]}')
        check(await pg.input_value('input[aria-label="Entry price"]') == '', 'no levels were filled in for it')
        check(await pg.locator('text=Suggest levels').count() == 0, 'there is no Suggest levels button: typing is the only step')
        await pg.fill('input[aria-label="Stock"]', 'ko'); await pg.wait_for_timeout(2500)
        t = await pg.inner_text('#page-tradecheck')
        e = float(await pg.input_value('input[aria-label="Entry price"]')); s = float(await pg.input_value('input[aria-label="Stop price (reference only)"]')); g = float(await pg.input_value('input[aria-label="Target price"]'))
        check(s < e < g, f'suggested levels are ordered: {s} < {e} < {g}')
        check('where the levels come from' in t.lower() and 'ATR' in t and 'reference only' in t, 'the basis of each level is in words')
        check('not a forecast' in t and 'no proven edge' in t, 'honest labelling is shown')
        check('reached the target first' in t and 'hit the stop first' in t and 'in plain words' in t.lower(), 'the odds and the plain words show')
        check(await pg.is_visible('.tc-chart svg'), 'the chart is drawn')
        check('technical read' in t.lower() and await pg.locator('.tc-rr').count() >= 4, f'a technical read with several rows shows by itself: {await pg.locator(".tc-rr").count()}')
        for k in ['Trend', 'Support', 'Momentum', 'Volume']:
            check(await pg.locator(f'.tc-rr b:text-is("{k}")').count() == 1, f'read row: {k}')
        # a stock with an active plan in the nightly file uses that plan, so the page agrees with the scanner
        await pg.fill('input[aria-label="Stock"]', 'PEP'); await pg.wait_for_timeout(2500)
        check([await pg.input_value('input[aria-label="Entry price"]'), await pg.input_value('input[aria-label="Stop price (reference only)"]'), await pg.input_value('input[aria-label="Target price"]')] == ['95.65', '91.88', '103.2'], "an active setup's own entry, stop and target are used")
        check('same plan the Swing scanner shows' in await pg.inner_text('#page-tradecheck'), 'and the page says so')
        await pg.fill('input[aria-label="Stock"]', 'ko'); await pg.wait_for_timeout(2500)
        e = float(await pg.input_value('input[aria-label="Entry price"]'))
        # edit the target and check again
        await pg.fill('input[aria-label="Target price"]', str(round(e * 1.02, 2))); await pg.click('text=Re-check with my levels'); await pg.wait_for_timeout(600)
        t2 = await pg.inner_text('#page-tradecheck')
        check('Using the levels you typed' in t2, 'edited levels are used as typed')
        await pg.fill('input[aria-label="Stop price (reference only)"]', str(e + 1)); await pg.click('text=Re-check with my levels'); await pg.wait_for_timeout(500)
        check('stop must be below the entry' in await pg.inner_text('#page-tradecheck'), 'impossible levels are refused')
        check(not errs, f'no page errors {errs[:2]}')
        await b.close()
    sys.exit(1 if failures else 0)


asyncio.run(main())
