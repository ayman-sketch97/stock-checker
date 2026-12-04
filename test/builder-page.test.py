# Page tests for the Portfolio Builder (?p=builder): the questionnaire, the rules-based starting list, the halal
# toggle, the empty-candidates answer and the honest wording. Reuses the fixture-serving helpers of
# test/scanner-page.test.py (everything before its main()). Run: python3 test/builder-page.test.py
# (needs Python Playwright with Chromium; serves the page locally, no network)
import asyncio, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
_src = open(os.path.join(HERE, 'scanner-page.test.py'), encoding='utf-8').read().split('async def main', 1)[0]
_ns = {'__file__': os.path.join(HERE, 'scanner-page.test.py')}
exec(compile(_src, 'scanner-page-helpers', 'exec'), _ns)
from playwright.async_api import async_playwright
serve, page_with, weekday_back = _ns['serve'], _ns['page_with'], _ns['weekday_back']
FIX = _ns['FIX']
failures = []


def check(cond, msg):
    print(('ok   ' if cond else 'FAIL ') + msg)
    if not cond:
        failures.append(msg)


ANSWERS = {'horizon': 'long', 'drop': 'hold', 'focus': 'half', 'time': 'mid'}
SEED = {'builder': {'v': 1, 'a': ANSWERS, 'halalOnly': True}}
TEXT = "(id) => (document.getElementById(id) || {innerText: ''}).innerText"


def screen_with_candidates():
    s = json.load(open(os.path.join(FIX, 'screen.json')))
    f = s['fields']
    def setr(t, **kw):
        for r in s['rows']:
            if r[f.index('ticker')] == t:
                for k, v in kw.items():
                    r[f.index(k)] = v
                return r
        return None
    setr('AAPL', verdict='BUY_STRONG', upside=0.1)
    setr('MSFT', verdict='BUY', upside=-0.24)
    setr('KO', verdict='CONTRARIAN', upside=0.3)
    cvx = list(s['rows'][0])
    cvx[f.index('ticker')] = 'CVX'
    cvx[f.index('name')] = 'Chevron Corp'
    cvx[f.index('verdict')] = 'BUY'
    cvx[f.index('upside')] = 0.05
    xom = list(s['rows'][0])
    xom[f.index('ticker')] = 'XOM'
    xom[f.index('name')] = 'Exxon Mobil Corp'
    xom[f.index('sector')] = 'Energy'
    xom[f.index('verdict')] = 'BUY'
    xom[f.index('shariah')] = 'fail'
    xom[f.index('upside')] = 0.4
    s['rows'] = s['rows'] + [cvx, xom]
    # test-only figures: a Buy is only shown at or below its buy price (4 Dec), so every Buy row gets a buy price above its price
    for r in s['rows']:
        if r[f.index('verdict')] in ('BUY_STRONG', 'BUY', 'CONTRARIAN'):
            r[f.index('buyBelow')] = r[f.index('price')] * 1.2
            r[f.index('fair')] = r[f.index('price')] * 1.3
    return s


