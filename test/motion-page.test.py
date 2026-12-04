# Page test: motion polish. A back-to-top button shows only after scrolling and returns to the top; the wide-screen header slims on scroll; reduced motion turns smooth scrolling off.
# Run: python3 test/motion-page.test.py
import asyncio, os, sys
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
        for name, vp, reduced in (('phone', {'width': 430, 'height': 900}, 'no-preference'), ('desktop', {'width': 1280, 'height': 900}, 'no-preference'), ('reduced motion', {'width': 430, 'height': 900}, 'reduce')):
            ctx = await b.new_context(viewport=vp, reduced_motion=reduced)
            pg, errs = await page_with(ctx, base, fresh, storage={}, path='#')
            await pg.wait_for_timeout(1200)
            await pg.evaluate("document.body.style.minHeight = '4000px'")
            check(await pg.locator('.totop').count() == 1, f'{name}: one back-to-top button exists')
            check(not await pg.evaluate("document.querySelector('.totop').classList.contains('show')"), f'{name}: hidden at the top of the page')
            check(await pg.get_attribute('.totop', 'aria-hidden') == 'true', f'{name}: hidden from screen readers while hidden')
            await pg.evaluate("window.scrollTo({top: 1500, behavior: 'instant'})"); await pg.wait_for_timeout(500)
            check(await pg.evaluate("document.querySelector('.totop').classList.contains('show')"), f'{name}: shows after scrolling down')
            check(await pg.get_attribute('.totop', 'aria-label') == 'Back to top', f'{name}: has a plain label')
            if name == 'desktop':
                check(await pg.evaluate("document.querySelector('header.top').classList.contains('slim')"), 'desktop: the header slims on scroll')
            sm = await pg.evaluate("getComputedStyle(document.documentElement).scrollBehavior")
            check((sm == 'smooth') == (reduced == 'no-preference'), f'{name}: smooth scrolling is {sm}')
            box = await pg.evaluate("(() => { const r = document.querySelector('.totop').getBoundingClientRect(); return [r.width, r.height, r.right <= innerWidth, r.bottom <= innerHeight]; })()")
            check(box[0] == 40 and box[1] == 40 and box[2] and box[3], f'{name}: 40px button fully on screen {box}')
            await pg.click('.totop'); await pg.wait_for_timeout(1500)
            y = await pg.evaluate("window.scrollY")
            check(y < 5, f'{name}: the button returns to the top ({y})')
            check(not await pg.evaluate("document.querySelector('.totop').classList.contains('show')"), f'{name}: hides again at the top')
            check(not errs, f'{name}: no page errors {errs}')
            await ctx.close()
        await b.close()
    httpd.shutdown()
    print('FAILED' if failures else 'ALL OK')
    sys.exit(1 if failures else 0)

asyncio.run(main())
