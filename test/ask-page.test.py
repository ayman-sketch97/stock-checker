# Page tests for the Ask the tool page (?p=ask): the composer and suggestion chips, company answers (halal and
# standing), the strongest-candidates answer, watchlist-change answers, alerts, the uncovered/unknown fallbacks, and
# the mic fallback when the browser has no speech recognition. Reuses the fixture-serving helpers of
# test/scanner-page.test.py (everything before its main()). Run: python3 test/ask-page.test.py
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


TEXT = "(id) => (document.getElementById(id) || {innerText: ''}).innerText"


def screen_edit(**edits):
    s = json.load(open(os.path.join(FIX, 'screen.json')))
    f = s['fields']
    for t, kw in edits.items():
        for r in s['rows']:
            if r[f.index('ticker')] == t:
                for k, v in kw.items():
                    r[f.index(k)] = v
    # test-only figures: a Buy is only shown at or below its buy price (4 Dec), so every Buy row gets a buy price above its price
    for r in s['rows']:
        if r[f.index('verdict')] in ('BUY_STRONG', 'BUY', 'CONTRARIAN'):
            r[f.index('buyBelow')] = r[f.index('price')] * 1.2
            r[f.index('fair')] = r[f.index('price')] * 1.3
    return s


async def ask(pg, q):
    await pg.fill('#page-ask .ask-row input', q)
    await pg.press('#page-ask .ask-row input', 'Enter')
    await pg.wait_for_timeout(150)