async def main():
    httpd, tmp = serve()
    base = f'http://127.0.0.1:{httpd.server_address[1]}/'
    fresh = weekday_back(1)
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width': 390, 'height': 844})

        # ---- the questionnaire: shown first, demands every answer, saves on this device
        pg, errs = await page_with(ctx, base, fresh, path='&p=builder')
        await pg.wait_for_timeout(600)
        txt = await pg.evaluate(TEXT, 'page-builder')
        check('Answer four questions' in txt and 'End-of-day data' in txt and 'not personal advice' in txt and 'ideas to research, not orders' in txt,
              'the page says up front what it is: end-of-day, educational, ideas to research')
        check('No crypto' in txt, 'the crypto exclusion is said before any answers')
        n_sel = await pg.locator('#page-builder select').count()
        checked = await pg.locator('#builder-halal').is_checked()
        check(n_sel == 4 and checked, 'four questions and halal only is on by default')
        await pg.click('#page-builder button[type=submit]')
        await pg.wait_for_timeout(300)
        msg = await pg.evaluate(TEXT, 'page-builder')
        check('Please answer every question.' in msg, 'an unanswered question is called out, nothing is saved')
        saved = await pg.evaluate("localStorage.getItem('builder')")
        check(saved is None, 'nothing is stored until every answer is given')
        for i, v in enumerate(['long', 'hold', 'half', 'mid']):
            await pg.locator('#page-builder select').nth(i).select_option(v)
        await pg.click('#page-builder button[type=submit]')
        await pg.wait_for_timeout(800)
        saved = json.loads(await pg.evaluate("localStorage.getItem('builder')"))
        check(saved['v'] == 1 and saved['a'] == ANSWERS and saved['halalOnly'] is True, f'the answers are saved on the device: {saved}')
        check(not errs, f'no page errors {errs[:2]}')
        await pg.close()

        # ---- the starting list with buy candidates in the data
        extra = {'data/screen.json': screen_with_candidates()}
        pg, errs = await page_with(ctx, base, fresh, SEED, '&p=builder', extra=extra)
        await pg.wait_for_timeout(800)
        txt = await pg.evaluate(TEXT, 'page-builder')
        check('Your rules-based starting list' in txt, 'the list card is there')
        check('The fund core' in txt and 'Halal index fund' in txt, 'the fund core is named')
        picks = await pg.evaluate("[...document.querySelectorAll('#page-builder .bld-tk')].map((x) => x.innerText)")
        check(picks == ['AAPL', 'CVX', 'KO'], f'the picks are the buy candidates, strongest verdict first, sector rule applied: {picks}')
        check('XOM' not in txt, 'a stock that fails the halal screen stays out while halal only is on')
        check('Left out to keep sectors balanced' in txt and 'Technology' in txt, 'what the sector rule left out is named')
        check('Each starts at 10%' in txt, 'each stock starts at the one-stock limit')
        briefs = await pg.evaluate("[...document.querySelectorAll('#page-builder .bld-picks .note')].map((x) => x.innerText)")
        check(any('very strong business quality' in x for x in briefs) and not any(any(c.isdigit() for c in x) for x in briefs if 'Left out' not in x),
              f'the briefs are plain words with no figures: {briefs[:1]}')
        check('spare share goes to the fund core' in txt, 'the unspent share is explained')
        check('Confirm the halal status on Zoya or Musaffa' in txt, 'the confirm-elsewhere line is there')
        await pg.close()

        # ---- halal only off: the failing stock is shown, tagged, never blocked
        seed_off = {'builder': {'v': 1, 'a': ANSWERS, 'halalOnly': False}}
        pg, errs = await page_with(ctx, base, fresh, seed_off, '&p=builder', extra=extra)
        await pg.wait_for_timeout(800)
        txt = await pg.evaluate(TEXT, 'page-builder')
        check('XOM' in txt and 'Not halal' in txt, 'halal only off: the failing stock is shown with its tag')
        await pg.close()

        # ---- money needed soon: no stocks, said honestly
        seed_short = {'builder': {'v': 1, 'a': {**ANSWERS, 'horizon': 'short'}, 'halalOnly': True}}
        pg, errs = await page_with(ctx, base, fresh, seed_short, '&p=builder', extra=extra)
        await pg.wait_for_timeout(800)
        txt = await pg.evaluate(TEXT, 'page-builder')
        check('within 3 years stays out of single stocks' in txt and 'The stocks' not in txt, 'a short horizon moves the whole stock share to the safe part')
        check(not errs, f'no page errors {errs[:2]}')
        await pg.close()

        # ---- no candidates today: the share goes to the fund core, said honestly
        pg, errs = await page_with(ctx, base, fresh, SEED, '&p=builder')
        await pg.wait_for_timeout(800)
        txt = await pg.evaluate(TEXT, 'page-builder')
        check('No halal buy candidate passes every rule today' in txt, 'an empty day is said, not hidden')
        check(not errs, f'no page errors {errs[:2]}')
        await pg.close()

        await b.close()
    httpd.shutdown()
    print(f'\n{len(failures)} failed' if failures else '\nall builder page tests passed')
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    asyncio.run(main())