async def main():
    httpd, tmp = serve()
    base = f'http://127.0.0.1:{httpd.server_address[1]}/'
    fresh = weekday_back(1)
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width': 390, 'height': 844})

        # ---- the page itself: composer, chips and the honest notes; no speech recognition in the test browser
        pg, errs = await page_with(ctx, base, fresh, path='&p=ask')
        await pg.wait_for_timeout(600)
        txt = await pg.evaluate(TEXT, 'page-ask')
        check('Ask the tool' in txt and 'Answers come only from this tool’s own data' in txt and 'Educational, not advice.' in txt,
              'the header says what it answers from and that it is educational')
        n_chips = await pg.locator('#page-ask .ask-chips > button').count()
        check(n_chips == 4, 'four suggested questions are offered')
        check('nothing is sent anywhere' in txt, 'the note says nothing is sent anywhere')
        mic_hidden = await pg.evaluate("document.querySelector('#page-ask .ask-mic').hidden")
        if mic_hidden:
            check('Voice typing is not available in this browser; typing works the same.' in txt,
                  'with no speech recognition the mic is hidden and the note says so honestly')
        else:
            check('Voice typing uses the browser’s speech service' in txt and 'only what you say while the mic is on goes to them' in txt,
                  'with speech recognition the mic is shown and the note says exactly what leaves the device')
        check(not errs, f'no page errors {errs[:2]}')

        # ---- a halal question about a covered company, typed and sent with Enter
        await ask(pg, 'is Apple halal?')
        txt = await pg.evaluate(TEXT, 'page-ask')
        check('Apple Inc.' in txt and 'Likely halal' in txt and 'It passes the tool’s screen.' in txt,
              'the company answer shows the company and the tool’s halal screen')
        check('Confirm the halal status on Zoya or Musaffa before buying.' in txt, 'the halal answer says to confirm on Zoya or Musaffa')
        you = await pg.locator('#page-ask .ask-you .ask-bub').last.inner_text()
        check(you == 'is Apple halal?', 'your question is shown back as asked')

        # ---- the same question by ticker answers straight away, no choice of one
        await ask(pg, 'is AAPL halal?')
        txt = await pg.evaluate(TEXT, 'page-ask')
        check('Which one?' not in txt and txt.count('Apple Inc.') >= 2, 'a question by exact ticker answers directly, no disambiguation')

        # ---- a standing question by bare name
        await ask(pg, 'Microsoft')
        txt = await pg.evaluate(TEXT, 'page-ask')
        check('Microsoft Corp' in txt and 'Rules-based, not a prediction.' in txt and 'From the latest screen, close of' in txt,
              'a bare company name gets its standing, rules-based not a prediction, dated')
        check(not errs, f'no page errors {errs[:2]}')
        await pg.close()

        # ---- a company that fails the screen
        extra = {'data/screen.json': screen_edit(KO={'shariah': 'fail'})}
        pg, errs = await page_with(ctx, base, fresh, path='&p=ask', extra=extra)
        await pg.wait_for_timeout(600)
        await ask(pg, 'is Coca Cola halal?')
        txt = await pg.evaluate(TEXT, 'page-ask')
        check('Not halal' in txt and 'It fails the tool’s screen, so the monthly plan will not buy it. The analysis stays open to read.' in txt,
              'a failing company is flagged, never hidden')
        await pg.close()

        # ---- companies the tool does not cover, and questions it cannot parse
        pg, errs = await page_with(ctx, base, fresh, path='&p=ask')
        await pg.wait_for_timeout(600)
        await ask(pg, 'what about Globodyne?')
        txt = await pg.evaluate(TEXT, 'page-ask')
        check('does not cover' in txt and 'globodyne' in txt, 'an unknown company is said to be outside coverage')
        await ask(pg, '???')
        txt = await pg.evaluate(TEXT, 'page-ask')
        check('I can’t answer that yet.' in txt and 'I only know this tool’s own data' in txt, 'an unparseable question gets the honest fallback')
        check(not errs, f'no page errors {errs[:2]}')
        await pg.close()

        # ---- the strongest-candidates chip
        extra = {'data/screen.json': screen_edit(AAPL={'verdict': 'BUY_STRONG', 'upside': 0.1}, KO={'verdict': 'CONTRARIAN', 'upside': 0.3})}
        pg, errs = await page_with(ctx, base, fresh, path='&p=ask', extra=extra)
        await pg.wait_for_timeout(600)
        await pg.locator('#page-ask .ask-chips > button').nth(2).click()
        await pg.wait_for_timeout(150)
        txt = await pg.evaluate(TEXT, 'page-ask')
        check('Today’s buy candidates, strongest first' in txt and 'Ideas to research, not orders.' in txt,
              'the strongest-candidates answer is ideas to research, not orders')
        check('AAPL' in txt and 'Buy' in txt and 'The halal tag is the tool’s screen.' in txt,
              'candidates are listed with verdict tags and the halal tag is the tool’s screen')
        check(not errs, f'no page errors {errs[:2]}')
        await pg.close()

        # ---- the watchlist-changes chip: empty, then with a real overnight change
        pg, errs = await page_with(ctx, base, fresh, path='&p=ask')
        await pg.wait_for_timeout(600)
        await pg.locator('#page-ask .ask-chips > button').nth(0).click()
        await pg.wait_for_timeout(150)
        txt = await pg.evaluate(TEXT, 'page-ask')
        check('Your watchlist is empty' in txt, 'with no watchlist the changes answer says so and points to the Watchlist page')
        await pg.close()
        watch = {'v': 1, 'items': [{'t': 'AAPL', 'added': '2026-01-01'}],
                 'prev': {'date': weekday_back(2), 'rows': {'AAPL': {'v': 'WATCH', 's': 'pass', 'sg': '', 'p': 100}}},
                 'snap': {'date': fresh, 'rows': {'AAPL': {'v': 'BUY_STRONG', 's': 'pass', 'sg': '', 'p': 101}}}}
        pg, errs = await page_with(ctx, base, fresh, {'watch': watch}, '&p=ask')
        await pg.wait_for_timeout(600)
        await pg.locator('#page-ask .ask-chips > button').nth(0).click()
        await pg.wait_for_timeout(150)
        txt = await pg.evaluate(TEXT, 'page-ask')
        check('verdict Watchlist → Strong buy candidate' in txt, 'an overnight verdict change is read out in plain words')
        check(not errs, f'no page errors {errs[:2]}')
        await pg.close()

        # ---- the alerts chip: none, then one open alert
        pg, errs = await page_with(ctx, base, fresh, path='&p=ask')
        # the Search page's own alert scan can still be writing when this page loads; reset the store and reload so
        # this checks the answer, not a race
        await pg.evaluate("localStorage.setItem('alerts', JSON.stringify({v: 1, rules: [], hist: [], set: {types: {}, notify: false}}))")
        await pg.reload()
        await pg.wait_for_timeout(600)
        await pg.locator('#page-ask .ask-chips > button').nth(1).click()
        await pg.wait_for_timeout(150)
        txt = await pg.evaluate(TEXT, 'page-ask')
        check('No open alerts right now.' in txt, 'with no alerts the answer says so')
        await pg.close()
        alerts = {'v': 1, 'rules': [], 'hist': [{'id': 'h1', 'key': 'price:AAPL:above:150', 'type': 'price', 't': 'AAPL', 'text': 'AAPL crossed above 150', 'status': 'open', 'at': 1764000000000}], 'set': {'types': {}, 'notify': False}}
        pg, errs = await page_with(ctx, base, fresh, {'alerts': alerts}, '&p=ask')
        # the Search page's own alert scan can still be writing when this page loads; re-seed and reload so
        # this checks the answer, not a race
        await pg.evaluate("(a) => localStorage.setItem('alerts', JSON.stringify(a))", alerts)
        await pg.reload()
        await pg.wait_for_timeout(600)
        await pg.locator('#page-ask .ask-chips > button').nth(1).click()
        await pg.wait_for_timeout(150)
        txt = await pg.evaluate(TEXT, 'page-ask')
        check('Open alerts right now:' in txt and 'AAPL crossed above 150' in txt, 'an open alert is read out')
        check(not errs, f'no page errors {errs[:2]}')
        await pg.close()

        # ---- the monthly-money chip points to the Portfolio page
        pg, errs = await page_with(ctx, base, fresh, path='&p=ask')
        await pg.wait_for_timeout(600)
        await pg.locator('#page-ask .ask-chips > button').nth(3).click()
        await pg.wait_for_timeout(150)
        txt = await pg.evaluate(TEXT, 'page-ask')
        check('That is worked out on the Portfolio page' in txt and 'Open Portfolio' in txt,
              'the monthly-money question points to the Portfolio page instead of guessing')
        await pg.click('#page-ask .ask-bub button.btn')
        await pg.wait_for_timeout(400)
        check((await pg.evaluate('location.search')).endswith('p=advisor'), 'the Open Portfolio button opens the Portfolio page')
        check(not errs, f'no page errors {errs[:2]}')
        await pg.close()

        # ---- voice typing asks first: the first mic tap explains where the audio goes, and the choice is kept
        FAKE_SR = "(() => { window.SpeechRecognition = class { constructor() { this.lang = ''; } start() { localStorage.setItem('__srStarts', String(+(localStorage.getItem('__srStarts') || 0) + 1)); } stop() {} }; })()"
        SR_STARTS = "+(localStorage.getItem('__srStarts') || 0)"
        ctx2 = await b.new_context(viewport={'width': 390, 'height': 844})
        await ctx2.add_init_script(FAKE_SR)
        pg, errs = await page_with(ctx2, base, fresh, path='&p=ask')
        await pg.wait_for_timeout(600)
        check(not await pg.evaluate("document.querySelector('#page-ask .ask-mic').hidden"), 'with speech recognition the mic shows')
        await pg.click('#page-ask .ask-mic')
        await pg.wait_for_timeout(200)
        note = await pg.evaluate("(document.querySelector('#page-ask .ask-voice-note') || {innerText: ''}).innerText")
        check('speech service' in note and 'never leave this device' in note, 'the first mic tap explains where the audio goes before anything is recorded')
        check(await pg.evaluate(SR_STARTS) == 0, 'no recording starts before the choice')
        await pg.click('#page-ask .ask-voice-note button:has-text("Not now")')
        await pg.wait_for_timeout(200)
        check(await pg.evaluate("document.querySelector('#page-ask .ask-mic').hidden"), 'Not now hides the mic')
        check(await pg.evaluate("localStorage.getItem('ask_voice_ok')") == 'false', 'the Not now choice is kept')
        await pg.goto(base + '?selftest=1&p=ask')
        await pg.wait_for_timeout(800)
        check(await pg.evaluate("document.querySelector('#page-ask .ask-mic').hidden"), 'the mic stays hidden on the next visit')
        check(not errs, f'no page errors {errs[:2]}')
        await pg.close()

        ctx3 = await b.new_context(viewport={'width': 390, 'height': 844})
        await ctx3.add_init_script(FAKE_SR)
        pg, errs = await page_with(ctx3, base, fresh, path='&p=ask')
        await pg.wait_for_timeout(600)
        await pg.click('#page-ask .ask-mic')
        await pg.wait_for_timeout(200)
        await pg.click('#page-ask .ask-voice-note button:has-text("Use voice")')
        await pg.wait_for_timeout(200)
        check(await pg.evaluate(SR_STARTS) == 1, 'Use voice starts the listening straight away')
        check(await pg.evaluate("localStorage.getItem('ask_voice_ok')") == 'true', 'the Use voice choice is kept')
        check(await pg.evaluate("!document.querySelector('#page-ask .ask-voice-note')"), 'the explainer is gone after the choice')
        await pg.goto(base + '?selftest=1&p=ask')
        await pg.wait_for_timeout(800)
        await pg.click('#page-ask .ask-mic')
        await pg.wait_for_timeout(200)
        check(await pg.evaluate(SR_STARTS) == 2 and await pg.evaluate("!document.querySelector('#page-ask .ask-voice-note')"), 'after a yes, later taps start listening directly, no explainer')
        check(not errs, f'no page errors {errs[:2]}')
        await pg.close()

        await b.close()
    httpd.shutdown()

    print()
    if failures:
        print(f'{len(failures)} FAILURE(S)')
        sys.exit(1)
    print('all ask page checks passed')


asyncio.run(main())
