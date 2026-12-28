# Page tests for the calculations that live in index.html (journal, portfolio, backup, freshness warnings).
# Run: python3 test/page.test.py   (needs Python Playwright with Chromium; serves the page locally, no network)
import asyncio, datetime as dt, http.server, json, os, re, shutil, sys, tempfile, threading, urllib.parse
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX = os.path.join(ROOT, 'test', 'fixtures')
failures = []


def check(cond, msg):
    print(('ok   ' if cond else 'FAIL ') + msg)
    if not cond:
        failures.append(msg)


def near(a, b, tol=1e-6):
    return a is not None and abs(a - b) <= tol


def serve():
    d = tempfile.mkdtemp()
    html = open(os.path.join(ROOT, 'index.html'), encoding='utf-8').read()
    html = html.replace("const MODE = 'server'; /*BUILD:MODE*/", "const MODE = 'static';")
    open(os.path.join(d, 'index.html'), 'w', encoding='utf-8').write(html)
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    handler = lambda *a, **k: Quiet(*a, directory=d, **k)
    httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, d


STRAY_CHILD = r"""(() => {
  const kinds = [Element.prototype, Document.prototype, DocumentFragment.prototype, CharacterData.prototype];
  for (const proto of kinds) for (const m of ['append', 'prepend', 'replaceChildren', 'before', 'after', 'replaceWith']) {
    if (!Object.prototype.hasOwnProperty.call(proto, m)) continue;
    const f = proto[m];
    proto[m] = function (...xs) {
      if (xs.some((x) => x === null || x === undefined || typeof x === 'boolean'))
        console.error(`stray child: ${m}(${xs.map((x) => (x instanceof Node ? x.nodeName : typeof x === 'string' ? 'text' : String(x))).join(', ')}) ${(new Error().stack.split('\n')[2] || '').trim()}`);
      return f.apply(this, xs);
    };
  }
})();"""


def weekday_back(n):
    d = dt.date.today()
    while n > 0:
        d -= dt.timedelta(days=1)
        if d.weekday() < 5:
            n -= 1
    return d.isoformat()


# A ledger with one current Zoya check that says compliant for each ticker, written by the page's own code. Tests of the
# buy suggestions, plan and limits start from this, so they test the limits and not the Shariah gate (which has its own tests).
SEED_LEDGER = r"""(ts) => { const S = window.__sc.shariah; const p = (n) => String(n).padStart(2, '0'); const d = new Date(); d.setDate(d.getDate() - 3);
  const checked = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; const t0 = new Date(); const today = `${t0.getFullYear()}-${p(t0.getMonth() + 1)}-${p(t0.getDate())}`;
  let e = []; for (const t of ts) e = S.appendEntry(e, { kind: 'check', t, status: 'compliant', checked, source: 'zoya_app', evidence: 'test fixture: a Zoya screen' }, today, new Date().toISOString()).entries;
  localStorage.setItem('shariah', JSON.stringify({ v: 1, entries: e })); localStorage.setItem('shariah_anchor', JSON.stringify(S.anchorOf(e))); }"""


async def to_dash(pg):
    # the daily brief and the ideas cards moved from the Search page to the Dashboard (stage 9 correction)
    await pg.click('#nav button:has-text("Home")')
    await pg.wait_for_selector('#page-dashboard section[aria-label="Your daily brief"]', timeout=8000)


async def page_with(ctx, base, price_date, storage=None, path='', stock=None, extra=None, patch=None, zoya=None):
    screen = json.load(open(os.path.join(FIX, 'screen.json')))
    index = json.load(open(os.path.join(FIX, 'index.json')))
    screen['priceDate'] = index['priceDate'] = price_date
    if patch:
        patch(screen)

    async def route(r):
        u = r.request.url
        for k, v in (extra or {}).items():
            if k in u:
                await r.fulfill(status=200, body=json.dumps(v), headers={'content-type': 'application/json'})
                return
        if u.endswith('data/screen.json') or 'data/screen.json?' in u:
            await r.fulfill(status=200, body=json.dumps(screen), headers={'content-type': 'application/json'})
        elif stock and re.search(r'/data/KO\.json', u):
            await r.fulfill(status=200, body=open(os.path.join(FIX, stock + '.json')).read(), headers={'content-type': 'application/json'})
        elif 'data/backtest-summary.json' in u:
            await r.fulfill(status=200, body=open(os.path.join(FIX, 'backtest-summary.json')).read(), headers={'content-type': 'application/json'})
        elif 'data/index.json' in u:
            await r.fulfill(status=200, body=json.dumps(index), headers={'content-type': 'application/json'})
        else:
            await r.fulfill(status=404, body='')
    pg = await ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    # a null, undefined or true/false child passed to the browser's own append() is printed as that word on the page,
    # so every test that checks for page errors also fails on one of these
    pg.on('console', lambda m: errs.append(m.text) if m.text.startswith('stray child') else None)
    await pg.add_init_script(STRAY_CHILD)
    await pg.add_init_script('window.__cxOpen = true; window.__cxCollapse = true;')  # concept match: collapsing is off by default; this test hook keeps the collapse code covered
    await pg.route(re.compile(r'.*(/data/|quotes\.json).*'), route)
    # the tests' default page is the Search page (?p=stock); the Dashboard, which is the real default landing, is covered by test/dashboard-page.test.py
    await pg.goto(base + '?selftest=1&p=stock')
    if storage is not None:
        await pg.evaluate('(s) => { localStorage.clear(); for (const [k, v] of Object.entries(s)) localStorage.setItem(k, JSON.stringify(v)); }', storage)
        if zoya:
            await pg.evaluate(SEED_LEDGER, [r[0] for r in screen['rows']] if zoya == 'all' else list(zoya))
        await pg.goto(base + '?selftest=1' + (path or '&p=stock'))
    await pg.wait_for_timeout(1200)
    return pg, errs


async def main():
    httpd, tmp = serve()
    base = f'http://127.0.0.1:{httpd.server_address[1]}/'
    fresh = weekday_back(1)
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(accept_downloads=True)

        # ---- journal arithmetic
        pg, errs = await page_with(ctx, base, fresh)
        r = await pg.evaluate("__sc.tradeCalc({entry: 100, shares: 10, stop: 95, fees: 2}, 110)")
        check(near(r['pnl'], 98) and near(r['pct'], 0.098) and near(r['R'], 1.96), f'open trade P/L after fees: {r}')
        r = await pg.evaluate("__sc.tradeCalc({entry: 100, shares: 10, stop: 95, fees: 2, closed: '2026-01-10', exit: 90, exitFees: 1})")
        check(near(r['pnl'], -103) and near(r['R'], -2.06), f'closed losing trade includes entry and exit fees: {r}')
        r = await pg.evaluate("__sc.tradeCalc({entry: 100, shares: 10, stop: 95}, null)")
        check(r['pnl'] is None and r['R'] is None, 'no current price gives no P/L (not zero)')
        r = await pg.evaluate("__sc.tradeCalc({entry: 100, shares: 10}, 120)")
        check(near(r['pnl'], 200) and r['R'] is None, 'trade without a stop has P/L but no R')
        s = await pg.evaluate("""__sc.journalStats([
            {entry: 100, shares: 10, stop: 95, fees: 0, closed: '2026-01-10', opened: '2026-01-01', exit: 110, exitFees: 0},
            {entry: 50, shares: 20, stop: 48, fees: 1, closed: '2026-02-10', opened: '2026-02-01', exit: 47, exitFees: 1}])""")
        check(near(s['pnl'], 100 - 62) and near(s['winRate'], 0.5) and near(s['pf'], 100 / 62) and s['days'] == 9, f"journal totals: pnl {s['pnl']}, win {s['winRate']}, pf {s['pf']}, days {s['days']}")

        # ---- holdings: repeated long-term buys of one stock are added together, at a weighted average cost with fees
        hd = await pg.evaluate("""__sc.holdingsFrom(
            [{t: 'MSFT', shares: 4, cost: 400, added: '2026-01-01'}, {t: 'NVDA', shares: 3, swing: true}],
            [{t: 'AAPL', setup: 'longterm', entry: 100, shares: 10, fees: 2, opened: '2026-03-01'},
             {t: 'AAPL', setup: 'longterm', entry: 130, shares: 5, fees: 1, opened: '2026-02-01'},
             {t: 'AAPL', setup: 'longterm', entry: 90, shares: 7, opened: '2026-01-15', closed: '2026-02-20', exit: 95},
             {t: 'MSFT', setup: 'longterm', entry: 300, shares: 1, opened: '2026-01-05'},
             {t: 'NVDA', setup: 'pullback', entry: 120, shares: 2, opened: '2026-03-02'},
             {t: 'KO', setup: 'breakout', entry: 60, shares: 5, opened: '2026-03-03'}])""")
        aapl = next((x for x in hd['lt'] if x['t'] == 'AAPL'), None)
        check(aapl is not None and aapl['shares'] == 15 and near(aapl['cost'], (1002 + 651) / 15) and aapl['since'] == '2026-02-01', f'two open long-term buys: shares added, average cost with fees, earliest date: {aapl}')
        msft = [x for x in hd['lt'] if x['t'] == 'MSFT']
        check(len(msft) == 1 and msft[0]['shares'] == 4 and msft[0]['cost'] == 400, 'the Watchlist position wins over a Journal buy of the same stock (no double count)')
        check(sorted((x['t'], x['shares']) for x in hd['sw']) == [('KO', 5), ('NVDA', 2)], f"swing positions: open swing trades, closed trades left out: {hd['sw']}")
        hp = await pg.evaluate("""__sc.holdingsFrom([], [{t: 'AMD', setup: 'pullback', entry: 100, shares: 3, opened: '2026-03-01', paper: true},
            {t: 'AAPL', setup: 'longterm', entry: 100, shares: 2, opened: '2026-03-01', paper: true}])""")
        check(not hp['lt'] and not hp['sw'], f'paper trades are practice: kept out of the portfolio: {hp}')

        # ---- the live-record gate: until it beats the S&P 500, swing signals are paper trades
        await pg.wait_for_timeout(300)
        check(await pg.evaluate("__sc.swingProven()") is False, 'live record not proven in the fixture (2 of 6 months, behind the index)')
        sn = await pg.evaluate("""__sc.swingNow({ setup: { setup: 'pullback', status: 'active', entry: 100, stop: 95, target1: 110, maxEntry: 101, fill: 'stop' }, asOf: '2026-10-26', market: { regime: 'up' } }, null, false)""")
        check(sn['title'].startswith('Paper trade only') and sn['tone'] == 'warn', f'a live buy signal is shown as a paper trade: {sn}')
        rc = await pg.evaluate("__sc.roundTripCost(250, 100)")
        check(near(rc['usd'], 0.9) and near(rc['pct'], 0.0036) and rc['plan'] == 'tiered', f'$250 at IBKR Tiered: about $0.90 to buy and sell: {rc}')
        tm = await pg.evaluate("[__sc.targetMix({horizon: 'long', drop: 'hold', time: 'mid', focus: 'half', hold: 'auto', swing: 'yes'}, false), __sc.targetMix({horizon: 'long', drop: 'hold', time: 'mid', focus: 'half', hold: 'auto', swing: 'yes'}, true)]")
        check(tm[0]['swing'] == 0 and near(tm[0]['core'] + tm[0]['stocks'] + tm[0]['safe'], 1) and any('paper trades only' in w for w in tm[0]['why']), f"not proven: no real money for swing trades: {tm[0]['swing']}, core {tm[0]['core']}")
        check(near(tm[1]['swing'], 0.1), 'proven: the usual 10% swing share')

        # ---- trade size: loss at the stop, and the risk limit (1% given explicitly; the approved default is 0.5%)
        z = await pg.evaluate("__sc.sizePosition(100, 95, 1000, 10000, 0.01)")
        check(near(z['shares'], 10) and near(z['loss'], 50) and near(z['maxPos'], 2000) and not z['overLimit'], f'$1,000 at 100 with a stop at 95: 10 shares, $50 at risk, at most $2,000: {z}')
        z = await pg.evaluate("__sc.sizePosition(100, 95, 3000, 10000, 0.01)")
        check(z['overLimit'], 'a position above the 1% risk size is flagged')
        z = await pg.evaluate("__sc.sizePosition(100, 99.5, 1000, 5000, 0.01)")
        check(near(z['maxPos'], 5000), 'a very tight stop never suggests more than the whole portfolio')
        check(await pg.evaluate("__sc.sizePosition(100, 100, 1000, 10000)") is None, 'a stop that is not below the entry gives no size')
        z = await pg.evaluate("__sc.sizePosition(100, 95, 1500, 10000)")
        check(near(z['maxPos'], 1000) and z['overLimit'], f'the approved default risks 0.5% a trade: at most $1,000 here, so $1,500 is flagged: {z}')

        # ---- trading costs used by the Portfolio page
        c = await pg.evaluate("__sc.tradeCost('LSE_USD', 300, 'fixed', 60)")
        check(near(c['usd'], 4) and near(c['pct'], 4 / 300), f'IBKR fixed, London in USD, $300: {c}')
        c = await pg.evaluate("__sc.tradeCost('OTHER', 300, 'fixed', 60)")
        check(c['usd'] is None, 'unknown market gives no cost figure (not zero)')

        # ---- backup merge
        m = await pg.evaluate("""__sc.mergeBackup(
            {journal: {v: 1, trades: [{id: 'a', t: 'AAPL', entry: 1, shares: 1}]}, watch: {v: 1, items: [{t: 'AAPL', shares: 3}]}, advisor: {v: 1, profile: {x: 1}, other: [{id: 'o1', sym: 'ISDW'}], hp: {}}},
            {trades: [{id: 'a', t: 'AAPL', entry: 9, shares: 9}, {id: 'b', t: 'MSFT', entry: 2, shares: 2}, {id: 'c', t: 'KO', entry: 2, shares: 0}],
             extra: {watch: {items: [{t: 'AAPL', shares: 99}, {t: 'MSFT', shares: 1}]}, advisor: {profile: {x: 2}, other: [{id: 'o1', sym: 'X'}, {id: 'o2', sym: 'SKUK'}], hp: {MSFT: 'long'}}}})""")
        check(m['added'] == {'trades': 1, 'watch': 1, 'holdings': 1}, f"merge adds only missing records: {m['added']}")
        check(m['journal']['trades'][0]['entry'] == 1 and m['watch']['items'][0]['shares'] == 3 and m['advisor']['profile'] == {'x': 1}, 'merge never overwrites what is on the device')
        check(len(m['journal']['trades']) == 2, 'merge rejects a trade with zero shares and keeps no duplicates')
        await pg.close()

        # ---- backup file round trip through the page (save, wipe the browser, load)
        storage = {
            'journal': {'v': 1, 'trades': [{'id': 't1', 't': 'AAPL', 'opened': '2026-01-02', 'entry': 200, 'shares': 2, 'stop': 190, 'fees': 1, 'setup': 'pullback'}], 'backup': None},
            'watch': {'v': 1, 'items': [{'t': 'MSFT', 'added': '2026-01-01', 'shares': 4, 'cost': 400}], 'snap': None, 'prev': None},
            'advisor': {'v': 1, 'profile': None, 'coreName': 'ISDW', 'core': None, 'safe': None, 'hp': {}, 'other': [{'id': 'o1', 'sym': 'ISDW', 'kind': 'fund', 'market': '', 'shares': 10, 'value': 700}]},
        }
        pg, errs = await page_with(ctx, base, fresh, storage, '#')
        await pg.click('#nav button:has-text("Journal")')
        await pg.wait_for_timeout(800)
        async with pg.expect_download() as dl:
            await pg.click('button:has-text("Save backup")')
        path = await (await dl.value).path()
        saved = json.load(open(path))
        check(saved['trades'][0]['id'] == 't1' and saved['extra']['watch']['items'][0]['t'] == 'MSFT' and saved['extra']['advisor']['other'][0]['id'] == 'o1', 'backup file holds journal, watchlist and portfolio holdings')
        await pg.evaluate('localStorage.clear()')
        await pg.reload()
        await pg.wait_for_timeout(800)
        await pg.click('#nav button:has-text("Journal")')
        await pg.wait_for_timeout(600)
        await pg.set_input_files('#page-journal input[type=file]', path)
        await pg.wait_for_timeout(800)
        back = await pg.evaluate("({j: JSON.parse(localStorage.getItem('journal')), w: JSON.parse(localStorage.getItem('watch')), a: JSON.parse(localStorage.getItem('advisor'))})")
        check(back['j']['trades'][0]['entry'] == 200 and back['w']['items'][0]['shares'] == 4 and back['a']['other'][0]['shares'] == 10, 'restore brings back trades, owned shares and holdings')
        check(not errs, f'no page errors during backup round trip {errs}')
        await pg.close()

        # ---- portfolio: missing prices and duplicate positions are stated, not hidden
        prof = {'horizon': 'long', 'drop': 'hold', 'time': 'mid', 'focus': 'half', 'hold': 'auto', 'swing': 'yes', 'broker': 'tiered', 'monthlyAed': 1000}
        storage = {
            'watch': {'v': 1, 'items': [{'t': 'ZZZZ', 'added': '2026-01-01', 'shares': 5, 'cost': 10}, {'t': 'AAPL', 'added': '2026-01-01', 'shares': 2, 'cost': 150}], 'snap': None, 'prev': None},
            'journal': {'v': 1, 'trades': [{'id': 's1', 't': 'AAPL', 'opened': '2026-01-02', 'entry': 200, 'shares': 2, 'stop': 190, 'setup': 'pullback'}], 'backup': None},
            'advisor': {'v': 1, 'profile': prof, 'coreName': 'ISDW', 'core': None, 'safe': None, 'hp': {}, 'other': [{'id': 'o9', 'sym': 'XYZ', 'kind': 'stock', 'market': 'LSE_GBP', 'shares': None, 'value': None}]},
        }
        pg, errs = await page_with(ctx, base, fresh, storage, '#')
        await pg.click('#nav button:has-text("Portfolio")')
        await pg.wait_for_timeout(1500)
        labels = await pg.evaluate("[...document.querySelectorAll('#page-advisor > section.card')].map((x) => x.getAttribute('aria-label')).slice(0, 4)")
        check(labels == ['About you', 'Your target mix', 'Best halal funds for you', 'This month'], f'core first on the Portfolio page: {labels}')
        mix = await pg.inner_text('section[aria-label="Your target mix"]')
        check('Swing trades' not in mix.split('With ')[0] and 'paper trades only' in mix, 'no swing share while the live record is unproven, and the page says why')
        txt = await pg.inner_text('section[aria-label="Your portfolio now"]')
        check('No current price for ZZZZ' in txt, 'holding without a price is flagged as valued at cost')
        check('No price and no value for XYZ' in txt, 'holding with no price and no value is flagged as $0')
        check('counted twice' in txt, 'a stock held and also open as a swing trade is flagged')
        check(not errs, f'no page errors on the Portfolio page {errs}')
        await pg.close()

        # ---- watchlist portfolio check: a position without a price is named, not silently dropped
        storage = {'watch': {'v': 1, 'items': [{'t': 'ZZZZ', 'added': '2026-01-01', 'shares': 5, 'cost': 10}, {'t': 'AAPL', 'added': '2026-01-01', 'shares': 2, 'cost': 150}], 'snap': None, 'prev': None}}
        pg, errs = await page_with(ctx, base, fresh, storage, '#')
        await pg.click('#nav button:has-text("Watchlist")')
        await pg.wait_for_timeout(1200)
        txt = await pg.inner_text('section[aria-label="Portfolio check"]')
        check('No current price for ZZZZ' in txt and 'left out' in txt and '$684' in txt, f'watchlist check names the unpriced holding and values the rest: {txt[:160]!r}')
        check(not errs, f'no page errors on the Watchlist page {errs}')
        await pg.close()

        # ---- track record: the setups are compared with random entries and the S&P 500, after the same costs
        pg, errs = await page_with(ctx, base, fresh)
        await pg.click('#nav button:has-text("Journal")'); await pg.click('#subnav button[data-page="record"]')
        await pg.wait_for_timeout(1200)
        txt = await pg.inner_text('section[aria-label="Against simple alternatives"]')
        check('+0.56%' in txt and '+1.51%' in txt and '+1.42%' in txt, 'benchmark card shows trades and random entries net of 0.2% and SPY')
        check('made less than buying the same stocks on a random day' in txt, 'benchmark card says plainly when the setups lose to random entries')
        txt = await pg.inner_text('section[aria-label="As a portfolio"]')
        check('+1.8%' in txt and '+11.3%' in txt and 'price only, like the trades' in txt and 'counted on neither side' in txt and 'grew more slowly than' in txt, 'portfolio card: growth and worst fall against SPY, prices only on both sides, and says so')
        live = await pg.inner_text('section[aria-label="Live record"]')
        check('Real money: not yet' in live and '320 trades over 2 months have each been followed for 20 trading days' in live, f'the live record says swing signals are not yet for real money, with the numbers: {live[:240]!r}')
        check('NOT PROVEN, PAPER TRADING ONLY' in live and 'Time and trade count alone never qualify' in live, f'the live record shows the NOT PROVEN banner and the gate: {live[:300]!r}')
        check(not errs, f'no page errors on the Record page {errs}')
        await pg.close()

        # ---- live record with a young log: nothing followed for 20 days yet, and early closes lean towards losses
        pg, errs = await page_with(ctx, base, fresh)
        LF = ['ticker', 'signal', 'setup', 'score', 'entry', 'maxEntry', 'stop', 't1', 't2', 'fill', 'verdict', 'shariah', 'regime', 'version',
              'status', 'fillDate', 'fillPx', 'exitDate', 'exitPx', 'R', 'riskPct', 'hitT1', 'days', 'rs', 'hR']

        def lrec(t, status, R):
            r = dict.fromkeys(LF)
            r.update(ticker=t, signal='2026-10-15', setup='pullback', shariah='pass', status=status, fillDate='2026-10-16', fillPx=100,
                     exitDate='2026-10-19' if status == 'closed' else None, exitPx=95 if status == 'closed' else 101, R=R, riskPct=0.05, days=1)
            return [r[k] for k in LF]
        young = {'version': 1, 'started': '2026-10-15', 'updated': '2026-10-23', 'fields': LF, 'lapsed': 0, 'archived': {'n': 0, 'wins': 0, 'sumR': 0},
                 'records': [lrec('AAA', 'closed', -1), lrec('BBB', 'closed', -1), lrec('CCC', 'open', 0.2), lrec('DDD', 'open', 0.1), lrec('EEE', 'open', -0.3)],
                 'proof': {'n': 0, 'months': 0, 'needMonths': 6, 'horizon': 20, 'waiting': 5, 'cost': 0.002, 'since': '2026-10-15',
                           'avgTrade': None, 'avgSpy': None, 'avgDiff': None, 'ciLow': None, 'ciHigh': None, 'proven': False}}

        async def sig_route(r):
            await r.fulfill(status=200, body=json.dumps(young), headers={'content-type': 'application/json'})
        await pg.route('**/data/signals.json*', sig_route)
        await pg.click('#nav button:has-text("Journal")'); await pg.click('#subnav button[data-page="record"]')
        await pg.wait_for_timeout(1200)
        live = await pg.inner_text('section[aria-label="Live record"]')
        check('No trade has been followed for 20 trading days yet (5 are on the way)' in live, f'young log: nothing measured yet, and how many trades are on the way: {live[:240]!r}')
        check('3 trades are still open' in live and 'losing trades tend to finish first' in live, 'young log: warns that early closes lean towards losses')
        check(not errs, f'no page errors on the Record page with a young log {errs}')
        await pg.close()

        # ---- Terminal page: dense watchlist table and detail pane
        pg, errs = await page_with(ctx, base, fresh, None, '')
        await pg.goto(base + '?p=terminal')
        await pg.evaluate('localStorage.clear()')
        await pg.goto(base + '?p=terminal')
        for wdt in (320, 390, 430, 1200):
            await pg.set_viewport_size({'width': wdt, 'height': 800}); await pg.wait_for_timeout(400)
            check(await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), f'terminal: no sideways scroll at {wdt}px')
        await pg.set_viewport_size({'width': 390, 'height': 800})
        await pg.wait_for_timeout(1500)
        tm = await pg.inner_text('#page-terminal')
        check('Terminal' in tm and 'Market trend' in tm and 'KO' in tm and 'Open the full analysis' in tm, f'terminal: strip, table and detail pane: {tm[:200]!r}')
        check(not re.search(r'\b(BUY|SELL|WAIT)\b', tm) and 'NaN' not in tm and 'undefined' not in tm and 'null' not in tm, 'terminal: no verdict words or stray values')
        rt0 = await pg.inner_text('#page-terminal section[aria-label="Interest rates"]')
        check('not available right now' in rt0, f'rates: a missing file says so plainly: {rt0[:100]!r}')
        await pg.click('#page-terminal th button:has-text("Price")'); await pg.wait_for_timeout(200)
        first = await pg.inner_text('#page-terminal tbody tr:first-child td:first-child')
        await pg.click('#page-terminal th button:has-text("Price")'); await pg.wait_for_timeout(200)
        first2 = await pg.inner_text('#page-terminal tbody tr:first-child td:first-child')
        check(first != first2, f'terminal: sorting by a heading flips the order ({first} then {first2})')
        await pg.click('#page-terminal tbody tr:last-child'); await pg.wait_for_timeout(200)
        pn = await pg.inner_text('#page-terminal section[aria-label="Stock details"]')
        check('Quality score' in pn and 'Fair value estimate' in pn and 'without a call to buy or sell' in pn, f'terminal: tapping a row fills the detail pane: {pn[:120]!r}')
        check(not errs, f'no page errors on the terminal page {errs}')
        await pg.close()

        # ---- rates strip on the Terminal page and the Dashboard
        RATES = {'v': 1, 'source': 'US Treasury, daily par yield curve', 'asOf': fresh, 'y3m': 4.35, 'y2y': 4.69, 'y10y': 4.94, 'prev': {'asOf': fresh, 'y3m': 4.34, 'y2y': 4.61, 'y10y': 4.85}}
        pg, errs = await page_with(ctx, base, fresh, None, '', None, {'data/rates.json': RATES})
        await pg.set_viewport_size({'width': 390, 'height': 800})
        await pg.goto(base + '?p=terminal'); await pg.wait_for_timeout(1500)
        rt = await pg.inner_text('section[aria-label="Interest rates"]')
        check('4.35%' in rt and '4.69%' in rt and '4.94%' in rt and 'normal curve' in rt and 'Source: US Treasury' in rt and '+0.08 pts' in rt, f'rates: three yields, change, curve shape, source: {rt[:240]!r}')
        check(not re.search(r'\b(BUY|SELL|WAIT)\b', rt) and 'NaN' not in rt and 'undefined' not in rt and 'null' not in rt, 'rates: no verdict words or stray values')
        check(await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'rates: no sideways scroll at 390px')
        await pg.goto(base + '?p=dashboard'); await pg.wait_for_timeout(2500)
        check(await pg.locator('#page-dashboard section[aria-label="Interest rates"]').count() == 1, 'rates: the strip is on the Dashboard too')
        check(await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'rates: dashboard has no sideways scroll at 390px')
        check(not errs, f'no page errors with the rates strip {errs}')
        await pg.close()

        # ---- stock page: compared with peers (screen.json numbers only)
        def add_peers(scr):
            ko = next(r for r in scr['rows'] if r[0] == 'KO')
            F = scr['fields']
            for i in range(10):
                r = list(ko)
                r[F.index('ticker')] = f'PEER{i}'
                r[F.index('pe')] = 10.0 + i * 3
                r[F.index('pfcf')] = 12.0 + i * 3
                r[F.index('roic')] = 0.05 + i * 0.02
                r[F.index('revGrowth')] = 0.01 * i
                r[F.index('fcfMargin')] = 0.05 + i * 0.01
                scr['rows'].append(r)
            kr = next(r for r in scr['rows'] if r[0] == 'KO')
            kr[F.index('pe')] = 12.0; kr[F.index('pfcf')] = 40.0; kr[F.index('roic')] = 0.5; kr[F.index('revGrowth')] = 0.05; kr[F.index('fcfMargin')] = 0.2
        pg, errs = await page_with(ctx, base, fresh, None, '', 'stock-ok', patch=add_peers)
        await pg.set_viewport_size({'width': 390, 'height': 844})
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1800)
        pc = await pg.inner_text('section[aria-label="Compared with peers"]')
        check('Against 10 other companies' in pc and 'Price to earnings' in pc and 'peer median' in pc.lower(), f'peers card: group size and table: {pc[:260]!r}')
        check('Lower than most peers' in pc and 'Higher than most peers' in pc and 'Stronger than most peers' in pc and 'Closest in size' in pc, 'peers card: plain wording for each side')
        check('not a call to buy or sell' in pc and not re.search(r'\b(BUY|SELL|WAIT)\b', pc) and 'NaN' not in pc and 'undefined' not in pc and 'null' not in pc, 'peers card: education wording, no stray values')
        check(await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'peers card: no sideways scroll at 390px')
        check(not errs, f'no page errors with the peers card {errs}')
        await pg.close()

        # ---- stock page: accounting red flags card (own file, own wording, no verdict words)
        rfd = {'ok': True, 'v': 1, 'fyEnd': '2025-12-31', 'peerLabel': 'companies with SIC code starting 20 in this run', 'wording': 'Unusual vs peers, read the filing.',
               'checks': [{'key': 'conv', 'title': 'Cash vs profit', 'value': 0.62, 'peers': 12, 'rank': 0.05, 'unusual': True},
                          {'key': 'accruals', 'title': 'Accruals ratio', 'value': 0.031, 'peers': 12, 'rank': 0.5, 'unusual': False},
                          {'key': 'recGap', 'title': 'Receivables vs sales', 'value': None, 'note': 'Receivables or sales not reported in the SEC filings, so unknown.'}],
               'benford': {'mad': 0.01, 'n': 900, 'note': 'Footnote only. Many honest companies differ from this pattern, and it proves nothing alone.'}}
        pg, errs = await page_with(ctx, base, fresh, None, '', 'stock-ok', {'data/redflags/KO.json': rfd})
        await pg.set_viewport_size({'width': 390, 'height': 844})
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1500)
        rf = await pg.inner_text('section[aria-label="Accounting red flags"]')
        check('Cash flow was 62% of net profit' in rf and 'Unusual vs peers, read the filing.' in rf and 'In line with peers.' in rf and 'so unknown' in rf, f'red flags: figures and peer wording: {rf[:300]!r}')
        check('Footnote' in rf and 'Not a call to buy or sell' in rf and 'NaN' not in rf and 'undefined' not in rf and 'null' not in rf, 'red flags: footnote, education wording, no stray values')
        check(not re.search(r'\b(BUY|SELL|WAIT)\b', rf) and 'fraud' not in rf.lower() and 'manipulat' not in rf.lower(), 'red flags: no verdict or accusation words')
        check(await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'red flags: no sideways scroll at 390px')
        check(not errs, f'no page errors with the red flags card {errs}')
        await pg.close()

        # ---- stock page: the data-quality line, and a withheld verdict when the data is not reliable
        pg, errs = await page_with(ctx, base, fresh, None, '', 'stock-unreliable')
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1500)
        txt = await pg.inner_text('section[aria-label="Verdict in detail"]')
        check('No verdict' in txt and 'Insufficient data' in txt and 'capital spending looks incomplete' in txt.lower(), 'unreliable data: verdict withheld and the reason shown')
        lt = await pg.inner_text('section[aria-label="Long-term entry and exit"]')
        check('No price levels' in lt, 'unreliable data: no buy or sell price levels')
        cu = await pg.inner_text('section[aria-label="Case for and against"]')
        check('no case is shown' in cu, 'unreliable data: no case for or against is shown')
        check(not errs, f'no page errors on an unreliable stock page {errs}')
        await pg.close()
        pg, errs = await page_with(ctx, base, fresh, None, '', 'stock-ok')
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1500)
        txt = await pg.inner_text('section[aria-label="Verdict in detail"]')
        check('High confidence in the data' in txt and 'Strong buy candidate' in txt, 'clean data: verdict kept, data quality high')
        act = await pg.inner_text('section.card.act')
        check('null' not in act and 'undefined' not in act, f'"What to do now" with fresh data shows no stray "null": {act[:160]!r}')
        check('Close of Mar 14, 2025' in act, f'without chart data the date comes from "close on 2025-03-14" (it used to be blank, which also hid live prices): {act[:60]!r}')
        # the company hero: verdict and halal chips with confidence, and the four key bars (replaces the old summary card)
        sm = await pg.inner_text('.vh-chips') + '\n' + await pg.inner_text('.vh-bars')  # concept match: chips and bars moved from the header into the flat Price and trend card
        sml = sm.lower()
        check('halal' in sml and 'tool\u2019s screen' in sml and 'quality' in sml and '88/100' in sm and 'financial health' in sml and 'under' in sm and 'high confidence' in sml, f'hero shows the verdict, halal status, quality, health, fair value and confidence: {sm[:250]!r}')
        tr = await pg.inner_text('section[aria-label="Data trail"]')
        check('Data trail and confidence' in tr and 'Price' in tr and 'Financial statements' in tr and 'end-of-day, not live' in tr, f'data trail card shows price and statement age: {tr[:400]!r}')
        check('changes no score or limit' in tr and not any(w in tr for w in ['BUY', 'SELL', 'WAIT']), 'data trail card: no verdict words, no number changes')
        vd = await pg.inner_text('section[aria-label="Valuation detail"]')
        check('Valuation detail' in vd and '$79.84' in vd and 'With a 15% margin of safety' in vd and 'is below your range' in vd and 'Three five-year pictures' in vd, f'valuation card: range, sensitivity centre equals the stored fair value, scenarios: {vd[:600]!r}')
        check(all(w in vd for w in ['Bear', 'Buy below', 'Estimate', 'Bull', 'Price', '$50.59', '$67.87', '$110.21', '$50.00']), f'valuation card: the range bar marks bear, buy below, estimate, bull and price: {vd[:400]!r}')
        fvf = await pg.evaluate("""() => { const t = document.querySelector('.fvf-track'); if (!t) return null; return [...t.querySelectorAll('.fvf-z, .fvf-m')].map((e) => e.className); }""")
        check(fvf and len(fvf) == 5 and sum('fvf-z' in c for c in fvf) == 3 and sum('fvf-m' in c for c in fvf) == 2, f'valuation range bar: three zones plus buy-below and price markers: {fvf}')
        fvfL = await pg.evaluate("""() => [...document.querySelectorAll('.fvf-lb')].map((e) => e.style.top)""")
        check(len(fvfL) == 5 and '31px' in fvfL, f'valuation range bar: labels stagger over two rows so they do not overlap: {fvfL}')
        await pg.click('section[aria-label="Valuation detail"] button[data-m="0.35"]')
        vd2 = await pg.inner_text('section[aria-label="Valuation detail"]')
        check('With a 35% margin of safety' in vd2 and '$51.90' in vd2, f'valuation card: the selector changes the range only: {vd2[:300]!r}')
        check(not any(w in vd2.replace('Buy below', '') for w in ['BUY', 'SELL', 'WAIT', 'Buy', 'Sell']), 'valuation card: no verdict words (the fixed Buy below level label excepted)')
        await pg.click('section[aria-label="Valuation detail"] button[data-m="0.15"]')
        await pg.set_viewport_size({'width': 390, 'height': 844})
        await pg.wait_for_timeout(300)
        for vw in (320, 390, 430):
            await pg.set_viewport_size({'width': vw, 'height': 844})
            await pg.wait_for_timeout(300)
            clipped = await pg.evaluate("""() => { const c = document.querySelector('section[aria-label="Valuation detail"]'); const r = c.getBoundingClientRect(); const bad = []; c.querySelectorAll('*').forEach((e) => { const b = e.getBoundingClientRect(); if (b.width && b.right > r.right + 1) bad.push(e.tagName + ' ' + (e.textContent || '').slice(0, 20)); }); return bad.slice(0, 5); }""")
            check(not clipped, f'valuation card: nothing is cut off at the right edge at {vw}px: {clipped}')
        await pg.set_viewport_size({'width': 390, 'height': 844})
        await pg.wait_for_timeout(300)
        check(await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'summary card: no sideways scroll at 390px')
        cs = await pg.inner_text('section[aria-label="Case for and against"]')
        check('Quality score 88/100' in cs and 'Financial health 88/100' in cs and 'under the fair value estimate' in cs and 'Cash profit is 20% of sales' in cs and 'Growth 10% a year' in cs and 'Passes the tool’s halal screen' in cs, f'case for: each point shows its figure: {cs[:300]!r}')
        check('Case against' in cs and 'Nothing on these rules' in cs and 'Not a call to buy or sell' in cs and 'undefined' not in cs and 'NaN' not in cs, 'case against: empty on these rules, education wording, no stray values')
        check('Tap a point for the numbers behind it' in cs, 'case card: says the points open')
        ev_sums = pg.locator('section[aria-label="Case for and against"] li.ev details summary')
        check(await ev_sums.count() >= 4, f'case card: the points are expandable: {await ev_sums.count()}')
        await ev_sums.first.click()
        ev_txt = await pg.inner_text('section[aria-label="Case for and against"] li.ev .ev-b')
        check('Return on capital, 2024' in ev_txt and '18.5%' in ev_txt and 'of 6 filed' in ev_txt and 'Gross margin' not in ev_txt, f'evidence shows the figures behind the point and skips a missing one: {ev_txt[:220]!r}')
        check('NaN' not in ev_txt and 'undefined' not in ev_txt and 'null' not in ev_txt, 'evidence: no stray values')
        check('null' not in sm and 'undefined' not in sm and 'NaN' not in sm, 'hero: no stray null, undefined or NaN')
        rf0 = await pg.inner_text('section[aria-label="Accounting red flags"]')
        pc0 = await pg.inner_text('section[aria-label="Compared with peers"]')
        check('Too few similar companies' in pc0, f'peers card: says so when there are too few peers: {pc0[:120]!r}')
        check('No accounting screen for this company yet' in rf0, f'red flags: a missing file says so plainly: {rf0[:120]!r}')
        check(not errs, f'no page errors on a normal stock page {errs}')
        wd = await pg.evaluate("() => { const f = window.__sc.weekdaysStrictlyBetween; return [f('2026-11-25', '2026-11-28'), f('2026-11-20', '2026-11-25'), f('2026-12-23', '2026-12-28'), f('2026-11-27', '2026-11-27')]; }")
        check(wd == [1, 2, 1, 0], f'stale guard: US market holidays are not counted as missed updates (Thanksgiving, Christmas): {wd}')
        pf = await pg.evaluate("""() => { const P = window.__sc.profileOf; const tags = (d) => P(d).map((x) => x.tag);
          const big = { marketCap: 90e9, price: 70, labels: { quality: { score: 80 }, growth: { rate: 0.12 } }, keyNumbers: { netIncome: 5e9, fcf: 4e9 }, fairValue: { base: 100 }, dividends: { pays: true, yield: 0.03, yearsPaid: 10 }, industry: 'services-prepackaged-software', history: [] };
          const loss = { marketCap: 3e9, price: 10, labels: { quality: { score: 40 }, growth: { rate: -0.05 } }, keyNumbers: { netIncome: -1e8, fcf: -5e7 }, industry: 'crude petroleum and natural gas', history: [{ netIncome: 2e8 }, { netIncome: -1e8 }] };
          const turn = { marketCap: 3e9, price: 10, labels: { quality: { score: 60 }, growth: { rate: 0.05 } }, keyNumbers: { netIncome: -1e8, fcf: -5e7 }, history: [{ netIncome: 2e8 }, { netIncome: -1e8 }] };
          return [tags(big), tags(loss), tags(turn), tags({}), tags({ verdict: { code: 'UNRELIABLE' }, marketCap: 9e10 })]; }""")
        check(pf == [['Blue chip', 'Growth', 'Value', 'Dividend / income'], ['Cyclical', 'Speculative'], ['Turnaround'], [], []], f'profile tags follow the fixed rules and give nothing for missing or unreliable data: {pf}')
        check(not await pg.query_selector('.profile') and await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'profile tags are folded into the hero chips: no separate profile row, no sideways scroll')
        await pg.close()
        # live price: headline and lists use the Finnhub relay only while it is fresh; scores stay on the close
        import time as _time
        def relay(age, is_open=True):
            now = int(_time.time())
            return {'source': 'Finnhub', 'fetchedAt': now, 'market': {'isOpen': is_open, 'session': 'regular', 'holiday': None, 't': now},
                    'quotes': {'KO': {'c': 71.23, 'd': 1.0, 'dp': 1.42, 'h': 72, 'l': 70, 'o': 70.5, 'pc': 70.23, 't': now - age}, 'AAPL': {'c': 300.0, 'd': 1.0, 'dp': 0.3, 'h': 301, 'l': 299, 'o': 299.5, 'pc': 299.0, 't': now - age}}, 'missing': [], 'stale': []}
        for label, rl, want_live in [('fresh', relay(20), True), ('old trade', relay(600), False), ('market closed', relay(20, False), False)]:
            pg, errs = await page_with(ctx, base, fresh, {'watch': {'items': [{'t': 'KO', 'added': '2026-11-01'}]}}, '', 'stock-ok')
            def _mk(body):
                async def _relay(r, *_):
                    await r.fulfill(status=200, body=json.dumps(body), headers={'content-type': 'application/json', 'access-control-allow-origin': '*'})
                return _relay
            await pg.route('**/stock-quotes-relay.*/**', _mk(rl))
            await pg.set_viewport_size({'width': 390, 'height': 844})
            await pg.goto(base + '?selftest=1&t=KO')
            await pg.wait_for_timeout(2500)
            head = await pg.inner_text('.co .px')
            if want_live:
                check('$71.23' in head and 'live ' in head and '+1.4%' in head and 'Live, Finnhub' not in head, f'live price ({label}): headline price and day change are live: {head!r}')
                rt = await pg.inner_text('.rt-line')
                ds = await pg.inner_text('.data-status')
                check('Live prices' in ds and 'STALE' not in ds, f'live relay: the status bar says live prices and no stale warning: {ds[:160]!r}')
                px = await pg.evaluate("(() => { const m = document.querySelector('.px .m'); const co = document.querySelector('.co .meta'); if (!m || !co) return null; const a = m.getBoundingClientRect(), b = co.getBoundingClientRect(); return !(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top); })()")
                check(px is True, 'live price pill does not overlap the ticker line at 390px')
                check('Scores and signals use the last daily close' in rt, 'live price: the page says scores use the last daily close')
            else:
                check(head.split('\n')[0] == '$50.00' and 'live ' not in head.split('\n')[1].lower(), f'live price ({label}): headline falls back to the close: {head!r}')
            check(await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), f'live price ({label}): no sideways scroll')
            await pg.goto(base + '?p=watchlist')
            await pg.wait_for_timeout(2500)
            lst = await pg.inner_text('#page-watchlist')
            if want_live:
                check('$71.23' in lst and 'live price from Finnhub' in lst, 'live price: the Watchlist row shows the live price with its note')
            else:
                check('$71.23' not in lst, f'live price ({label}): the Watchlist row stays on the close')
            check(not errs, f'no page errors ({label}) {errs[:2]}')
            await pg.close()
        pg, errs = await page_with(ctx, base, fresh, None, '', 'stock-ok')
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1000)
        await pg.close()
        # the Technical tab with a full chart file, written by the site's own engine (test/make-tech-fixture.mjs), every section open
        tech_ok = json.load(open(os.path.join(FIX, 'tech-ok.json')))
        pg, errs = await page_with(ctx, base, fresh, None, '', 'stock-ok', {'data/tech/KO.json': tech_ok})
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1500)
        await pg.locator('button:has-text("Technical")').first.click()
        await pg.wait_for_timeout(1200)
        for det in await pg.locator('#page-stock details summary').all():
            try:
                await det.click(timeout=800)
            except Exception:
                pass
        await pg.wait_for_timeout(400)
        tt = await pg.inner_text('#page-stock')
        check('Signals' in tt and 'Close of Nov 2, 2026' in tt and not re.search(r'\bnull\b|\bundefined\b|\bNaN\b', tt), f'Technical tab: signals and the chart date shown, no missing values printed: {tt[:120]!r}')
        tr = pg.locator('#page-stock section[aria-label="Trend in plain words"]')
        trt = (await tr.inner_text()) if await tr.count() else ''
        check(await tr.count() == 1 and any(x in trt for x in ('Above its', 'Below its', 'not available')), f'Technical tab: the trend is stated in one plain sentence: {trt[:160]!r}')
        sw = pg.locator('#page-stock section[aria-label="Swing trade plan"]')
        check(await sw.count() == 1 and await sw.locator(':scope > .cx-body').evaluate('e=>!e.hidden'), 'Technical tab: the swing plan is open by default')
        swt = (await sw.inner_text()) if await sw.count() else ''
        check('NOT PROVEN, PAPER TRADING ONLY' in swt and 'Approximately 4 in 10 trades win. Losing streaks are normal.' in swt and ('chart resistance' in swt or 'standard 2R' in swt), f'Technical tab: proof banner, win-rate line and target source shown: {swt[:300]!r}')
        check(not errs, f'no page errors on the Technical tab {errs}')
        await pg.close()
        # owner-approved rules: a setup that needed a stop wider than 10% is shown as no trade, with the stop left as it was
        tech_nt = json.loads(json.dumps(tech_ok)); tech_nt['setup'].update({'status': 'none', 'noTrade': 'NO TRADE: required stop exceeds 10%.', 'blocked': {'rule': 'stop', 'was': 'active'}, 'riskPct': 0.13})
        pg, errs = await page_with(ctx, base, fresh, None, '', 'stock-ok', {'data/tech/KO.json': tech_nt})
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1500)
        await pg.locator('button:has-text("Technical")').first.click()
        await pg.wait_for_timeout(1200)
        nt = await pg.inner_text('#page-stock section[aria-label="Swing trade plan"]')
        check('NO TRADE: required stop exceeds 10%.' in nt and 'Log it as a paper trade' not in nt and 'Buy-stop trigger' not in nt, f'Technical tab: a stop wider than 10% shows no trade and no plan: {nt[:300]!r}')
        check(not errs, f'no page errors on the no-trade plan {errs}')
        await pg.close()
        tech_uv = json.loads(json.dumps(tech_ok)); tech_uv['setup'].update({'status': 'active', 'setup': 'pullback', 'earningsUnverified': True})
        pg, errs = await page_with(ctx, base, fresh, None, '', 'stock-ok', {'data/tech/KO.json': tech_uv})
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1500)
        await pg.locator('button:has-text("Technical")').first.click()
        await pg.wait_for_timeout(1200)
        uv = await pg.inner_text('#page-stock section[aria-label="Swing trade plan"]')
        check('Earnings unverified' in uv, f'Technical tab: unreadable earnings data shows an unverified warning: {uv[:200]!r}')
        await pg.close()

        # stage 10: the trade calculator used to share the storage key "portfolio" with the Portfolio ledger, and opening the
        # Technical tab overwrote the whole ledger with a number. The ledger must come through untouched.
        pg, errs = await page_with(ctx, base, fresh, None, '', 'stock-ok', {'data/tech/KO.json': tech_ok})
        seed = """() => { const P = window.__sc.portfolio; const today = (new Date()).toISOString().slice(0,10);
          let e = []; const a = (f) => { const r = P.appendPortfolio(e, f, today, new Date().toISOString()); if (!r.ok) throw new Error(r.errors.join()); e = r.entries; };
          a({kind:'deposit', date: today, amount: 5000}); a({kind:'buy', t:'KO', date: today, shares: 10, price: 60, fees: 0});
          localStorage.setItem('portfolio', JSON.stringify({v:1, entries: e})); localStorage.setItem('portfolio_anchor', JSON.stringify(window.__sc.shariah.anchorOf(e)));
          localStorage.setItem('recent', JSON.stringify({not: 'a list'})); return localStorage.getItem('portfolio'); }"""
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(800)
        ledger_before = await pg.evaluate(seed)
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1200)
        await pg.locator('button:has-text("Technical")').first.click()
        await pg.wait_for_timeout(1000)
        for val in ('40000', '0'):
            await pg.locator('.calc input').nth(1).fill(val)
            await pg.wait_for_timeout(300)
        ledger_after = await pg.evaluate("localStorage.getItem('portfolio')")
        check(ledger_after == ledger_before, 'opening and using the trade calculator leaves the Portfolio ledger byte-for-byte unchanged')
        calc_key = await pg.evaluate("localStorage.getItem('calcPortfolio')")
        check(calc_key == '0', f'the calculator keeps its own value under its own key: {calc_key!r}')
        check(not errs, f'no page errors with a damaged "recent" value {errs}')
        await pg.close()
        # an old plain number saved by the calculator before stage 10 is still picked up, and an object (the ledger) is never read as an amount
        for legacy, want in (('40000', '40000'), (json.dumps({'v': 1, 'entries': []}), '')):
            pg, errs = await page_with(ctx, base, fresh, {'portfolio': json.loads(legacy)}, '', 'stock-ok', {'data/tech/KO.json': tech_ok})
            await pg.goto(base + '?selftest=1&t=KO')
            await pg.wait_for_timeout(1200)
            await pg.locator('button:has-text("Technical")').first.click()
            await pg.wait_for_timeout(800)
            got = await pg.evaluate("[...document.querySelectorAll('.calc input')].map(i=>i.value)[1]")
            check(got == want, f'calculator reads a legacy {legacy[:20]} as {want!r}: got {got!r}')
            check(await pg.evaluate("localStorage.getItem('portfolio')") == legacy.replace(' ', ''), 'and the "portfolio" key is not rewritten')
            await pg.close()

        # ---- stage 10, ledger anchors: an add must not re-save the anchor over entries that were cut off the end
        ANCHOR_SEED = """() => { const S = window.__sc; const today = (() => { const n = new Date(); return new Date(n.getTime() - n.getTimezoneOffset() * 60000).toISOString().slice(0, 10); })(); const now = new Date().toISOString();
          let e = []; const a = (f) => { const r = S.portfolio.appendPortfolio(e, f, today, now); if (!r.ok) throw new Error(r.errors.join()); e = r.entries; };
          a({ kind: 'deposit', date: today, amount: 5000 }); a({ kind: 'buy', t: 'KO', date: today, shares: 10, price: 60, fees: 0 }); a({ kind: 'deposit', date: today, amount: 700 });
          localStorage.setItem('portfolio', JSON.stringify({ v: 1, entries: e.slice(0, 1) })); localStorage.setItem('portfolio_anchor', JSON.stringify(S.shariah.anchorOf(e)));
          let s = []; const b = (f) => { const r = S.shariah.appendEntry(s, f, today, now); if (!r.ok) throw new Error(r.errors.join()); s = r.entries; };
          b({ kind: 'check', t: 'KO', status: 'compliant', source: 'zoya_app', checked: today, evidence: 'test fixture: a Zoya screen' }); b({ kind: 'check', t: 'PEP', status: 'compliant', source: 'zoya_app', checked: today, evidence: 'test fixture: a Zoya screen' });
          localStorage.setItem('shariah', JSON.stringify({ v: 1, entries: s.slice(0, 1) })); localStorage.setItem('shariah_anchor', JSON.stringify(S.shariah.anchorOf(s)));
          const ev = S.thesis.thesisEvidence('KO', {}); let h = []; const c = (f) => { const r = S.thesis.appendThesis(h, f, today, now); if (!r.ok) throw new Error(r.errors.join()); h = r.entries; };
          const th = (t) => ({ kind: 'thesis', t, written: today, stance: 'owned', horizon: 'long', reason: 'r', thesis: 'c', catalysts: [{ text: 'x' }], risks: [{ text: 'y' }], invalidation: [{ text: 'Price is above $1', rule: { type: 'price_above', value: 1 } }], evidence: ev });
          c(th('KO')); c(th('PEP'));
          localStorage.setItem('thesis', JSON.stringify({ v: 1, entries: h.slice(0, 1) })); localStorage.setItem('thesis_anchor', JSON.stringify(S.shariah.anchorOf(h)));
          return [e.length, s.length, h.length]; }"""
        pg, errs = await page_with(ctx, base, fresh, None, '', 'stock-ok')
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1200)
        seeded = await pg.evaluate(ANCHOR_SEED)
        check(seeded == [3, 2, 2], f'anchor test: the three ledgers are seeded with entries cut off the end {seeded}')
        snap = "JSON.stringify(['portfolio','portfolio_anchor','shariah','shariah_anchor','thesis','thesis_anchor'].map(k => localStorage.getItem(k)))"
        before = await pg.evaluate(snap)
        today_js = "(() => { const n = new Date(); return new Date(n.getTime() - n.getTimezoneOffset() * 60000).toISOString().slice(0, 10); })()"
        for label, call in (
            ('portfolio', f"(() => window.__sc.portfolio.PFL.add({{ kind: 'deposit', date: {today_js}, amount: 10 }}))()"),
            ('Shariah', f"(() => window.__sc.shariah.SHL.add({{ kind: 'check', t: 'MSFT', status: 'compliant', source: 'zoya_app', checked: {today_js}, evidence: 'test fixture: a Zoya screen' }}))()"),
            ('thesis', f"(() => window.__sc.thesis.THS.add({{ kind: 'close', t: 'KO', on: {today_js}, note: 'x' }}))()"),
        ):
            res = await pg.evaluate(call)
            check(res.get('ok') is False and (res.get('errors') or [''])[0].startswith('The saved anchor'), f'anchor test: a {label} add is refused while the anchor shows removed entries: {res.get("errors")}')
        check(await pg.evaluate(snap) == before, 'anchor test: a refused add changes no ledger and no anchor')
        check(not errs, f'no page errors in the anchor tests {errs}')
        await pg.close()

        # a backup that does not hold the missing entries cannot be used to re-anchor a damaged ledger
        pg, errs = await page_with(ctx, base, fresh, None, '', 'stock-ok')
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1200)
        await pg.evaluate(ANCHOR_SEED)
        before = await pg.evaluate(snap)
        # a backup from another device that has the same first entry and one different later entry: it adds an entry, but not the ones this device lost
        inc_pf = await pg.evaluate("""() => { const P = window.__sc.portfolio; const cur = P.PFL.load(); const today = (() => { const n = new Date(); return new Date(n.getTime() - n.getTimezoneOffset() * 60000).toISOString().slice(0, 10); })();
          const r = P.appendPortfolio(cur.entries, { kind: 'deposit', date: today, amount: 99 }, today, new Date().toISOString()); return r.entries; }""")
        other = {'trades': [], 'extra': {'portfolio': {'entries': inc_pf}}}
        bp2 = os.path.join(tmp, 'no-missing-backup.json'); json.dump(other, open(bp2, 'w'))
        await pg.goto(base + '?selftest=1&p=journal')
        await pg.wait_for_timeout(900)
        await pg.set_input_files('#page-journal input[type=file]', bp2)
        await pg.wait_for_timeout(900)
        pf_after = await pg.evaluate("[localStorage.getItem('portfolio'), localStorage.getItem('portfolio_anchor')]")
        check(json.loads(pf_after[0])['entries'] == json.loads(json.loads(before)[0])['entries'] and pf_after[1] == json.loads(before)[1], 'anchor test: importing a backup that lacks the missing entries leaves the anchor and ledger as they were')
        check('Not saved' in await pg.inner_text('#page-journal'), 'anchor test: and the page says it was not saved')
        check(not errs, f'no page errors in the import anchor test {errs}')
        await pg.close()

        # ---- journal: a paper trade is saved as practice and labelled
        pg, errs = await page_with(ctx, base, fresh, {'journal': {'v': 1, 'trades': [], 'backup': None}}, '#')
        await pg.click('#nav button:has-text("Journal")')
        await pg.wait_for_timeout(700)
        await pg.click('button:has-text("Add a trade")')
        await pg.wait_for_timeout(250)  # let the section wrapper settle a new form (a person cannot type inside one frame)
        f = pg.locator('#page-journal form.editbox')
        await f.locator('input').nth(0).fill('AMD')
        await f.locator('input').nth(2).fill('150')
        await f.locator('input').nth(3).fill('2')
        await f.locator('input').nth(4).fill('140')
        await f.locator('label.chk input[type=checkbox]').check()
        await f.locator('button[type=submit]').click()
        await pg.wait_for_function("JSON.parse(localStorage.getItem('journal')).trades.length > 0", timeout=8000)
        await pg.wait_for_timeout(600)
        saved = await pg.evaluate("JSON.parse(localStorage.getItem('journal')).trades")
        check(len(saved) == 1 and saved[0].get('paper') is True, f'paper trade saved as practice: {saved}')
        opent = await pg.inner_text('section[aria-label="Open trades"]')
        check('Paper' in opent, 'open paper trade is labelled')
        check(not errs, f'no page errors in the journal {errs}')
        await pg.close()

        # ---- home and shortlist: long-term ideas first, swing signals marked as paper trades
        pg, errs = await page_with(ctx, base, fresh)
        await pg.wait_for_timeout(600)
        await to_dash(pg)
        ideas = await pg.inner_text('section[aria-label="Ideas today"]')
        check(ideas.find('Long term:') >= 0 and ideas.find('Long term:') < ideas.find('Swing signals:'), 'home: long-term ideas come first, swing signals after them')
        await pg.click('#nav button:has-text("Discover")'); await pg.click('#subnav button[data-page="shortlist"]')
        await pg.wait_for_timeout(900)
        first = await pg.inner_text('#page-shortlist .presets button[aria-pressed="true"]')
        check(first.strip() == 'Quality on sale', f'shortlist opens on the long-term list: {first!r}')
        await pg.click('#page-shortlist .presets button:has-text("Swing signals")')
        await pg.wait_for_timeout(400)
        check(await pg.locator('#page-shortlist .paper-note').count() == 1, 'the swing list explains that its signals are paper trades')
        check(not errs, f'no page errors on home and shortlist {errs}')
        await pg.close()

        # ---- daily brief: what to do with the stocks you own, losers waited out, company news from filings
        LT = json.load(open(os.path.join(FIX, 'lt-summary.json')))

        def with_events(screen):
            # filings of the last days (ev), the data-quality grade (dq), and KO turned into a long-term buy idea
            screen['fields'] = screen['fields'] + ['ev', 'dq']
            evs = {'AAPL': [f'{fresh}|8-K|4.02'], 'MSFT': [f'{fresh}|8-K|2.02'], 'KO': []}
            vi = screen['fields'].index('verdict')
            for row in screen['rows']:
                row.extend([evs.get(row[0], []), 'high'])
                if row[0] == 'KO':
                    row[vi] = 'BUY'
                    row[screen['fields'].index('trimAbove')] = 120
                    row[screen['fields'].index('buyBelow')] = row[screen['fields'].index('price')]  # a Buy is only shown at or below its buy price (4 Dec)
        pg, errs = await page_with(ctx, base, fresh)
        await to_dash(pg)
        brief = await pg.inner_text('section[aria-label="Your daily brief"]')
        brief = brief + '\n' + await pg.inner_text('.dash')  # stage 11: items already listed in the Alerts block are not repeated in the brief, so read both
        check('Add the stocks you own' in brief, f'empty brief invites you to add stocks: {brief[:120]!r}')
        await pg.close()
        own = {'watch': {'v': 1, 'items': [{'t': 'AAPL', 'added': '2026-01-01', 'shares': 2, 'cost': 150}, {'t': 'MSFT', 'added': '2026-02-01', 'shares': 1, 'cost': 650},
                                           {'t': 'KO', 'added': '2026-02-01', 'shares': 0}], 'snap': None, 'prev': None}}
        # the size rule applies at any number of stocks (PREREGISTERED.md, section 6): on its own, MSFT is 44% of the two
        # stocks, so the brief says trim it
        pg, errs = await page_with(ctx, base, fresh, own, '', None, {'data/lt-summary.json': LT}, with_events)
        await to_dash(pg)
        brief = await pg.inner_text('section[aria-label="Your daily brief"]')
        brief = brief + '\n' + await pg.inner_text('.dash')  # stage 11: items already listed in the Alerts block are not repeated in the brief, so read both
        check('MSFT' in brief and 'of everything you own, above your 15% limit. Back to 10% would mean selling about $' in brief, f'brief: with nothing else recorded, MSFT is 44% of everything and is trimmed: {brief[:500]!r}')
        await pg.close()
        # with the rest of the portfolio recorded ($10,000 in cash and funds), no stock is above 15%
        own['advisor'] = {'v': 1, 'profile': None, 'hp': {}, 'other': [{'id': 'o1', 'sym': 'CASH', 'kind': 'cash', 'market': '', 'shares': None, 'value': 10000}]}
        pg, errs = await page_with(ctx, base, fresh, own, '', None, {'data/lt-summary.json': LT}, with_events, zoya='all')
        await to_dash(pg)
        brief = await pg.inner_text('section[aria-label="Your daily brief"]')
        brief = brief + '\n' + await pg.inner_text('.dash')  # stage 11: items already listed in the Alerts block are not repeated in the brief, so read both
        check('to look at today' in brief and ('Above its trim price' in brief or 'Above the trim level' in brief), f'brief: AAPL above its trim price is a thing to look at: {brief[:300]!r}')
        check('Said earlier financial statements can no longer be relied on' in brief, 'brief: a warning filing (8-K item 4.02) on a holding is flagged')
        check('Down, but keep waiting' in brief and 'MSFT' in brief and 'hold and wait' in brief, 'brief: a holding down from cost with a healthy business: hold and wait')
        check('Company news' in brief and 'Results for a quarter or year' in brief, 'brief: routine filings listed as company news')
        check('Ideas for new money' in brief and 'Long term: 3 years or more' in brief and '+8.1% a year for long-term ideas' in brief,
              f'brief: ideas the Portfolio page would buy, with what the 10-year test found: {brief[-400:]!r}')
        bhref = await pg.evaluate("[...document.querySelectorAll('section[aria-label=\"Your daily brief\"] a')].map((a) => a.href).find((x) => x.includes('claude.ai')) || ''")
        check(bhref.startswith('https://claude.ai/new?q=') and 'Holdings: AAPL 2 shares at $150.00' in urllib.parse.unquote(bhref), 'brief: one tap opens the weekly review with today\'s list')
        check(not errs, f'no page errors in the daily brief {errs}')
        # the Watchlist flags the warning filing too, and opens the weekly review with the list as it is today
        await pg.click('#nav button:has-text("Watchlist")')
        await pg.wait_for_timeout(1000)
        att = await pg.inner_text('section[aria-label="Needs attention"]')
        check('can no longer be relied on' in att, 'watchlist: warning filing in Needs attention')
        box = await pg.evaluate("document.querySelector('section[aria-label=\"Weekly review\"] textarea').value")
        check('Holdings: AAPL 2 shares at $150.00' in box and 'Watching: KO' in box and 'Weekly review of my stocks' in box and 'data/TICKER.json' in box, f'weekly review request: {box[-300:]!r}')
        whref = await pg.evaluate("document.querySelector('section[aria-label=\"Weekly review\"] a').href")
        wtext = urllib.parse.unquote(whref.split('?q=', 1)[1]) if '?q=' in whref else ''
        check(whref.startswith('https://claude.ai/new?q=') and wtext == box and len(whref) < 4700, f'weekly review: the button opens Claude with the same request ({len(whref)} characters)')
        # the Portfolio page shows your own split next to what the test supports, says when they differ, and never nudges
        # you to switch (3 Nov 2026: 70/30 is a personal risk decision, not a test result)
        await pg.evaluate("(p) => { localStorage.setItem('advisor', JSON.stringify(p)); }",
                          {'v': 1, 'profile': {'horizon': 'long', 'drop': 'hold', 'time': 'mid', 'focus': 'stocks', 'hold': 'auto', 'swing': 'no', 'broker': 'tiered', 'monthlyAed': 1000}, 'hp': {}, 'other': []})
        await pg.click('#nav button:has-text("Portfolio")')
        await pg.wait_for_timeout(1200)
        offer = await pg.locator('#page-advisor button:has-text("Let the test decide my split")').count()
        check(offer == 0, 'portfolio: no nudge to hand your split to the test')
        mix = await pg.inner_text('section[aria-label="Your target mix"]')
        check('your split (your choice)' in mix.lower() and '70% stocks' in mix and 'not a result of the 10-year test' in mix and 'what the 10-year test supports' in mix.lower() and '50% stocks · 50% index fund' in mix
              and 'They differ: your split puts 20% more of everything in stocks than the test supports' in mix and 'Mixed evidence' in mix and 'it beat random picks in 60% of them' in mix,
              f'portfolio: your 70% and the test\'s 50% side by side, with the gap explained: {mix[:900]!r}')
        check('a personal risk decision, not a result of the 10-year test' in mix, 'portfolio: the reasons call 70% your own risk decision')
        # choosing "Let the 10-year test decide" in the answers hands the split to the evidence
        await pg.evaluate("(p) => { localStorage.setItem('advisor', JSON.stringify(p)); }",
                          {'v': 1, 'profile': {'horizon': 'long', 'drop': 'hold', 'time': 'mid', 'focus': 'test', 'hold': 'auto', 'swing': 'no', 'broker': 'tiered', 'monthlyAed': 1000}, 'hp': {}, 'other': []})
        await pg.click('#nav button:has-text("Watchlist")')
        await pg.wait_for_timeout(500)
        await pg.click('#nav button:has-text("Portfolio")')
        await pg.wait_for_timeout(1200)
        mix = await pg.inner_text('section[aria-label="Your target mix"]')
        check('so your split is the evidence' in mix, f'portfolio: with the test deciding, your split is the evidence: {mix[:300]!r}')
        check('You let the 10-year test decide' in mix and '50%' in mix and 'the long-term picks on this page' in mix, f'portfolio: the test of the page\'s own picks sets stocks to 50%: {mix[:300]!r}')
        check('Short-term picks get no real money' in mix and 'short term' not in mix.split('Your stocks')[1].split('\n')[0], 'portfolio: untested short-term picks get no real money, their share goes to the long term')
        hp = await pg.inner_text('section[aria-label="Holding periods"]')
        check('In the 10-year test: its ideas were ahead of the average halal stock by 8.1% a year' in hp and 'beat random picks in one half' in hp
              and 'Over 59 five-year periods (starting each month from Dec 2016 to Oct 2021), it beat random picks in 60% of them and the S&P 500 in 40%. The periods overlap: together they hold about two independent five-year spans' in hp, f'portfolio: each holding period shows what the test found: {hp[:600]!r}')
        check(not errs, f'no page errors on the brief, watchlist and portfolio {errs}')
        await pg.close()

        # ---- record: the long-term list test
        pg, errs = await page_with(ctx, base, fresh, None, '', None, {'data/lt-summary.json': LT})
        await pg.click('#nav button:has-text("Journal")'); await pg.click('#subnav button[data-page="record"]')
        await pg.wait_for_timeout(1200)
        rk = await pg.inner_text('section[aria-label="Did our ranking work"]')
        check('Did our ranking work?' in rk and 'No measurable edge' in rk and 'Walk-forward means' in rk and '1 year' in rk and 'Test score' in rk and 'of months the list was ahead' in rk, f'ranking card: plain answer, even when there is no edge: {rk[:260]!r}')
        check('Not a promise' in rk or 'not a promise' in rk, 'ranking card: past-only wording')
        check(not re.search(r'\b(BUY|SELL|WAIT)\b', rk) and 'NaN' not in rk and 'undefined' not in rk and 'null' not in rk, 'ranking card: no verdict words or stray values')
        await pg.set_viewport_size({'width': 390, 'height': 844}); await pg.wait_for_timeout(300)
        check(await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'ranking card: no sideways scroll at 390px')
        ltc = await pg.inner_text('section[aria-label="Long-term list test"]')
        check('The list did not beat the average stock' in ltc and '17.6%' in ltc and 'Companies that disappeared are missing' in ltc and 'Whether that flatters or understates the results, against random halal stocks or the S&P 500, cannot be measured with free data' in ltc, f'record: the long-term test, its verdict and its limits: {ltc[:200]!r}')
        check('Other ways to build the list' in ltc and 'Ahead, but not clearly more than luck' in ltc and 'Did worse than the average' in ltc and 'None passed every check' in ltc,
              'record: the other methods tried, each with its result in plain words')
        check('The picks the Portfolio page buys' in ltc and 'Half in stocks' in ltc and 'The money split follows the long-term picks' in ltc and 'Short-term picks cannot be tested yet' in ltc,
              'record: the test of the Portfolio page\'s own picks, which sets the split')
        check('The same with the original rules (before 3 Nov 2026), for comparison only' in ltc and '+11.7%' in ltc and '+22.9%' in ltc, 'record: the original rules\' result is kept apart from the approved one')
        check('1,000 AED a month with your limits of 3 Nov 2026 (first version), a year' in ltc and 'What the evidence supports' in ltc, f'record: the rule set behind the numbers is named: {ltc[-2500:-1500]!r}')
        check('Five-year periods (59, starting each month from Dec 2016 to Oct 2021): beat random picks / beat the S&P 500' in ltc and '60% / 40%' in ltc
              and 'Result on one 10-year path' in ltc and 'Mostly in the fund' in ltc and 'Since 3 Nov 2026 the test result comes from the five-year periods' in ltc and '+12.4% / +18.7%' in ltc,
              f'record: the plan judged on many five-year periods, with the single path next to it: {ltc[-1500:]!r}')
        check('Companies the test cannot see. It holds only companies listed today.' in ltc and '34% have since disappeared (28% taken over or merged, 3.5% bankrupt' in ltc and 'Free price sources do not keep the prices of companies that disappeared' in ltc
              and 'flatters whichever side would have held more of them' in ltc and 'removes their deal prices from whichever side would have held more of those' in ltc and 'Which side would have held more of either is not known' in ltc
              and 'cannot be measured with free data' in ltc and 'it can show a large failure, not prove skill' in ltc and 'affected less' not in ltc and 'probably flattered' not in ltc and 'may understate' not in ltc and 'would have hurt random' not in ltc
              and 'about two independent five-year spans' in ltc,
              'record: the 10-year test says which companies it cannot see, how that can bias each comparison, and that its periods overlap')
        lim = await pg.inner_text('section[aria-label="Limits of the test"]')
        check('That can make the results look better or worse than they would have been, and free data cannot show which or by how much.' in lim and 'look better than reality' not in lim,
              f'record: the swing test states its survivorship gap without claiming a direction: {lim[:300]!r}')
        check(not errs, f'no page errors on the record page with the long-term test {errs}')
        await pg.close()

        # ---- stock page: the company's filings
        ko = json.load(open(os.path.join(FIX, 'stock-ok.json')))
        ko['filings'] = [{'form': '8-K', 'filed': fresh, 'items': ['2.02'], 'accession': '0000021344-26-000050', 'doc': 'ko-8k.htm'},
                         {'form': '8-K', 'filed': fresh, 'items': ['4.02'], 'accession': '0000021344-26-000051', 'doc': 'x.htm'},
                         {'form': '10-Q', 'filed': '2026-07-25', 'items': [], 'accession': '0000021344-26-000040', 'doc': 'q.htm'}]
        pg, errs = await page_with(ctx, base, fresh, None, '', 'stock-ok', {'data/KO.json': ko})
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1500)
        fil = await pg.inner_text('section[aria-label="Latest filings"]')
        check('Results for a quarter or year' in fil and 'can no longer be relied on' in fil and 'warning sign' in fil, f'stock page lists filings and flags the warning sign: {fil[:200]!r}')
        hrefs = await pg.evaluate("[...document.querySelectorAll('section[aria-label=\"Latest filings\"] a')].map((a) => a.href)")
        check('https://www.sec.gov/Archives/edgar/data/1/000002134426000050/ko-8k.htm' in hrefs and len(hrefs) == 3, f'filing links go to the SEC filing itself: {hrefs}')
        check(not errs, f'no page errors on the stock page with filings {errs}')
        await pg.close()

        # ---- your own tickers: any ticker can be added and tracked with the shares, cost and price you enter
        start = {'watch': {'v': 1, 'items': [{'t': 'AAPL', 'added': '2026-01-01', 'shares': 2, 'cost': 150}], 'snap': None, 'prev': None},
                 'advisor': {'v': 1, 'profile': {'horizon': 'long', 'drop': 'hold', 'time': 'mid', 'focus': 'test', 'hold': 'auto', 'swing': 'no', 'broker': 'tiered', 'monthlyAed': 1000}, 'hp': {}, 'other': []}}
        pg, errs = await page_with(ctx, base, fresh, start, '', None, {'data/lt-summary.json': LT})
        await pg.click('#nav button:has-text("Watchlist")')
        await pg.wait_for_timeout(1000)
        async def add(t):
            await pg.fill('input[aria-label="Ticker to add"]', t)
            await pg.press('input[aria-label="Ticker to add"]', 'Enter')
            await pg.wait_for_timeout(600)
            return await pg.inner_text('#page-watchlist')
        txt = await add('ISDW')
        check('is a fund' in txt and 'Open the Portfolio page' in txt, 'own tickers: a fund is sent to the Portfolio page, not added as a stock')
        txt = await add('$$$')
        check('does not look like a ticker' in txt, 'own tickers: nonsense is refused')
        txt = await add('xyz')
        check('is not on the site’s list' in txt and 'Add XYZ as my own ticker' in txt, 'own tickers: a ticker outside the list can be added anyway')
        await pg.click('button:has-text("Add XYZ as my own ticker")')
        await pg.wait_for_timeout(800)
        item = pg.locator('.wl-item', has_text='XYZ')
        itxt = await item.inner_text()
        check('Your own ticker' in itxt and 'No analysis here' in itxt and 'Not analysed here' in itxt, f'own tickers: shown as your own, without analysis: {itxt[:160]!r}')
        check('No price yet' in itxt and 'n/a' not in itxt, 'own tickers: says there is no price yet instead of n/a')
        await item.locator('button:has-text("I own it")').click()
        await item.locator('label:has-text("Shares") input').fill('10')
        await item.locator('label:has-text("Average cost") input').fill('5')
        await item.locator('label:has-text("Its price now") input').fill('6')
        check(await item.locator('text=A swing trade').count() == 0, 'own tickers: no swing levels (they need live prices)')
        await item.locator('button:has-text("Save")').click()
        await pg.wait_for_timeout(800)
        itxt = await pg.locator('.wl-item', has_text='XYZ').inner_text()
        check('10 shares worth $60.00 at your price' in itxt and '+20.0%' in itxt, f'own tickers: value and gain at your price: {itxt[:220]!r}')
        pc = await pg.inner_text('section[aria-label="Portfolio check"]')
        check('Not screened here: XYZ' in pc and 'Every position passes' not in pc, 'own tickers: the portfolio check says they are not screened')
        box = await pg.evaluate("document.querySelector('section[aria-label=\"Weekly review\"] textarea').value")
        check('XYZ 10 shares at $5.00' in box and '(not on the site)' in box and 'look up their latest results' in box, 'own tickers: in the weekly review, for Claude to look up')
        link = await pg.evaluate("document.querySelector('section[aria-label=\"Use on another device\"] textarea').value")
        check(not errs, f'no page errors adding your own ticker {errs}')
        # the daily brief and the Portfolio page count it at your price and say why there is no advice
        await pg.click('#nav button:has-text("Home")')
        await pg.wait_for_timeout(1200)
        brief = await pg.inner_text('section[aria-label="Your daily brief"]')
        brief = brief + '\n' + await pg.inner_text('.dash')  # stage 11: items already listed in the Alerts block are not repeated in the brief, so read both
        check('Your own tickers (not on the site)' in brief and 'XYZ 10 shares at $6.00 (your price' in brief, f'own tickers: listed in the brief: {brief[:400]!r}')
        await pg.click('#nav button:has-text("Portfolio")')
        await pg.wait_for_timeout(1500)
        adv = await pg.inner_text('section[aria-label="Advice on what you hold"]')
        check('Your own ticker: not analysed here' in adv and 'none of the tool’s rules' in adv and 'Counted at the price you entered ($6.00 on' in adv, f'own tickers: the Portfolio page counts it and gives no rule-based advice: {adv[:400]!r}')
        check('Only 2 US stocks, so the stock part is still concentrated (largest: AAPL' in adv and 'no concentration' not in adv, 'a portfolio still being built is called concentrated, not problem-free')
        # its ticker in the brief has no stock page to open, so it goes to the Watchlist
        await pg.click('#nav button:has-text("Home")')
        await pg.wait_for_timeout(1000)
        await pg.click('section[aria-label="Your daily brief"] button.tk:has-text("XYZ")')
        await pg.wait_for_timeout(800)
        check(await pg.locator('#page-watchlist').is_visible(), 'own tickers: the brief opens the Watchlist for them, not an empty stock page')
        check(not errs, f'no page errors with your own ticker on the brief and Portfolio page {errs}')
        await pg.close()
        # the sync link carries it to another device
        pg, errs = await page_with(ctx, base, fresh, {'watch': {'v': 1, 'items': [], 'snap': None, 'prev': None}})
        await pg.goto(base + '?selftest=1&p=watchlist' + link[link.index('#'):])
        await pg.wait_for_timeout(1500)
        await pg.click('button:has-text("Add to my list")')
        await pg.wait_for_timeout(800)
        itxt = await pg.locator('.wl-item', has_text='XYZ').inner_text()
        check('Your own ticker' in itxt and '10 shares worth $60.00 at your price' in itxt, 'own tickers: the sync link copies them with their price')
        check(not errs, f'no page errors importing your own ticker {errs}')
        await pg.close()
        # a typed price goes stale; the size rule still applies to your own tickers once the portfolio is built
        old = (dt.date.today() - dt.timedelta(days=40)).isoformat()
        items = [{'t': 'BIGX', 'added': '2026-01-01', 'shares': 100, 'cost': 8, 'manual': True, 'px': 10, 'pxDate': old}]
        items += [{'t': 'OWN%d' % i, 'added': '2026-01-01', 'shares': 10, 'cost': 5, 'manual': True, 'px': 5, 'pxDate': fresh} for i in range(11)]
        pg, errs = await page_with(ctx, base, fresh, {'watch': {'v': 1, 'items': items, 'snap': None, 'prev': None}, 'advisor': start['advisor']}, '', None, {'data/lt-summary.json': LT})
        await pg.click('#nav button:has-text("Watchlist")')
        await pg.wait_for_timeout(1000)
        itxt = await pg.locator('.wl-item', has_text='BIGX').inner_text()
        check('Your price is from' in itxt, f'own tickers: an old typed price asks to be updated: {itxt[:260]!r}')
        itxt = await pg.locator('.wl-item', has_text='OWN0').inner_text()
        check('Your price is from' not in itxt, 'own tickers: a recent typed price gives no alert')
        await pg.click('#nav button:has-text("Home")')
        await pg.wait_for_timeout(1000)
        brief = await pg.inner_text('section[aria-label="Your daily brief"]')
        check(brief.count('That price is over a month old') == 1, 'own tickers: the brief asks to update an old typed price')
        await pg.click('#nav button:has-text("Portfolio")')
        await pg.wait_for_timeout(1500)
        adv = await pg.inner_text('section[aria-label="Advice on what you hold"]')
        row = await pg.locator('section[aria-label="Advice on what you hold"] .srow', has_text='BIGX').inner_text()
        check('Trim' in row and 'above your 15% limit for one company' in row and 'only the size rule can be applied' in row, f'own tickers: the size rule still applies to them: {row[:300]!r}')
        check('still concentrated' not in adv, 'no building-up note once the portfolio has enough stocks')
        check(not errs, f'no page errors with many own tickers {errs}')
        await pg.close()

        # ---- stage 1 (3 Nov 2026): one risk check for every buy suggestion: halal "pass", your limits, late data
        prof = {'horizon': 'long', 'drop': 'hold', 'time': 'mid', 'focus': 'test', 'hold': 'auto', 'swing': 'no', 'broker': 'tiered', 'monthlyAed': 1000}
        # the stock page: an unresolved halal status turns a buy price into "check halal status first"
        ko_review = json.load(open(os.path.join(FIX, 'stock-ok.json')))
        ko_review['labels']['shariah']['status'] = 'review'
        pg, errs = await page_with(ctx, base, fresh, None, '', None, {'data/KO.json': ko_review})
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1500)
        act = await pg.inner_text('.act-row >> nth=0')
        check('Strong buy price now' in act and 'Halal: status needs checking' in act, f'stock page: an unresolved halal status is a warning, not a block: {act[:160]!r}')
        check(not errs, f'no page errors on the stock page halal check {errs}')
        await pg.close()
        # the stock page: a stock that is already most of the portfolio is blocked by the 10% limit
        heavy = {'watch': {'v': 1, 'items': [{'t': 'KO', 'added': '2026-01-01', 'shares': 100, 'cost': 50}, {'t': 'AAPL', 'added': '2026-01-01', 'shares': 1, 'cost': 150}], 'snap': None, 'prev': None},
                 'advisor': {'v': 1, 'profile': prof, 'hp': {}, 'other': []}}
        pg, errs = await page_with(ctx, base, fresh, heavy, '', 'stock-ok')
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1800)
        act = await pg.inner_text('.act-row >> nth=0')
        check('Blocked by your limits' in act and 'of your portfolio' in act and '10%' in act, f'stock page: the 10% limit blocks adding to a stock that is most of the portfolio: {act[:220]!r}')
        note = await pg.inner_text('section[aria-label="What to do now"], .act-h')
        check(not errs, f'no page errors on the stock page limit check {errs}')
        await pg.close()
        # the Portfolio page: a holding under review says so, never "Passes the halal screen"; a sector already above 40%
        # gets no new buys, so the plan and the ideas skip it
        def add_rows(scr):
            F = {k: i for i, k in enumerate(scr['fields'])}
            base_row = list(scr['rows'][0])
            nv = list(base_row)
            for k, v in {'ticker': 'NVDA', 'name': 'Nvidia', 'sector': 'Technology', 'verdict': 'BUY', 'shariah': 'pass', 'quality': 90, 'growth': 80, 'health': 80, 'price': 100, 'buyBelow': 120, 'trimAbove': 300, 'upside': 0.3, 'fair': 140, 'trend': 'up'}.items():
                nv[F[k]] = v
            scr['rows'].append(nv)
            for r in scr['rows']:
                if r[F['ticker']] == 'KO':
                    r[F['verdict']] = 'BUY'; r[F['trimAbove']] = 120
                if r[F['ticker']] == 'MSFT':
                    r[F['shariah']] = 'review'
        techy = {'watch': {'v': 1, 'items': [{'t': 'AAPL', 'added': '2026-01-01', 'shares': 2, 'cost': 150}, {'t': 'MSFT', 'added': '2026-01-01', 'shares': 1, 'cost': 300}], 'snap': None, 'prev': None},
                 'advisor': {'v': 1, 'profile': prof, 'hp': {}, 'other': [{'id': 'o1', 'sym': 'ISDW', 'kind': 'fund', 'market': '', 'shares': None, 'value': 5000}]}}
        pg, errs = await page_with(ctx, base, fresh, techy, '', None, {'data/lt-summary.json': LT}, patch=add_rows, zoya='all')
        await pg.click('#nav button:has-text("Portfolio")')
        await pg.wait_for_timeout(1800)
        adv = await pg.inner_text('section[aria-label="Advice on what you hold"]')
        msft = await pg.locator('section[aria-label="Advice on what you hold"] .srow', has_text='MSFT').inner_text()
        check('unresolved' in msft and 'Passes the halal screen' not in msft, f'portfolio: a holding under review is called unresolved: {msft[:200]!r}')
        # a company that fails the halal screen is not blocked: it gets a plain rules-based verdict, with the warning shown beside it
        ko_fail = json.load(open(os.path.join(FIX, 'stock-ok.json')))
        ko_fail['labels']['shariah']['status'] = 'fail'
        ko_fail['verdict']['code'] = 'AVOID_SHARIAH'
        pg, errs = await page_with(ctx, base, fresh, None, '', None, {'data/KO.json': ko_fail})
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1500)
        rv = await pg.inner_text('section[aria-label="Rules-based verdict"]')
        check(any(w in rv for w in ['Buy', 'Hold', 'Avoid']) and 'Not halal (tool\u2019s screen)' in rv and 'Rules-based, not a prediction' in rv and 'Business quality' in rv, f'not halal: the stock still gets a rules-based verdict with its rules and the warning: {rv[:200]!r}')
        act = await pg.inner_text('.act-row >> nth=0')
        check('Don\u2019t buy' not in act and 'fails the Shariah screen' not in act, f'not halal: the long-term line is no longer a halal block: {act[:160]!r}')
        check(not errs, f'no page errors on a not-halal stock page {errs}')
        check(await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'not halal stock page: no sideways scroll')
        await pg.close()
        pg, errs = await page_with(ctx, base, fresh, techy, '', None, {'data/lt-summary.json': LT}, patch=add_rows, zoya='all')
        await pg.click('#nav button:has-text("Portfolio")')
        await pg.wait_for_timeout(1800)
        plan_txt = await pg.inner_text('section[aria-label="This month"]')
        check('NVDA' not in plan_txt and 'MSFT' not in plan_txt, f'portfolio: the plan buys neither a sector above 40% nor a stock under review: {plan_txt[:400]!r}')
        fit = await pg.inner_text('section[aria-label="Stocks that fit you"]')
        check('NVDA' in fit and 'Blocked by your limits' in fit and 'Technology is already' in fit, f'portfolio: the idea in the full sector is shown as blocked, with the reason: {fit[:500]!r}')
        lim = await pg.inner_text('section[aria-label="Your limits"]')
        check('approved on 3 November 2026' in lim, 'portfolio: the limits card shows the approved limits')
        # change a limit: the risk per swing trade becomes 1% and the stock page says so
        await pg.locator('section[aria-label="Your limits"] label:has-text("swing trade") input').fill('1')
        await pg.click('section[aria-label="Your limits"] button:has-text("Save limits")')
        await pg.wait_for_timeout(900)
        lim = await pg.inner_text('section[aria-label="Your limits"]')
        check('You changed them' in lim, 'portfolio: a changed limit is saved and marked as changed')
        risk = await pg.evaluate("JSON.parse(localStorage.getItem('advisor')).limits.swingRisk")
        check(near(risk, 0.01), f'portfolio: the new limit is stored as 1%: {risk}')
        z = await pg.evaluate("__sc.sizePosition(100, 95, 1000, 10000)")
        check(near(z['maxPos'], 2000), f'the position size follows the changed limit: {z}')
        check(not errs, f'no page errors with the limits on the Portfolio page {errs}')
        await pg.close()
        # late data: every action is paused, the numbers stay
        pg, errs = await page_with(ctx, base, weekday_back(6), techy, '', None, {'data/lt-summary.json': LT}, patch=add_rows)
        await to_dash(pg)
        brief = await pg.inner_text('section[aria-label="Your daily brief"]')
        brief = brief + '\n' + await pg.inner_text('.dash')  # stage 11: items already listed in the Alerts block are not repeated in the brief, so read both
        check('Advice paused' in brief and 'To do' not in brief and 'Ideas for new money' not in brief, f'brief: late data pauses the to-do list and the ideas: {brief[:300]!r}')
        await pg.click('#nav button:has-text("Portfolio")')
        await pg.wait_for_timeout(1800)
        adv = await pg.inner_text('section[aria-label="Advice on what you hold"]')
        plan_txt = await pg.inner_text('section[aria-label="This month"]')
        check('Advice paused' in adv and 'Paused' in adv and 'Advice paused' in plan_txt, 'portfolio: late data pauses the advice and the monthly plan')
        check(not errs, f'no page errors with late data {errs}')
        await pg.close()

        # ---- stage 2 (3 Nov 2026): the permanent record on the Record page, and the tool's view kept with each trade
        rec_summary = {'version': 2, 'measures': 4, 'previousMeasures': 3, 'thresholds': {'family': 6, 'alpha': 0.025, 'minMatured': 30, 'finalMatured': 100, 'warnInterval': 0.9, 'previousMinDays': 5}, 'returns': 'price', 'since': '2026-11-03', 'days': 4, 'chain': {'ok': True, 'at': None, 'okBefore': True}, 'today': None, 'kinds': {'verdict': 1500, 'buy_in': 40},
                       'groups': {'buy': {'label': 'Entered the long-term buy zone', 'up': True, 'n': 12, 'h': {'1m': {'n': 5, 'ret': 0.03, 'spy': 0.01, 'diff': 0.02, 'beat': 0.6, 'y': {'n': 5, 'diff': 0.01, 'beat': 0.5, 't10': 0.1, 'b10': 0.2, 'b20': 0.1, 'gap': 0.01, 'lo': -0.02, 'hi': 0.04, 'p': 0.3, 'ahead': False, 'behind': False, 'months': 2, 'need': 2, 'periods': 2, 'short': False}}, '3m': {'n': 0}, '6m': {'n': 0}, '12m': {'n': 0, 'verdict': 'waiting'}}},
                                  'trim': {'label': 'Reached the trim price', 'up': False, 'n': 31, 'h': {'1m': {'n': 0}, '3m': {'n': 0}, '6m': {'n': 0}, '12m': {'n': 31, 'matured': 31, 'wrong': 0.29, 'st': 1, 'po': 31, 'up': 0, 'ret': 0.08, 'spy': 0.1, 'diff': -0.02, 'beat': 0.4, 't10': 0.3, 'b10': 0.29, 'b20': 0.1, 'verdict': 'short', 'provisional': True, 'previous': {'version': 3, 'verdict': 'short'}, 'y': {'n': 31, 'diff': 0.0, 'beat': 0.45, 't10': 0.44, 'b10': 0.32, 'b20': 0.22, 'gap': -0.02, 'lo': None, 'hi': None, 'p': None, 'ahead': False, 'behind': False, 'months': 3, 'need': 24, 'periods': 1, 'short': True}}}},
                                  'sell_weak': {'label': 'Business weakened: sell', 'up': False, 'n': 40, 'h': {'1m': {'n': 0}, '3m': {'n': 0}, '6m': {'n': 0}, '12m': {'n': 40, 'matured': 40, 'wrong': 0.45, 'st': 0, 'po': 40, 'up': 0, 'ret': 0.2, 'spy': 0.1, 'diff': 0.1, 'beat': 0.6, 't10': 0.1, 'b10': 0.45, 'b20': 0.3, 'verdict': 'warn', 'provisional': True, 'previous': {'version': 3, 'verdict': 'fail'}, 'y': {'n': 40, 'diff': 0.0, 'beat': 0.45, 't10': 0.44, 'b10': 0.32, 'b20': 0.22, 'gap': 0.1, 'lo': 0.03, 'hi': 0.17, 'p': 0.99, 'ahead': False, 'behind': True, 'months': 25, 'need': 24, 'periods': 3, 'short': False}}}},
                                  'hold_fall': {'label': 'Fell 20% with the business still sound: hold', 'up': True, 'n': 6, 'h': {'1m': {'n': 0}, '3m': {'n': 6, 'ret': 0.05, 'spy': 0.01, 'diff': 0.04, 'beat': 0.67, 'y': {'n': 6, 'diff': -0.01, 'beat': 0.4, 't10': 0.3, 'b10': 0.1, 'b20': 0.05, 'gap': 0.05, 'lo': 0.01, 'hi': 0.09, 'p': 0.01, 'ahead': True, 'behind': False, 'months': 6, 'need': 6, 'periods': 6, 'short': False}}, '6m': {'n': 0}, '12m': {'n': 34, 'matured': 35, 'up': 1, 'st': 0, 'po': 34, 'ret': 0.15, 'spy': 0.1, 'diff': 0.05, 'wrong': 0.3, 'beat': 0.6, 't10': 0.27, 'b10': 0.4, 'b20': 0.2, 'verdict': 'pass', 'provisional': True, 'previous': {'version': 3, 'verdict': 'pass'}, 'y': {'n': 34, 'diff': -0.02, 'beat': 0.45, 't10': 0.44, 'b10': 0.3, 'b20': 0.2, 'gap': 0.07, 'lo': 0.01, 'hi': 0.12, 'p': 0.001, 'ahead': True, 'behind': False, 'months': 26, 'need': 24, 'periods': 3, 'short': False}}}}},
                       'standing': {}, 'recent': [{'d': '2026-11-06', 't': 'MSFT', 'g': 'hold_fall', 'px': 320, 'v': 'BUY'}, {'d': '2026-11-05', 't': 'KO', 'g': 'buy', 'px': 60, 'v': 'BUY'}], 'url': 'https://github.com/ayman-sketch97/stock-checker/tree/records'}
        pg, errs = await page_with(ctx, base, fresh, None, '', None, {'data/lt-summary.json': LT, 'data/record-summary.json': rec_summary})
        await pg.click('#nav button:has-text("Journal")'); await pg.click('#subnav button[data-page="record"]')
        await pg.wait_for_timeout(1500)
        rc = await pg.inner_text('section[aria-label="The permanent record"]')
        check('every file intact' in rc and '4 days recorded' in rc and '+2.0%' in rc and '5 followed, 60% beat it' in rc and '12 calls' in rc and 'waiting' in rc and 'lower is better' in rc and 'KO, entered the long-term buy zone at $60.00' in rc,
              f'record: the permanent record card shows the chain, the follow-up and the latest calls: {rc[:400]!r}')
        check('Fell 20% with the business still sound: hold' in rc and '6 calls' in rc and 'MSFT, fell 20% with the business still sound: hold at $320.00' in rc and 'the rule says hold, not sell' in rc,
              f'record: the hold-through-a-fall calls get their own row and are explained: {rc[:900]!r}')
        # sections 7.1 and 7.3: each figure next to random halal stocks on the same days; the 1 and 3-month columns are
        # early reads, judged only when the gap is more than noise and the calls span enough months
        check('Random halal stocks, same days: +1.0% · no clear difference from random halal stocks so far (early read, not a test of skill)' in rc and 'Random halal stocks, same days: -1.0% · ahead of random halal stocks so far (early read, not a test of skill)' in rc,
              f'record: the yardstick and its early read in each cell: {rc[:1500]!r}')
        table = rc.split('Each kind of call after 12 months')[0]
        check('better than random' not in table and 'passes' not in table.replace('passes (below)', ''), 'record: no early read and no 90% interval in the table says better than random or passes')
        check('Random halal stocks, same days: 0.0% · too few months of calls to judge' in rc and 'Random halal stocks, same days: -2.0% · passes (below)' in rc and 'Random halal stocks, same days: 0.0% · worse than random: under review (below)' in rc,
              f'record: the 12-month column shows each kind\'s tested verdict, not the 90% interval: {table[-900:]!r}')
        check('(prices only)' in rc and 'The 1 and 3-month columns are early reads' in rc and 'not evidence of skill' in rc and 'Only the 12-month results below are tested' in rc, 'record: the table says prices only and which columns are early reads')
        # measures 1, 2 and 4: wrong calls, shown from 30 matured calls, next to the yardstick, judged as one family
        check('Reached the trim price: 31 calls have had their 12 months (provisional until 100).' in rc and 'Calls made in 3 months, 1 separate 12-month period.' in rc and 'Return +8.0%, S&P 500 +10.0% over the same days: -2.0%; random halal stocks 0.0%.' in rc
              and 'Wrong calls: 29% (random halal stocks 32%).' in rc and '1 stopped trading (followed to the last price).' in rc and 'measured on prices only' not in rc and 'Too short a record to judge: calls in 3 months, 24 needed.' in rc
              and 'Entered the long-term buy zone: waiting, 0 of 30 calls have had their 12 months.' in rc and '45% of halal stocks trailed' in rc and 'Holm correction' in rc and 'at least 24 different months' in rc,
              f'record: each kind of call after 12 months: {rc[-2600:]!r}')
        check('Fell 20% with the business still sound: hold: 35 calls have had their 12 months' in rc and '1 without prices, counted as wrong' in rc and 'Passes: better than random halal stocks, unlikely to be chance even with all six kinds of call tested together.' in rc,
              'record: a kind of call that passes, with an unpriceable call counted as wrong')
        check('Business weakened: sell: 40 calls have had their 12 months' in rc and 'Calls made in 25 months, 3 separate 12-month periods.' in rc and 'Worse than random halal stocks: under review (a warning, not a verdict on skill).' in rc,
              'record: a kind of call worse than random is put under review, as a warning only')
        check('Previous method, for comparison only (section 7.2, more lenient): would pass.' in rc and 'Previous method, for comparison only (section 7.2, more lenient): would fail.' in rc and 'Previous method, for comparison only (section 7.2, more lenient): too few days of calls.' in rc
              and 'it decides nothing' in rc and 'a warning, never evidence of skill' in rc, 'record: the previous method stays visible beside each verdict, for comparison only')
        hrefs = await pg.evaluate("[...document.querySelectorAll('section[aria-label=\"The permanent record\"] a')].map((a) => a.href)")
        check('https://github.com/ayman-sketch97/stock-checker/tree/records' in hrefs, 'record: links to every file on GitHub')
        check(not errs, f'no page errors on the permanent record card {errs}')
        await pg.close()
        # A broken chain withholds results. On an intact chain, keep the existing diagnostic details.
        broken = {**rec_summary, 'chain': {'ok': False, 'at': '2026-11-05', 'why': 'missing', 'okBefore': True}}
        diagnostics = {**rec_summary, 'saved': False, 'prices': False, 'repeatDays': 30,
               'groups': {**rec_summary['groups'], 'buy': {**rec_summary['groups']['buy'], 'rep': 2, 'gone': 1}}}
        for fix, want, what in [(broken, ['did not pass its integrity check (2026-11-05)', 'Results are withheld', 'every file on GitHub'], 'a broken chain'),
                                (diagnostics, ['every file intact', 'could not be saved to GitHub', 'Prices could not be loaded tonight', 'Not counted again: 2 repeats', 'Without prices tonight: 1 call', 'they count as wrong, never as a success'], 'intact-chain problems'),
                                ({'skipped': 'not read', 'url': rec_summary['url']}, ['could not be read tonight', 'every file on GitHub'], 'a skipped night'),
                                ({**rec_summary, 'days': 1, 'recent': [], 'groups': {k: {**g, 'n': 0, 'h': {h: {'n': 0} for h in g['h']}} for k, g in rec_summary['groups'].items()},
                                  'standing': {'buy': {**rec_summary['groups']['buy'], 'n': 41, 'h': {h: {'n': 0} for h in rec_summary['groups']['buy']['h']}},
                                               'sell_weak': {'label': 'Business weakened: sell', 'up': False, 'n': 0, 'h': {'1m': {'n': 0}, '3m': {'n': 0}, '6m': {'n': 0}, '12m': {'n': 0}}}}},
                                 ['No new calls yet', '41 calls', 'first close after it was published'], 'the first day')]:
            pg, errs = await page_with(ctx, base, fresh, None, '', None, {'data/lt-summary.json': LT, 'data/record-summary.json': fix})
            await pg.click('#nav button:has-text("Journal")'); await pg.click('#subnav button[data-page="record"]')
            await pg.wait_for_timeout(1500)
            rc = await pg.inner_text('section[aria-label="The permanent record"]')
            check(all(w in rc for w in want), f'record: {what} are shown on the card: {rc[:700]!r}')
            if what == 'a broken chain':
                card = pg.get_by_role('region', name='The permanent record', exact=True)
                check(await card.get_by_role('table').count() == 0 and 'Latest calls' not in rc, 'record: a broken chain shows no result tables or recent calls')
                check(await card.get_by_role('link', name='every file on GitHub').get_attribute('href') == rec_summary['url'], 'record: the original archive remains accessible on hold')
            if what == 'the first day':
                check('Business weakened' not in rc and '0 calls' not in rc, f'record: the first day shows no empty rows: {rc[:700]!r}')
            check(not errs, f'no page errors showing {what} {errs}')
            await pg.close()
        # the journal keeps what the tool said when you logged the trade (KO is rated "watch", outside its buy zone here)
        pg, errs = await page_with(ctx, base, fresh, {'journal': {'v': 1, 'trades': [], 'backup': None}})
        await pg.click('#nav button:has-text("Journal")')
        await pg.wait_for_timeout(900)
        await pg.click('button:has-text("Add a trade")')
        await pg.wait_for_timeout(500)
        await pg.fill('label:has-text("Ticker") input', 'KO')
        await pg.fill('label:has-text("Buy price") input', '90')
        await pg.fill('label:has-text("Shares") input', '3')
        await pg.select_option('select[aria-label="Setup"]', 'longterm')
        await pg.click('button:has-text("Add to journal")')
        await pg.wait_for_timeout(900)
        tool = await pg.evaluate("JSON.parse(localStorage.getItem('journal')).trades[0].tool")
        check(tool is not None and tool.get('v') == 'WATCH' and tool.get('s') == 'pass' and tool.get('buy') is False, f'journal: a new trade keeps what the tool said that day: {tool}')
        jt = await pg.inner_text('#page-journal')
        check('When you bought, the tool said: ' in jt and 'halal pass' in jt, 'journal: the trade shows what the tool said')
        check(not errs, f'no page errors keeping the tool view {errs}')
        await pg.close()
        # closed trades: with the tool and against it, side by side
        closed = [{'id': 'c1', 't': 'KO', 'opened': '2026-01-02', 'entry': 50, 'shares': 2, 'setup': 'longterm', 'closed': '2026-03-02', 'exit': 60, 'tool': {'d': '2026-01-01', 'v': 'BUY', 's': 'pass', 'buy': True, 'sig': ''}},
                  {'id': 'c2', 't': 'MSFT', 'opened': '2026-01-02', 'entry': 100, 'shares': 1, 'setup': 'longterm', 'closed': '2026-03-02', 'exit': 90, 'tool': {'d': '2026-01-01', 'v': 'WATCH', 's': 'pass', 'buy': False, 'sig': ''}}]
        pg, errs = await page_with(ctx, base, fresh, {'journal': {'v': 1, 'trades': closed, 'backup': None}})
        await pg.click('#nav button:has-text("Journal")')
        await pg.wait_for_timeout(900)
        res = await pg.inner_text('section[aria-label="Your results"]')
        check('Trades the tool agreed with when you bought: 1 (average +20.0% a trade); trades against it: 1 (average -10.0%)' in res, f'journal: results with the tool and against it: {res[-300:]!r}')
        check(not errs, f'no page errors in the with-or-against results {errs}')
        await pg.close()

        # ---- the position-size rules made exact (PREREGISTERED.md, section 6): the page runs lib/policy.js
        pg, errs = await page_with(ctx, base, fresh)
        v = await pg.evaluate('''() => { const S = __sc; return {
            r0: S.buyRoom(0, 10000), r99: S.buyRoom(990, 10000), w99: S.worthAnOrder(S.buyRoom(990, 10000)), r99b: S.buyRoom(9900, 100000), w99b: S.worthAnOrder(S.buyRoom(9900, 100000)),
            r10: S.buyRoom(1000, 10000), rNoise: S.buyRoom(0.1 * 3, 3), r12: S.buyRoom(1200, 10000), rNew: S.buyRoom(900, 10000),
            t15: S.trimSale(1500, 10000), t1501: S.trimSale(1501, 10000), t20: S.trimSale(2000, 10000), t12: S.trimSale(1200, 10000),
            s40: S.sectorOpen(400, 1000), s39: S.sectorOpen(399.99, 1000), sz50: S.sizeTrim(2000, 10000), szSmall: S.sizeTrim(160, 1000), rules: S.POLICY_RULES }; }''')
        check(v['r0'] == 1000 and abs(v['r99'] - 10) < 1e-9 and v['w99'] is False and abs(v['r99b'] - 100) < 1e-9 and v['w99b'] is True, f'page rules: a new stock takes up to 10%; 9.9% leaves 0.1% of the portfolio, an order only if that is $100 or more: {v}')
        check(v['r10'] == 0 and v['rNoise'] == 0 and v['r12'] == 0 and abs(v['rNew'] - 100) < 1e-9, 'page rules: at 10% (even with a rounding error) and above, no room')
        check(v['t15'] == 0 and abs(v['t1501'] - 501) < 1e-9 and abs(v['t20'] - 1000) < 1e-9 and v['t12'] == 0, 'page rules: exactly 15% is kept, above it goes back to 10%, between 10% and 15% is held')
        check(v['s40'] is False and v['s39'] is True and abs(v['sz50'] - 1000) < 1e-9 and v['szSmall'] == 0, 'page rules: a sector at 40% is closed; a trim under $100 is not worth an order')
        check(v['rules'] == {'buyCap': 0.1, 'trimAt': 0.15, 'trimTo': 0.1, 'sectorMax': 0.4, 'minOrder': 100}, f"page rules: the approved numbers {v['rules']}")
        # the risk check: a stock at 9.9% of a $10,000 portfolio is blocked (room $10), of a $100,000 one allowed (room $100)
        bc = await pg.evaluate('''() => { __sc.shariah.SHL.add({ kind: 'check', t: 'AAA', status: 'compliant', checked: (() => { const d = new Date(); d.setDate(d.getDate() - 3); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })(), source: 'zoya_app', evidence: 'test fixture' });
            const scr = { by: new Map([['AAA', { shariah: 'pass', sector: 'Tech' }]]), priceDate: __sc.screen().priceDate };
            const snap = (v, tot) => ({ byT: new Map([['AAA', v]]), bySector: new Map([['Tech', v]]), usVal: tot * 0.7, total: tot, n: 7 });
            return [__sc.buyCheck('AAA', scr, snap(990, 10000)), __sc.buyCheck('AAA', scr, snap(9900, 100000)), __sc.buyCheck('AAA', scr, snap(1000, 10000)), __sc.buyCheck('AAA', scr, snap(900, 9000), 1000)]; }''')
        check(not bc[0]['ok'] and 'leaves room for $10.00, under the $100.00 an order needs' in bc[0]['why'][0], f"risk check: 9.9% of $10,000 is blocked: {bc[0]}")
        check(bc[1]['ok'] and abs(bc[1]['room'] - 100) < 1e-6, f"risk check: 9.9% of $100,000 can take $100: {bc[1]}")
        check(not bc[2]['ok'] and 'no buy may take a stock above 10%' in bc[2]['why'][0], f"risk check: exactly 10% is blocked: {bc[2]}")
        check(bc[3]['ok'] and abs(bc[3]['room'] - 100) < 1e-6, f"risk check: the month's money counts in the portfolio ($900 of $9,000 plus $1,000 coming): {bc[3]}")
        check(not errs, f'no page errors checking the rules {errs}')
        await pg.close()
        # 5, 10 and 15 stocks on the Portfolio page, $10,000 in all: the size rule applies at every count
        def book(vals, cash):
            items = [{'t': 'P%02d' % i, 'added': '2026-01-01', 'shares': v / 100, 'cost': 100, 'manual': True, 'px': 100, 'pxDate': fresh} for i, v in enumerate(vals)]
            return {'watch': {'v': 1, 'items': items, 'snap': None, 'prev': None},
                    'advisor': {'v': 1, 'profile': {'horizon': 'long', 'drop': 'hold', 'time': 'mid', 'focus': 'stocks', 'hold': 'auto', 'swing': 'no', 'broker': 'fixed', 'monthlyAed': 0}, 'hp': {}, 'other': [{'id': 'o1', 'sym': 'CASH', 'kind': 'cash', 'market': '', 'shares': None, 'value': cash}]}}
        cases = [(5, [2000, 1000, 1000, 1000, 1000], 4000, {'P00': 'Sell about $1,000.00 (10 shares) to bring it back to 10%'}, ['P01', 'P04']),
                 (10, [1600] + [600] * 9, 3000, {'P00': 'Sell about $600.00 (6 shares) to bring it back to 10%'}, ['P01', 'P09']),
                 (15, [1500, 1550] + [300] * 13, 3050, {'P01': 'Sell about $550.00 (5.5 shares) to bring it back to 10%'}, ['P00', 'P02'])]
        for n, vals, cash, trims, kept in cases:
            pg, errs = await page_with(ctx, base, fresh, book(vals, cash), '', None, {'data/lt-summary.json': LT})
            await pg.click('#nav button:has-text("Portfolio")')
            await pg.wait_for_timeout(1500)
            rows = await pg.evaluate("[...document.querySelectorAll('section[aria-label=\"Advice on what you hold\"] .srow')].map((e) => e.innerText)")
            byT = {r.split('\n')[0].strip(): r for r in rows}
            for t, want in trims.items():
                check(t in byT and 'Trim' in byT[t] and want in byT[t], f'{n} stocks: {t} is trimmed back to 10%: {byT.get(t, "")[:300]!r}')
            for t in kept:
                check(t in byT and 'Trim' not in byT[t], f'{n} stocks: {t} is not trimmed (at or under 15%): {byT.get(t, "")[:200]!r}')
            check(not errs, f'no page errors with {n} stocks {errs}')
            await pg.close()
        # the monthly plan: a buy is capped at the room left, and what is left over goes to the fund; too small a portfolio
        # gets no stock at all (MSFT is the fixture's long-term idea)
        for cash, want, what in [(1500, ['MSFT', 'Capped at $177.23', 'Includes $13.38 your limits leave over'], 'capped'), (500, ['No stock fits right now', 'skipped because your limits block it'], 'too small')]:
            st = book([], cash)
            st['advisor']['profile']['monthlyAed'] = 1000
            pg, errs = await page_with(ctx, base, fresh, st, '', None, {'data/lt-summary.json': LT}, zoya='all')
            await pg.click('#nav button:has-text("Portfolio")')
            await pg.wait_for_timeout(1500)
            plan = await pg.inner_text('section[aria-label="This month"]')
            check(all(w in plan for w in want), f'monthly plan ({what}): {plan[:700]!r}')
            check(not errs, f'no page errors in the monthly plan ({what}) {errs}')
            await pg.close()
        # the stock page says how much room is left; the limits card states the rules exactly
        pg, errs = await page_with(ctx, base, fresh, book([], 10000), '', 'stock-ok', zoya='all')
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1800)
        act = await pg.inner_text('.act-row >> nth=0')
        check('Your 10% limit for one stock allows up to $1,000.00 more in it now' in act, f'stock page: the room left under the 10% limit: {act[:300]!r}')
        await pg.close()
        pg, errs = await page_with(ctx, base, fresh, book([1000], 9000), '', None, {'data/lt-summary.json': LT})
        await pg.click('#nav button:has-text("Portfolio")')
        await pg.wait_for_timeout(1500)
        lim = await pg.inner_text('section[aria-label="Your limits"]')
        check('a stock at 9.9% has room for only 0.1% of the portfolio, and at 10% none' in lim and 'whether you hold 3 stocks or 30' in lim and 'No buy may take a stock above this share' in lim, f'limits card: the exact rules in words: {lim[:900]!r}')
        check(not errs, f'no page errors on the limits card {errs}')
        await pg.close()

        # ---- holdings recorded by hand (3 Nov 2026, instead of broker statements): from a company's page and the Portfolio page
        prof0 = {'horizon': 'long', 'drop': 'hold', 'time': 'mid', 'focus': 'stocks', 'hold': 'auto', 'swing': 'no', 'broker': 'fixed', 'monthlyAed': 0}
        pg, errs = await page_with(ctx, base, fresh, {'watch': {'v': 1, 'items': [], 'snap': None, 'prev': None}, 'advisor': {'v': 1, 'profile': prof0, 'hp': {}, 'other': []}}, '', 'stock-ok')
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1500)
        own = await pg.inner_text('.own-row')
        check('Do you own it?' in own, f'stock page: offers to record a holding: {own!r}')
        await pg.click('.own-row button:has-text("I own it")')
        await pg.wait_for_timeout(300)
        await pg.click('.own-row button:has-text("Save holding")')
        await pg.wait_for_timeout(300)
        bad = await pg.inner_text('.own-row')
        check('Not saved. Enter the number of shares' in bad and 'your average cost per share' in bad, f'stock page: an empty form is not saved: {bad[-200:]!r}')
        await pg.fill('.own-row label:has-text("Shares") input', '10')
        await pg.fill('.own-row label:has-text("Average cost") input', '45')
        await pg.fill('.own-row label:has-text("Date bought") input', '2099-01-01')
        await pg.click('.own-row button:has-text("Save holding")')
        await pg.wait_for_timeout(300)
        check('not in the future' in await pg.inner_text('.own-row'), 'stock page: a date in the future is refused')
        await pg.fill('.own-row label:has-text("Date bought") input', '2026-01-15')
        await pg.click('.own-row button:has-text("Save holding")')
        await pg.wait_for_timeout(800)
        own = await pg.inner_text('.own-card')
        check('Your holding' in own and '$45.00 on average' in own and '+11.1%' in own and 'Edit holding' in own and 'See the chart' in own, f'stock page: the holding card is shown under the quote card: {own!r}')
        w = await pg.evaluate("JSON.parse(localStorage.getItem('watch')).items")
        check(len(w) == 1 and w[0]['t'] == 'KO' and w[0]['shares'] == 10 and w[0]['cost'] == 45 and w[0]['bought'] == '2026-01-15', f'stock page: saved as an owned Watchlist entry: {w}')
        check(await pg.get_attribute('.co-name .star', 'aria-pressed') == 'true', 'stock page: the star shows it is on the Watchlist')
        await pg.click('#nav button:has-text("Portfolio")')
        await pg.wait_for_timeout(1500)
        now = await pg.inner_text('section[aria-label="Your portfolio now"]')
        check('KO' in now and '$920.00' in now, f'portfolio: the holding from the stock page is counted (10 shares at the list price of $92): {now[:500]!r}')
        check(not errs, f'no page errors recording a holding on the stock page {errs}')
        await pg.close()
        pg, errs = await page_with(ctx, base, fresh, {'watch': {'v': 1, 'items': [], 'snap': None, 'prev': None}, 'advisor': {'v': 1, 'profile': {'horizon': 'long', 'drop': 'hold', 'time': 'mid', 'focus': 'stocks', 'hold': 'auto', 'swing': 'no', 'broker': 'fixed', 'monthlyAed': 0}, 'hp': {}, 'other': []}})
        await pg.click('#nav button:has-text("Portfolio")')
        await pg.wait_for_timeout(1500)
        await pg.fill('section[aria-label="Your portfolio now"] input[aria-label="Ticker of a US stock you own"]', 'msft')
        await pg.click('section[aria-label="Your portfolio now"] button:has-text("Add a stock you own")')
        await pg.wait_for_timeout(300)
        await pg.fill('section[aria-label="Your portfolio now"] label:has-text("Shares") input', '2')
        await pg.fill('section[aria-label="Your portfolio now"] label:has-text("Average cost") input', '400')
        await pg.click('section[aria-label="Your portfolio now"] button:has-text("Save holding")')
        await pg.wait_for_timeout(1500)
        now = await pg.inner_text('section[aria-label="Your portfolio now"]')
        check('MSFT' in now and '$1,078.88' in now, f'portfolio: a stock added by hand is counted at the latest price: {now[:600]!r}')
        # a ticker the site does not cover needs its price; a fund belongs with the funds
        await pg.fill('section[aria-label="Your portfolio now"] input[aria-label="Ticker of a US stock you own"]', 'ZZZZ')
        await pg.click('section[aria-label="Your portfolio now"] button:has-text("Add a stock you own")')
        await pg.wait_for_timeout(300)
        note = await pg.inner_text('section[aria-label="Your portfolio now"]')
        check('ZZZZ is not on the site’s list' in note and 'Its price now' in note, 'portfolio: a ticker not on the site asks for its price')
        await pg.fill('section[aria-label="Your portfolio now"] label:has-text("Shares") input', '5')
        await pg.fill('section[aria-label="Your portfolio now"] label:has-text("Average cost") input', '10')
        await pg.fill('section[aria-label="Your portfolio now"] label:has-text("Its price now") input', '12')
        await pg.click('section[aria-label="Your portfolio now"] button:has-text("Save holding")')
        await pg.wait_for_timeout(1500)
        now = await pg.inner_text('section[aria-label="Your portfolio now"]')
        check('ZZZZ' in now and '$60.00' in now, f'portfolio: your own ticker is counted at your price: {now[:700]!r}')
        await pg.fill('section[aria-label="Your portfolio now"] input[aria-label="Ticker of a US stock you own"]', 'ISDW')
        await pg.click('section[aria-label="Your portfolio now"] button:has-text("Add a stock you own")')
        await pg.wait_for_timeout(300)
        check('ISDW is a fund' in await pg.inner_text('section[aria-label="Your portfolio now"]'), 'portfolio: a fund is sent to the funds section')
        # sold: the holding goes, the Watchlist entry stays
        await pg.click('section[aria-label="Your portfolio now"] tr:has-text("MSFT") button:has-text("Sold")')
        await pg.wait_for_timeout(1500)
        w = await pg.evaluate("JSON.parse(localStorage.getItem('watch')).items")
        ms = [x for x in w if x['t'] == 'MSFT']
        check(len(ms) == 1 and not ms[0].get('shares'), f'portfolio: "Sold" clears the holding and keeps MSFT on the Watchlist: {ms}')
        check(not errs, f'no page errors recording holdings on the Portfolio page {errs}')
        await pg.close()

        # ---- system health on the Record page (lib/health.js, written by the nightly build)
        hl = {'version': 1, 'builtAt': '2026-11-04T03:30:00Z', 'priceDate': fresh, 'commit': 'abc1234def', 'worst': 'ok', 'checks': [
            {'id': 'coverage', 'status': 'ok', 'label': 'Companies analysed', 'text': '1,990 of 2,000 (99.5%).'},
            {'id': 'withheld', 'status': 'info', 'label': 'Verdicts withheld', 'text': '350 companies get no verdict.'},
            {'id': 'record', 'status': 'ok', 'label': 'Permanent record', 'text': '3 days recorded, every file intact.'}]}
        for what, fix, rs, want in [
                ('a normal night', hl, {'days': 3, 'chain': {'ok': True}}, ['Everything the nightly run checks is working.', 'Companies analysed. 1,990 of 2,000', 'From the close of', 'Built from version abc1234']),
                ('a record not saved', hl, {'days': 3, 'chain': {'ok': True}, 'saved': False}, ['Working, with 1 thing to know.', 'could not be saved to GitHub']),
                ('a broken record', {**hl, 'worst': 'bad', 'checks': hl['checks'][:2] + [{'id': 'record', 'status': 'bad', 'label': 'Permanent record', 'text': 'A file of the record does not match its fingerprint.'}]}, {'days': 3, 'chain': {'ok': False}}, ['1 problem needs attention', 'does not match its fingerprint']),
                ('no report', None, {'days': 3, 'chain': {'ok': True}}, ['could not be read'])]:
            extra = {'data/lt-summary.json': LT, 'data/record-summary.json': {**rec_summary, **rs}}
            if fix is not None:
                extra['data/health.json'] = fix
            pg, errs = await page_with(ctx, base, fresh, None, '', None, extra)
            await pg.click('#nav button:has-text("Journal")'); await pg.click('#subnav button[data-page="record"]')
            await pg.wait_for_timeout(1500)
            hc = await pg.inner_text('section[aria-label="System health"]')
            check(all(w in hc for w in want), f'system health ({what}): {hc[:500]!r}')
            check(not errs, f'no page errors on the system health card ({what}) {errs}')
            await pg.close()

        # ---- data-health banner on every page that shows advice (display only: no pause, no change to any figure)
        def hchk(i, st, label, text):
            return {'id': i, 'status': st, 'label': label, 'text': text}
        base_checks = [hchk('coverage', 'ok', 'Companies analysed', '1,990 of 2,000 (99.5%).'), hchk('history', 'ok', 'Price history', '1,900 companies with a full price history.'),
                       hchk('earnings', 'warn', 'Earnings dates', '1 day of the calendar could not be read.'), hchk('record', 'ok', 'Permanent record', '3 days recorded, every file intact.')]
        def with_check(i, st, text):
            return [hchk(i, st, i.title(), text) if c['id'] == i else c for c in base_checks]
        hb_base = {'version': 1, 'builtAt': '2026-11-04T03:30:00Z', 'priceDate': fresh, 'commit': 'abc1234def', 'worst': 'bad'}
        hb_cases = [
            ('history unavailable', {**hb_base, 'checks': with_check('history', 'bad', 'The price-history source stopped answering tonight, so charts, swing signals and the chart checks are missing or a day old.')}, fresh,
             ['Data problem tonight', 'Price history unavailable', 'swing trade idea as unconfirmed', 'stopped answering tonight', 'Prices: not late', 'not about the prices', '1 other warning'], ['Prices: late']),
            ('companies missing', {**hb_base, 'checks': with_check('coverage', 'bad', '1,500 of 2,000 (75%).')}, fresh,
             ['Companies missing tonight', 'keep yesterday', '1,500 of 2,000'], ['Price history unavailable']),
            # A record-only hold is a calm status, not a warning banner: the status line says it, the Record page explains it.
            ('record not trusted', {**hb_base, 'checks': with_check('record', 'bad', 'A file of the record does not match its fingerprint.')}, fresh,
             [], ['Price history unavailable']),
            ('unknown check', {**hb_base, 'checks': base_checks + [hchk('newcheck', 'bad', 'A new check', 'Something new failed.')]}, fresh,
             ['Other data problem: A new check', 'Something new failed.'], []),
            ('late prices as well', {**hb_base, 'priceDate': weekday_back(6), 'checks': with_check('history', 'bad', 'The price-history source stopped answering tonight.')}, weekday_back(6),
             ['Price history unavailable', 'Prices: late', 'Advice paused'], ['Prices: not late']),
        ]
        for what, fix, pdate, want, absent in hb_cases:
            for pname in ['stock', 'shortlist', 'watchlist', 'advisor', 'journal', 'record']:
                pg, errs = await page_with(ctx, base, pdate, None, '', None, {'data/lt-summary.json': LT, 'data/record-summary.json': rec_summary, 'data/health.json': fix})
                if pname != 'stock':
                    if pname in ('shortlist', 'record'):
                        await pg.click('#nav button[data-page="%s"]' % ('stock' if pname == 'shortlist' else 'journal'))
                        await pg.click(f'#subnav button[data-page="{pname}"]')
                    else:
                        await pg.click(f'#nav button[data-page="{pname}"]')
                await pg.wait_for_timeout(900)
                vis = await pg.locator('#healthBanner').is_visible()
                if pname == 'record':
                    check(not vis, f'health banner ({what}): not repeated on the Record page, which has the full card')
                elif what == 'record not trusted':
                    stamps = await pg.inner_text('#dataStatus')
                    check(not vis, f'health banner ({what}) on {pname}: not shown, the record hold is a calm status line')
                    check('results on hold' in stamps, f'health banner ({what}) on {pname}: the status line says the record results are on hold')
                    check(await pg.locator('.hint.stale').count() == 0, f'health banner ({what}) on {pname}: advice is not paused by it')
                else:
                    txt = (await pg.inner_text('#healthBanner')) if vis else ''
                    check(vis and all(w in txt for w in want) and not any(a in txt for a in absent), f'health banner ({what}) on {pname}: {txt[:300]!r}')
                    if what != 'late prices as well':
                        check(await pg.locator('.hint.stale').count() == 0, f'health banner ({what}) on {pname}: advice is not paused by it')
                check(not errs, f'no page errors with the health banner ({what}, {pname}) {errs}')
                await pg.close()
        for what, fix in [('a normal night', {**hb_base, 'worst': 'ok', 'checks': base_checks}), ('only warnings', {**hb_base, 'worst': 'warn', 'checks': with_check('earnings', 'warn', 'x')}), ('no report', None)]:
            extra = {'data/lt-summary.json': LT, 'data/record-summary.json': rec_summary}
            if fix is not None:
                extra['data/health.json'] = fix
            pg, errs = await page_with(ctx, base, fresh, None, '', None, extra)
            await pg.click('#nav button[data-page="watchlist"]')
            await pg.wait_for_timeout(900)
            check(not await pg.locator('#healthBanner').is_visible(), f'no health banner for {what}')
            check(not errs, f'no page errors without a health banner ({what}) {errs}')
            await pg.close()

        # ---- Shariah ledger (stage 4): the page, the form, storage, the integrity check and the backup
        today = dt.date.today()
        iso = lambda d: d.isoformat()
        ago = lambda n: iso(today - dt.timedelta(days=n))
        hold = {'watch': {'v': 1, 'items': [{'t': 'AAA', 'added': '2026-01-01', 'shares': 10, 'cost': 100}, {'t': 'BBB', 'added': '2026-01-01', 'shares': 5, 'cost': 50}], 'snap': None, 'prev': None}}

        async def lg_record(pg, ticker, status, date, source, evidence, change=None):
            form = pg.locator('#page-shariah form.editbox').first
            await form.locator('select[aria-label="Ticker"]').select_option(ticker)
            await form.locator('select[aria-label="Status on Zoya"]').select_option(status)
            await form.locator('input[type=date]').first.fill(date)
            await form.locator('select[aria-label="Source"]').select_option(source)
            await form.locator('textarea').fill(evidence)
            if change:
                await form.locator('input[type=date]').nth(1).fill(change)
            await form.locator('button[type=submit]').click()
            await pg.wait_for_timeout(400)

        lg_store = lambda pg: pg.evaluate("JSON.parse(localStorage.getItem('shariah') || 'null')")
        pg, errs = await page_with(ctx, base, fresh, hold, '&p=shariah')
        txt = await pg.inner_text('#page-shariah')
        check('Shariah ledger' in txt and 'AAA' in txt and 'BBB' in txt, 'ledger page lists both holdings')
        check(txt.count('Not recorded') == 2 and 'No Shariah record for this holding' in txt, 'a holding with no record is flagged as missing, not assumed compliant')
        check('Inactive: pending a scholar-approved method' in txt and 'pending a method confirmed by a qualified Shariah scholar' in txt, 'purification shows as inactive pending a scholar-approved method')
        check(await pg.locator('#nav button[aria-current="page"]').inner_text() == 'Portfolio', 'the Portfolio tab stays highlighted on the ledger page')
        check(await pg.locator('#page-shariah a[href^="https://zoya.finance/stocks/"]').count() == 2, 'each holding links to its Zoya page')

        # a check without evidence is refused and nothing is stored
        await lg_record(pg, 'AAA', 'compliant', ago(3), 'zoya_app', '')
        check('evidence is required' in await pg.inner_text('#page-shariah form.editbox'), 'no evidence: refused with a clear message')
        check(await lg_store(pg) is None, 'a refused entry is not stored')
        # a future date is refused
        await lg_record(pg, 'AAA', 'compliant', iso(today + dt.timedelta(days=1)), 'zoya_app', 'x')
        check(await lg_store(pg) is None, 'a future date is not stored')

        await lg_record(pg, 'AAA', 'compliant', ago(3), 'zoya_app', 'Zoya app screen, status Compliant')
        txt = await pg.inner_text('#page-shariah')
        due = iso(today - dt.timedelta(days=3) + dt.timedelta(days=90))
        check('Recorded as compliant on Zoya' in txt and f'Recheck due {due}' in txt, f'compliant check shows its 90-day recheck date {due}')
        st = await lg_store(pg)
        check(st and len(st['entries']) == 1 and st['entries'][0]['evidence'] == 'Zoya app screen, status Compliant', 'the entry is stored on this device with its evidence')
        check(await pg.evaluate("JSON.parse(localStorage.getItem('shariah_anchor')).count") == 1, 'the anchor is stored in its own key')

        # unconfirmed source counts for nothing
        await lg_record(pg, 'BBB', 'compliant', ago(2), 'other', 'a blog post')
        txt = await pg.inner_text('#page-shariah')
        check('Unconfirmed: compliant (not from Zoya)' in txt and 'Nothing here comes from Zoya' in txt, 'a status from another source is kept but flagged as unconfirmed')

        # compliant -> not compliant opens the 90-day exit deadline, counted from the change date
        change = ago(10)
        await pg.locator('#page-shariah form.editbox').first.locator('select[aria-label="Status on Zoya"]').select_option('non_compliant')
        await lg_record(pg, 'AAA', 'non_compliant', ago(1), 'zoya_web', 'Zoya site shows Not Compliant', change)
        txt = await pg.inner_text('#page-shariah')
        dl = iso(today - dt.timedelta(days=10) + dt.timedelta(days=90))
        check('Changed from compliant to not compliant' in txt, 'the change from compliant to not compliant is detected')
        check(f'Exit deadline {dl}' in txt and '80 days left' in txt, f'exit deadline is 90 days from the change date: {dl}, 80 days left')
        check(not await pg.locator('#page-shariah form.editbox').first.locator('input[type=date]').nth(1).is_visible(), 'the change-date field is hidden again after saving')

        # exit steps
        card = pg.locator('#page-shariah section[aria-label="AAA"]')
        await card.locator('button:has-text("Update the exit")').click()
        xf = card.locator('form.editbox')
        await xf.locator('select').select_option('in_progress')
        await xf.locator('input[type=text]').fill('sell order placed')
        await xf.locator('button[type=submit]').click()
        await pg.wait_for_timeout(400)
        txt = await pg.inner_text('#page-shariah section[aria-label="AAA"]')
        check('Exit: In progress' in txt, 'the exit step is recorded and shown')
        st = await lg_store(pg)
        check([e['kind'] for e in st['entries']] == ['check', 'check', 'check', 'exit'], 'entries are only ever added: ' + str([e['kind'] for e in st['entries']]))

        # a correction strikes an entry through and keeps it
        before = len(st['entries'])
        card = pg.locator('#page-shariah section[aria-label="BBB"]')
        await card.locator('summary').click()
        await card.locator('button.tk:has-text("Correct")').first.click()
        await card.locator('input[type=text]').first.fill('read the wrong stock')
        await card.locator('button:has-text("Strike through")').click()
        await pg.wait_for_timeout(400)
        st = await lg_store(pg)
        check(len(st['entries']) == before + 1 and st['entries'][-1]['kind'] == 'correction' and st['entries'][1]['status'] == 'compliant', 'a correction adds an entry and leaves the original in place')
        check(await pg.locator('#page-shariah section[aria-label="BBB"] .lg-void').count() == 1, 'the corrected entry shows struck through')
        check('Not recorded' in await pg.inner_text('#page-shariah section[aria-label="BBB"]'), 'after the correction BBB has no counted record again')
        ok_chain = await pg.evaluate("(() => { const s = JSON.parse(localStorage.getItem('shariah')); return __sc.shariah.verifyLedger(s.entries).ok; })()")
        check(ok_chain, 'the chain verifies in the browser with the same code as the tests')
        check('History intact' in await pg.inner_text('#page-shariah'), 'the page says the history is intact')
        check(not errs, f'no page errors on the ledger page {errs}')

        # the Portfolio summary (profile filled in so the full page renders)
        full = {**hold, 'advisor': {'v': 1, 'profile': {'horizon': 'long', 'drop': 'hold', 'time': 'mid', 'focus': 'test', 'hold': 'auto', 'swing': 'no', 'broker': 'tiered', 'monthlyAed': 1000}, 'coreName': 'ISDW', 'core': None, 'safe': None, 'hp': {}, 'other': []}}
        pg, errs = await page_with(ctx, base, fresh, full, '&p=advisor')
        await pg.wait_for_timeout(800)
        gl = pg.locator('#page-advisor section[aria-label="Portfolio at a glance"]')
        check(await gl.count() == 1, 'Portfolio page starts with the at-a-glance card')
        if await gl.count():
            gt = await gl.inner_text()
            check('Limits check' in gt and '$' in gt and not any(w in gt for w in ('BUY', 'SELL', 'WAIT')), f'at-a-glance card: total, limits check, no verdict words: {gt[:300]!r}')
            await pg.set_viewport_size({'width': 390, 'height': 844}); await pg.wait_for_timeout(300)
            check(await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'at-a-glance card: no sideways scroll at 390px')
        rb = pg.locator('#page-advisor section[aria-label="Rebalance"]')
        check(await rb.count() == 1, 'Portfolio page has the rebalance card')
        if await rb.count():
            rbt = await rb.inner_text()
            check('points above your target' in rbt or 'points below your target' in rbt or 'on your target' in rbt, f'rebalance: drift is stated in points against the target: {rbt[:400]!r}')
            check(not any(w in rbt for w in ('BUY', 'SELL', 'WAIT')) and 'undefined' not in rbt and 'NaN' not in rbt, 'rebalance: no verdict words, no stray values')
            await rb.locator('input').first.fill('10')
            await rb.locator('button:has-text("Set")').first.click(); await pg.wait_for_timeout(600)
            rbt2 = await pg.locator('#page-advisor section[aria-label="Rebalance"]').inner_text()
            check('target 10%' in rbt2, f'rebalance: a target set for one stock is kept and used: {rbt2[-300:]!r}')
            check(await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'rebalance card: no sideways scroll')
        card = pg.locator('#page-advisor section[aria-label="Shariah ledger"]')
        check(await card.count() == 1, 'Portfolio page shows the Shariah ledger summary card')
        if await card.count():
            check('need' in await card.inner_text() and 'Zoya is the final word' in await card.inner_text(), 'the summary says what needs action and that Zoya is final')
            await card.locator('button:has-text("Open the ledger")').click()
            await pg.wait_for_timeout(500)
            check(await pg.locator('#page-shariah').is_visible(), 'the button opens the ledger page')
        check(not errs, f'no page errors on the Portfolio page with the ledger card {errs}')
        await pg.close()

        # tampering with the stored history is caught and blocks adding
        pg, errs = await page_with(ctx, base, fresh, hold, '&p=shariah')
        await lg_record(pg, 'AAA', 'compliant', ago(5), 'zoya_app', 'screen')
        await lg_record(pg, 'BBB', 'compliant', ago(4), 'zoya_app', 'screen')
        await pg.evaluate("(() => { const s = JSON.parse(localStorage.getItem('shariah')); s.entries[0].status = 'non_compliant'; localStorage.setItem('shariah', JSON.stringify(s)); })()")
        await pg.goto(base + '?selftest=1&p=shariah')
        await pg.wait_for_timeout(1000)
        txt = await pg.inner_text('#page-shariah')
        check('failed its check' in txt and 'does not match its hash' in txt, 'an edited entry is reported by the page')
        await lg_record(pg, 'AAA', 'compliant', ago(1), 'zoya_app', 'another')
        check(len((await lg_store(pg))['entries']) == 2, 'nothing can be added to a ledger that fails its check')
        await pg.evaluate("(() => { const s = JSON.parse(localStorage.getItem('shariah')); s.entries[0].status = 'compliant'; s.entries.pop(); localStorage.setItem('shariah', JSON.stringify(s)); })()")
        await pg.goto(base + '?selftest=1&p=shariah')
        await pg.wait_for_timeout(1000)
        txt = await pg.inner_text('#page-shariah')
        check('failed its check' in txt and 'removed' in txt, 'entries cut off the end are caught by the anchor')
        await pg.close()

        # no horizontal scroll on a phone
        pg, errs = await page_with(ctx, base, fresh, hold, '&p=shariah')
        await pg.set_viewport_size({'width': 390, 'height': 844})
        await lg_record(pg, 'AAA', 'non_compliant', ago(1), 'zoya_app', 'a long piece of evidence ' * 12, ago(2))
        await pg.wait_for_timeout(300)
        wide = await pg.evaluate('document.documentElement.scrollWidth - window.innerWidth')
        check(wide <= 1, f'the ledger page does not scroll sideways on a phone ({wide}px over)')
        await pg.close()

        # backup round trip: the ledger travels in the backup file, is joined not overwritten, and a damaged copy is refused
        pg, errs = await page_with(ctx, base, fresh, hold, '&p=shariah')
        await lg_record(pg, 'AAA', 'compliant', ago(5), 'zoya_app', 'screen')
        await lg_record(pg, 'BBB', 'non_compliant', ago(2), 'zoya_app', 'screen B', ago(4))
        await pg.click('#nav button:has-text("Journal")')
        await pg.wait_for_timeout(800)
        async with pg.expect_download() as dl:
            await pg.click('button:has-text("Save backup")')
        path = await (await dl.value).path()
        saved = json.load(open(path))
        check(len(saved['extra']['shariah']['entries']) == 2 and saved['extra']['shariah']['anchor']['count'] == 2, 'the backup file holds the ledger and its anchor')
        keep = lambda: [e['hash'] for e in saved['extra']['shariah']['entries']]
        await pg.evaluate('localStorage.clear()')
        await pg.goto(base + '?selftest=1&p=journal')
        await pg.wait_for_timeout(900)
        await pg.set_input_files('#page-journal input[type=file]', path)
        await pg.wait_for_timeout(900)
        back = await lg_store(pg)
        check(back and [e['hash'] for e in back['entries']] == keep(), 'restoring a backup brings the ledger back unchanged')
        check('Shariah ledger:' in await pg.inner_text('#page-journal'), 'the restore message mentions the ledger')
        await pg.wait_for_timeout(1500)
        await pg.set_input_files('#page-journal input[type=file]', path)
        await pg.wait_for_timeout(600)
        check(len((await lg_store(pg))['entries']) == 2, 'loading the same backup again adds nothing')
        await pg.wait_for_timeout(1500)
        # a backup with an edited entry is not merged
        bad = json.loads(json.dumps(saved))
        bad['extra']['shariah']['entries'][0]['status'] = 'non_compliant'
        bp = os.path.join(tmp, 'bad-backup.json'); json.dump(bad, open(bp, 'w'))
        await pg.evaluate('localStorage.clear()')
        await pg.goto(base + '?selftest=1&p=journal')
        await pg.wait_for_timeout(900)
        await pg.set_input_files('#page-journal input[type=file]', bp)
        await pg.wait_for_timeout(600)
        check(await lg_store(pg) is None and 'does not pass its own check' in await pg.inner_text('#page-journal'), 'a backup whose ledger was edited is refused, nothing is imported')
        await pg.wait_for_timeout(1500)
        # a backup with entries cut off the end is not merged
        cut = json.loads(json.dumps(saved))
        cut['extra']['shariah']['entries'] = cut['extra']['shariah']['entries'][:1]
        cp = os.path.join(tmp, 'cut-backup.json'); json.dump(cut, open(cp, 'w'))
        await pg.set_input_files('#page-journal input[type=file]', cp)
        await pg.wait_for_timeout(600)
        check(await lg_store(pg) is None and 'removed' in await pg.inner_text('#page-journal'), 'a backup with entries cut off the end is refused')
        check(not errs, f'no page errors during the ledger backup tests {errs}')
        await pg.close()

        # ---- stage 4, decisions of 6 November: purification is off, new buys need a current Zoya check in the ledger, the
        # 90-day countdown starts only from a confirmed move from compliant. The tests above use a compliant ledger; these use every other state.
        SEED_SPEC = r"""(specs) => { const S = window.__sc.shariah; const p = (n) => String(n).padStart(2, '0');
          const iso = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
          let e = []; for (const x of specs) { const f = x.kind === 'purification' ? { kind: 'purification', t: x.t, action: 'due', amount: x.amount, currency: 'USD', asOf: iso(x.ago), basis: 'Scholar X, fixture' }
              : { kind: 'check', t: x.t, status: x.status, checked: iso(x.ago), source: x.source || 'zoya_app', evidence: 'test fixture' };
            if (x.change != null) f.changeDate = iso(x.change);
            const r = S.appendEntry(e, f, iso(0), new Date().toISOString()); if (!r.ok) throw new Error(r.errors.join('; ')); e = r.entries; }
          localStorage.setItem('shariah', JSON.stringify({ v: 1, entries: e })); localStorage.setItem('shariah_anchor', JSON.stringify(window.__sc.shariah.anchorOf(e))); }"""

        async def ko_action(specs, tamper=False, st=None):
            pg, errs = await page_with(ctx, base, fresh, st or book([], 10000), '', 'stock-ok')
            if specs is not None:
                await pg.evaluate(SEED_SPEC, specs)
            if tamper:
                await pg.evaluate("() => { const d = JSON.parse(localStorage.getItem('shariah')); d.entries[0].evidence = 'edited afterwards'; localStorage.setItem('shariah', JSON.stringify(d)); }")
            await pg.goto(base + '?selftest=1&t=KO')
            await pg.wait_for_timeout(1500)
            act = await pg.inner_text('.act-row >> nth=0')
            await pg.close()
            return act, errs

        ALLOW = 'Your 10% limit for one stock allows up to $1,000.00 more in it now'
        gate_cases = [
            ('no ledger at all', None, 'Blocked by the Shariah ledger', 'no record in your Shariah ledger'),
            ('empty ledger', [], 'Blocked by the Shariah ledger', 'no record in your Shariah ledger'),
            ('only another ticker has a record', [{'t': 'AAPL', 'status': 'compliant', 'ago': 3}], 'Blocked by the Shariah ledger', 'no record in your Shariah ledger'),
            ('compliant on Zoya, 3 days ago', [{'t': 'KO', 'status': 'compliant', 'ago': 3}], None, None),
            ('compliant on Zoya, 89 days ago', [{'t': 'KO', 'status': 'compliant', 'ago': 89}], None, None),
            ('compliant on Zoya, 90 days ago (the recheck day)', [{'t': 'KO', 'status': 'compliant', 'ago': 90}], None, None),
            ('compliant on Zoya, 91 days ago: stale', [{'t': 'KO', 'status': 'compliant', 'ago': 91}], 'Blocked by the Shariah ledger', 'is stale: last checked'),
            ('compliant on Zoya, 400 days ago: stale', [{'t': 'KO', 'status': 'compliant', 'ago': 400}], 'Blocked by the Shariah ledger', 'is stale: last checked'),
            ('not compliant on Zoya', [{'t': 'KO', 'status': 'compliant', 'ago': 60}, {'t': 'KO', 'status': 'non_compliant', 'ago': 5, 'change': 8}], 'Blocked by the Shariah ledger', 'Zoya shows it as not compliant'),
            ('questionable on Zoya', [{'t': 'KO', 'status': 'compliant', 'ago': 60}, {'t': 'KO', 'status': 'questionable', 'ago': 5}], 'Blocked by the Shariah ledger', 'questionable'),
            ('compliant, but not from Zoya', [{'t': 'KO', 'status': 'compliant', 'ago': 3, 'source': 'other'}], 'Blocked by the Shariah ledger', 'nothing in your Shariah ledger for it comes from Zoya'),
            ('Zoya compliant, then a newer entry that is not from Zoya', [{'t': 'KO', 'status': 'compliant', 'ago': 30}, {'t': 'KO', 'status': 'compliant', 'ago': 3, 'source': 'other'}], 'Blocked by the Shariah ledger', 'not from Zoya, so its status is not confirmed'),
            ('back to compliant after not compliant', [{'t': 'KO', 'status': 'compliant', 'ago': 60}, {'t': 'KO', 'status': 'non_compliant', 'ago': 20, 'change': 22}, {'t': 'KO', 'status': 'compliant', 'ago': 2}], None, None),
        ]
        for name, specs, title, reason in gate_cases:
            act, errs = await ko_action(specs)
            # 29 Nov 2026 (user's decision): the Shariah ledger no longer gates the buy line on a stock page; the monthly plan still does
            check(ALLOW in act and 'Blocked' not in act, f'new-buy gate, {name}: the stock-page buy line is not blocked by the ledger: {act[:260]!r}')
            check(not errs, f'no page errors in the new-buy gate case {name} {errs}')
        act, errs = await ko_action([{'t': 'KO', 'status': 'compliant', 'ago': 3}], tamper=True)
        check(ALLOW in act and 'Blocked' not in act, f'new-buy gate, ledger edited afterwards: the stock-page buy line is not blocked by the ledger: {act[:300]!r}')

        # the same gate on the Portfolio page: the plan gives a blocked stock no money and says why; a held stock is not sold for it
        gl_state = {'watch': {'v': 1, 'items': [{'t': 'AAPL', 'added': '2026-01-01', 'shares': 2, 'cost': 150}, {'t': 'MSFT', 'added': '2026-01-01', 'shares': 1, 'cost': 300}, {'t': 'KO', 'added': '2026-03-01'}], 'snap': None, 'prev': None},
                    'advisor': {'v': 1, 'profile': {'horizon': 'long', 'drop': 'hold', 'time': 'mid', 'focus': 'test', 'hold': 'auto', 'swing': 'no', 'broker': 'tiered', 'monthlyAed': 1000}, 'hp': {}, 'other': [{'id': 'o1', 'sym': 'ISDW', 'kind': 'fund', 'market': '', 'shares': None, 'value': 5000}]}}

        async def advice(specs):
            pg, errs = await page_with(ctx, base, fresh, gl_state, '', None, {'data/lt-summary.json': LT}, with_events)
            if specs is not None:
                await pg.evaluate(SEED_SPEC, specs)
            await pg.goto(base + '?selftest=1&p=advisor')
            await pg.wait_for_timeout(1800)
            rows = await pg.evaluate("[...document.querySelectorAll('section[aria-label=\"Advice on what you hold\"] .srow')].map((e) => e.innerText)")
            plan = await pg.inner_text('section[aria-label="This month"]')
            full = await pg.inner_text('#page-advisor')
            await pg.close()
            return {r.split('\n')[0].strip(): r for r in rows}, plan, full, errs
        every = [{'t': t, 'status': 'compliant', 'ago': 3} for t in ('AAPL', 'MSFT', 'KO')]
        base_rows, base_plan, base_full, e0 = await advice(every)
        for name, specs in [('no ledger', None), ('stale', [{'t': t, 'status': 'compliant', 'ago': 120} for t in ('AAPL', 'MSFT', 'KO')]),
                            ('non-compliant, never recorded as compliant', [{'t': t, 'status': 'non_compliant', 'ago': 3, 'change': 5} for t in ('AAPL', 'MSFT', 'KO')]),
                            ('questionable', [{'t': t, 'status': 'questionable', 'ago': 3} for t in ('AAPL', 'MSFT', 'KO')])]:
            rows, plan, full, errs = await advice(specs)
            acts = {t: (r.split('\n')[1] if '\n' in r else '') for t, r in rows.items()}
            base_acts = {t: (r.split('\n')[1] if '\n' in r else '') for t, r in base_rows.items()}
            moved = {t: (base_acts.get(t), acts.get(t)) for t in set(acts) | set(base_acts) if acts.get(t) != base_acts.get(t)}
            check(all(b == 'Add' and a == 'Hold' for b, a in moved.values()), f'ledger {name}: the only change to what you hold is that an Add becomes a Hold, never a sale: {moved}')
            check(not any(a in ('Sell', 'Trim', 'Take profit') and base_acts.get(t) != a for t, a in acts.items()), f'ledger {name}: nothing is sold or trimmed because of it')
            check('KO' not in plan.split('Shariah ledger:')[0] or 'Shariah ledger' in plan, f'ledger {name}: the plan does not send money to a blocked stock without saying so')
            check(not errs, f'no page errors on the Portfolio page, ledger {name} {errs}')
        rows, plan, full, errs = await advice(None)
        check('Shariah ledger: no new money goes to AAPL, MSFT' in plan, f'portfolio, no ledger: the plan says which stocks get no new money and why: {plan[-500:]!r}')
        check('Holding and selling are not affected' in plan, 'the plan note says holding and selling are not affected')

        # the Shortlist marks a buy candidate that has no current Zoya check; and the reason is a few words, not a bare "blocked"
        pg, errs = await page_with(ctx, base, fresh, {}, '&p=shortlist', None, None, with_events)
        sl_txt = await pg.inner_text('#page-shortlist')
        check('Blocked: no Zoya record' in sl_txt, f'shortlist: a buy candidate without a Zoya record in the ledger is marked: {sl_txt[:400]!r}')
        await pg.evaluate(SEED_SPEC, [{'t': 'AAPL', 'status': 'compliant', 'ago': 3}, {'t': 'MSFT', 'status': 'non_compliant', 'ago': 3, 'change': 4}, {'t': 'KO', 'status': 'compliant', 'ago': 100}])
        await pg.goto(base + '?selftest=1&p=shortlist')
        await pg.wait_for_timeout(1500)
        sl_txt = await pg.inner_text('#page-shortlist')
        check('Blocked: Zoya check stale' in sl_txt or 'Blocked: not compliant on Zoya' in sl_txt or 'KO' not in sl_txt, f'shortlist: stale and non-compliant records are named in the tag: {sl_txt[:400]!r}')
        check(not errs, f'no page errors on the Shortlist {errs}')
        await pg.close()

        # ---- the monthly plan when the Shariah gate keeps stock money out of stocks (change of 6 November): the money is held as cash,
        # shown, explained, and never moved to the fund, a sukuk fund or any other investment; the 70/30 mix and all other figures stay
        plan_state = json.loads(json.dumps(gl_state))
        plan_state['advisor']['other'][0]['value'] = 3000
        plan_state['advisor']['profile'].update({'focus': 'stocks', 'monthlyAed': 2000})
        PLAN_JS = """() => { const sec = document.querySelector('section[aria-label="This month"]');
          const rows = [...sec.querySelectorAll('table tr')].slice(1).map((r) => ({ label: r.querySelector('b').innerText, note: (r.querySelector('.sm') || {}).innerText || '', amt: parseFloat(r.lastElementChild.innerText.replace(/[$,]/g, '')) }));
          const t = (l) => { const e = document.querySelector(`section[aria-label="${l}"]`); return e ? e.innerText : null; };
          return { rows, mix: t('Your target mix'), now: t('Your portfolio now'), plan: sec.innerText }; }"""

        async def plan_view(specs, st=None):
            pg, errs = await page_with(ctx, base, fresh, st or plan_state, '', None, {'data/lt-summary.json': LT}, with_events)
            if specs is not None:
                await pg.evaluate(SEED_SPEC, specs)
            await pg.goto(base + '?selftest=1&p=advisor')
            await pg.wait_for_timeout(1600)
            v = await pg.evaluate(PLAN_JS)
            await pg.close()
            return v, errs
        fund_of = lambda v: sum(r['amt'] for r in v['rows'] if 'halal world fund' in r['label'] or 'sukuk' in r['label'])
        stock_of = lambda v: sum(r['amt'] for r in v['rows'] if r['label'] in ('KO', 'AAPL', 'MSFT'))
        held_of = lambda v: sum(r['amt'] for r in v['rows'] if r['label'] == 'Held as cash: Shariah ledger')
        total_of = lambda v: sum(r['amt'] for r in v['rows'])
        ok_state = [{'t': t, 'status': 'compliant', 'ago': 3} for t in ('AAPL', 'MSFT', 'KO')]
        good, e0 = await plan_view(ok_state)
        check(stock_of(good) > 100 and held_of(good) == 0, f'plan, valid compliant records: the stock money is used for stocks as normal and nothing is held: {good["rows"]}')
        check('Held as cash' not in good['plan'], 'plan, valid compliant records: no held-cash line')
        check(not e0, f'no page errors in the plan with valid records {e0}')
        blocked_cases = [
            ('empty ledger', None, 'no record in your Shariah ledger'),
            ('ledger with other tickers only', [{'t': 'AAPL', 'status': 'compliant', 'ago': 3}], 'no record in your Shariah ledger'),
            ('stale records', [{'t': t, 'status': 'compliant', 'ago': 120} for t in ('AAPL', 'MSFT', 'KO')], 'is stale'),
            ('non-compliant records', [{'t': t, 'status': 'compliant', 'ago': 60} for t in ('AAPL', 'MSFT', 'KO')] + [{'t': t, 'status': 'non_compliant', 'ago': 5, 'change': 8} for t in ('AAPL', 'MSFT', 'KO')], 'not compliant'),
            ('questionable records', [{'t': t, 'status': 'questionable', 'ago': 3} for t in ('AAPL', 'MSFT', 'KO')], 'questionable'),
            ('records not from Zoya', [{'t': t, 'status': 'compliant', 'ago': 3, 'source': 'other'} for t in ('AAPL', 'MSFT', 'KO')], 'nothing in your Shariah ledger for it comes from Zoya'),
        ]
        for name, specs, why in blocked_cases:
            v, errs = await plan_view(specs)
            held = held_of(v)
            check(abs(held - stock_of(good)) < 0.02, f'plan, {name}: the whole stock part ({stock_of(good):.2f}) is shown as held cash, got {held}: {v["rows"]}')
            check(stock_of(v) == 0, f'plan, {name}: no stock is bought: {v["rows"]}')
            check(abs(fund_of(v) - fund_of(good)) < 0.02, f'plan, {name}: the fund amount did not change ({fund_of(good):.2f} -> {fund_of(v):.2f})')
            check(fund_of(v) <= fund_of(good) + 0.005, f'plan, {name}: the fund amount never goes up because of a blocked stock buy')
            check(abs(total_of(v) - total_of(good)) < 0.02, f'plan, {name}: every dollar of the month is still accounted for ({total_of(v):.2f} vs {total_of(good):.2f})')
            row = next((r for r in v['rows'] if r['label'] == 'Held as cash: Shariah ledger'), None)
            check(row is not None and why in row['note'] and 'current, verified Zoya-compliant record' in row['note'] and 'not moved to' in row['note'], f'plan, {name}: the held cash is explained, with the reason: {row}')
            check('index fund instead' not in v['plan'] and 'goes to the index fund' not in v['plan'], f'plan, {name}: the plan does not tell you to send the stock money to the index fund')
            check(v['mix'] == good['mix'] and v['now'] == good['now'], f'plan, {name}: the target mix and the portfolio figures are exactly the same as with valid records')
            check(not errs, f'no page errors in the plan, {name} {errs}')
        # one stock cleared, the others not: the cleared stock still gets its money, only the rest is held, the fund never rises
        some, es = await plan_view([{'t': 'KO', 'status': 'compliant', 'ago': 3}])
        check(abs(stock_of(some) + held_of(some) - stock_of(good)) < 0.02 and abs(fund_of(some) - fund_of(good)) < 0.02, f'plan, only KO cleared: stock + held cash equals the stock part, the fund is unchanged: {some["rows"]}')
        # once the record is entered and verified, the normal plan comes back, to the cent
        back, eb = await plan_view([{'t': 'AAPL', 'status': 'compliant', 'ago': 90}, {'t': 'MSFT', 'status': 'compliant', 'ago': 90}, {'t': 'KO', 'status': 'compliant', 'ago': 90}])
        check(back['rows'] == good['rows'], f'plan, records entered and current (90 days old, the recheck day): the plan is the normal plan again: {back["rows"]}')
        pg, errs = await page_with(ctx, base, fresh, plan_state, '', None, {'data/lt-summary.json': LT}, with_events)
        await pg.goto(base + '?selftest=1&p=advisor'); await pg.wait_for_timeout(1200)
        before = await pg.evaluate(PLAN_JS)
        check(held_of(before) > 0, 'plan, the same page before the record is entered holds the cash')
        await pg.evaluate(SEED_SPEC, ok_state)
        await pg.goto(base + '?selftest=1&p=advisor'); await pg.wait_for_timeout(1500)
        after = await pg.evaluate(PLAN_JS)
        check(after['rows'] == good['rows'] and held_of(after) == 0, f'plan, after the Zoya record is entered in the ledger, the stock part is used for stocks again: {after["rows"]}')
        await pg.close()
        # a month where the fund has its own share and the limits leave money over: that old rule is unchanged, and the gate adds nothing to it
        fund_state = json.loads(json.dumps(plan_state)); fund_state['advisor']['other'][0]['value'] = 800; fund_state['advisor']['profile']['monthlyAed'] = 3500
        fg, _ = await plan_view(ok_state, fund_state)
        fb, ef = await plan_view(None, fund_state)
        check(abs(fund_of(fg) - fund_of(fb)) < 0.005 and abs(total_of(fg) - total_of(fb)) < 0.02, f'plan, fund with its own share: the empty ledger changes neither the fund amount nor the total ({fund_of(fg)} vs {fund_of(fb)})')
        check(not ef, f'no page errors in the fund-share plan {ef}')
        # stocks-only plan (no fund): blocked stock money is cash, as before, and says why
        only_state = json.loads(json.dumps(plan_state)); only_state['advisor']['profile']['focus'] = 'only'
        og, _ = await plan_view(ok_state, only_state)
        ob, eo = await plan_view(None, only_state)
        check(held_of(ob) > 0 and fund_of(ob) == fund_of(og) == 0 and abs(total_of(ob) - total_of(og)) < 0.02, f'plan, stocks only: the held cash is shown and nothing goes to a fund: {ob["rows"]}')
        check(not eo, f'no page errors in the stocks-only plan {eo}')

        # ---- Stage 5: the investment thesis and decision record. It records and explains; it never changes a call.
        TH_SEED = [{'t': t, 'status': 'compliant', 'ago': 3} for t in ('AAPL', 'MSFT', 'KO')]

        async def th_page(path='&p=advisor', st=None, specs=TH_SEED, late=None, prime=None):
            pg, errs = await page_with(ctx, base, late or fresh, st or gl_state, '', None, {'data/lt-summary.json': LT}, with_events)
            if specs is not None:
                await pg.evaluate(SEED_SPEC, specs)
            if prime:
                await pg.evaluate(prime)
            await pg.goto(base + '?selftest=1' + path)
            await pg.wait_for_timeout(1800)
            return pg, errs

        async def th_rows(pg):
            return await pg.evaluate("[...document.querySelectorAll('section[aria-label=\"Advice on what you hold\"] .srow')].map((e) => e.innerText)")
        TH_FILL = r"""(o) => { const f = document.querySelector('section[aria-label="Thesis for ' + o.t + '"] form');
          const set = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
          const ta = f.querySelectorAll('textarea');
          set(ta[0], o.reason); set(ta[1], o.thesis);
          set(f.querySelector('[aria-label="Catalyst"]'), o.catalyst);
          set(f.querySelector('[aria-label="Risk"]'), o.risk);
          set(f.querySelector('[aria-label="Condition that would break the thesis"]'), o.cond);
          if (o.rule) { const s = f.querySelector('[aria-label="Check it against the data"]'); set(s, o.rule); if (o.value) set(f.querySelector('[aria-label="Price"]'), o.value); }
          if (o.change) set(ta[2], o.change);
          f.requestSubmit(); }"""

        # the Portfolio page: the new card is there, lists each holding without a thesis, and the advice above it is untouched
        pg, errs = await th_page()
        rows0 = await th_rows(pg)
        card = await pg.inner_text('section[aria-label="Thesis and decisions"]')
        check('have no thesis' in card or 'has no thesis' in card, f'portfolio: the card says which holdings have no thesis: {card[:300]!r}')
        check('No thesis recorded for this holding.' in card and 'Write the thesis' in card, 'portfolio: each holding without a thesis offers to write one')
        check(await pg.locator('section[aria-label="Thesis and decisions"] button:has-text("Decision report")').count() >= 1, 'portfolio: a holding with a call has a decision report')
        plan0 = await pg.inner_text('section[aria-label="This month"]')
        check(not errs, f'no page errors on the Portfolio page with the thesis card {errs}')
        await pg.close()

        # write a thesis through the page, then the page shows it, keeps it intact, and the advice is exactly as before
        pg, errs = await th_page()
        await pg.click('section[aria-label="Thesis and decisions"] .srow:has-text("AAPL") button:has-text("Write the thesis")')
        await pg.wait_for_timeout(600)
        check(await pg.locator('section[aria-label="Thesis for AAPL"] form').count() == 1, 'thesis page: opened on the stock, with the form to write the thesis')
        await pg.evaluate(TH_FILL, {'t': 'AAPL', 'reason': 'Cash machine with a loyal customer base.', 'thesis': 'Services growth lifts margins; buybacks shrink the share count.', 'catalyst': 'New services pricing', 'risk': 'Regulation of the app store', 'cond': 'Falls to $50 or lower', 'rule': 'price_below', 'value': '50'})
        await pg.wait_for_timeout(500)
        txt = await pg.inner_text('#page-thesis')
        check('Thesis recorded' in txt and 'Cash machine with a loyal customer base.' in txt and 'History intact: 1 entry' in txt, f'thesis page: the thesis is saved and shown: {txt[:500]!r}')
        st1 = await pg.evaluate("JSON.parse(localStorage.getItem('thesis')).entries")
        check(len(st1) == 1 and st1[0]['kind'] == 'thesis' and st1[0]['evidence']['price'] is not None and st1[0]['evidence']['shariah']['ledgerOk'] is True, 'thesis page: the entry keeps the price of the day and the Shariah ledger result in its evidence')
        ok_v = await pg.evaluate("window.__sc.thesis.verifyThesisLog(JSON.parse(localStorage.getItem('thesis')).entries).ok")
        check(ok_v, 'thesis page: the stored record passes its own check')
        # revise it: a new version with a reason; the original stays word for word
        await pg.click('button:has-text("Revise the thesis")')
        await pg.evaluate(TH_FILL, {'t': 'AAPL', 'reason': 'Cash machine, and now also a growing dividend.', 'thesis': 'Services growth lifts margins; buybacks shrink the share count.', 'catalyst': 'New services pricing', 'risk': 'Regulation of the app store', 'cond': 'Falls to $50 or lower', 'rule': 'price_below', 'value': '50', 'change': 'The dividend started growing faster than I expected.'})
        await pg.wait_for_timeout(500)
        st2 = await pg.evaluate("JSON.parse(localStorage.getItem('thesis')).entries")
        check(len(st2) == 2 and st2[1]['kind'] == 'revision' and st2[1]['revises'] == 0, 'thesis page: a revision is a new entry that names the version it changes')
        check(st2[0] == st1[0], 'thesis page: the original entry is byte for byte what it was')
        txt = await pg.inner_text('#page-thesis')
        check('How the thesis changed' in txt and 'Version 2' in txt and 'The dividend started growing faster than I expected.' in txt and 'Original, written' in txt, f'thesis page: the history shows the original and the change with its reason: {txt[-900:]!r}')
        await pg.click('section[aria-label="Thesis history"] details:nth-of-type(2) summary')
        txt = await pg.inner_text('section[aria-label="Thesis history"]')
        check('was “Cash machine with a loyal customer base.”' in txt and 'now “Cash machine, and now also a growing dividend.”' in txt, 'thesis page: the change is shown as what it was and what it is now')
        check(not errs, f'no page errors on the thesis page {errs}')
        # the Portfolio advice and the plan are exactly as before the record existed
        await pg.goto(base + '?selftest=1&p=advisor')
        await pg.wait_for_timeout(1800)
        check(await th_rows(pg) == rows0, 'a thesis changes no advice on what you hold')
        check(await pg.inner_text('section[aria-label="This month"]') == plan0, 'a thesis changes nothing in this month’s plan')
        await pg.close()

        # a decision report quotes the page's own reasons word for word, saves the data of the day, and cannot be edited
        pg, errs = await th_page(prime=None)
        rows = await th_rows(pg)
        who = None
        for r in rows:
            parts_ = r.split('\n')
            if len(parts_) > 2 and parts_[2] in ('Hold', 'Add', 'Trim', 'Sell', 'Take profit'):
                who = (parts_[0].strip(), parts_[2], r)
                break
        check(who is not None, f'portfolio: at least one holding has a buy, hold, trim or sell call to report on: {rows!r}')
        if who:
            t_, call_, row_text = who
            await pg.click(f'section[aria-label="Thesis and decisions"] .srow:has-text("{t_}") button:has-text("Decision report")')
            await pg.wait_for_timeout(500)
            panel = await pg.inner_text(f'section[aria-label="Thesis and decisions"] .srow:has-text("{t_}") .editbox')
            check(panel.startswith(('Buy', 'Hold', 'Trim', 'Sell')), f'decision report: opens with the decision and the date: {panel[:200]!r}')
            check('Fundamentals:' in panel and 'Valuation:' in panel and 'Chart:' in panel and 'Risk:' in panel and 'Shariah:' in panel, 'decision report: covers fundamentals, valuation, chart, risk and Shariah')
            check('No thesis is recorded for ' + t_ in panel, 'decision report: says plainly when there is no thesis to check the call against')
            await pg.fill(f'section[aria-label="Thesis and decisions"] .srow:has-text("{t_}") .editbox input', 'I left it alone.')
            await pg.click(f'section[aria-label="Thesis and decisions"] .srow:has-text("{t_}") button:has-text("Save this decision")')
            await pg.wait_for_timeout(400)
            ent = await pg.evaluate("JSON.parse(localStorage.getItem('thesis')).entries")
            check(len(ent) == 1 and ent[0]['kind'] == 'decision' and ent[0]['call'] == call_ and ent[0]['userAction'] == 'I left it alone.', f'decision report: saved with the page’s own wording of the call ({call_}) and what you did: {ent!r}'[:300])
            check(all(rs in row_text for rs in ent[0]['reasons']), 'decision report: every saved reason is a sentence the Advice list shows, word for word')
            check(ent[0]['evidence']['asOf'] is not None and ent[0]['evidence']['price'] is not None, 'decision report: the date and price of the data are saved')
            check(await pg.evaluate("window.__sc.thesis.verifyThesisLog(JSON.parse(localStorage.getItem('thesis')).entries).ok"), 'decision report: the record still passes its check')
            check(await th_rows(pg) == rows, 'saving a decision changes no advice on what you hold')
            # a saved entry cannot be edited: changing it is caught
            await pg.evaluate("() => { const d = JSON.parse(localStorage.getItem('thesis')); d.entries[0].action = 'sell'; localStorage.setItem('thesis', JSON.stringify(d)); }")
            await pg.goto(base + '?selftest=1&p=advisor')
            await pg.wait_for_timeout(1500)
            card = await pg.inner_text('section[aria-label="Thesis and decisions"]')
            check('failed its integrity check' in card, f'an edited decision is caught on the Portfolio page: {card[:200]!r}')
            await pg.evaluate("(t) => { window.__scT = t; }", t_)
            await pg.click('section[aria-label="Thesis and decisions"] button:has-text("Open all theses")')
            await pg.wait_for_timeout(700)
            top_ = await pg.inner_text('section[aria-label="Record status"]')
            check('The history failed its check' in top_, f'an edited decision is caught on the thesis page: {top_[:200]!r}')
            res = await pg.evaluate("(() => { const r = window.__sc.thesis.THS.add({ kind: 'close', t: 'AAPL', on: '2026-11-06', note: 'x' }); return r.ok; })()")
            check(res is False, 'nothing can be added to a record that fails its check')
        check(not errs, f'no page errors on the decision report {errs}')
        await pg.close()

        # late data: the page pauses its advice, and a paused row is not a call that can be saved
        pg, errs = await th_page(late=weekday_back(6))
        panel_btn = pg.locator('section[aria-label="Thesis and decisions"] button:has-text("Decision report")')
        n_btn = await panel_btn.count()
        if n_btn:
            await panel_btn.first.click()
            await pg.wait_for_timeout(400)
            ptxt = await pg.inner_text('section[aria-label="Thesis and decisions"] .editbox:not([hidden])')
            check('there is no decision to save' in ptxt and await pg.locator('button:has-text("Save this decision")').count() == 0, f'late data: a paused call cannot be saved as a decision: {ptxt[:240]!r}')
        else:
            check(True, 'late data: no decision report is offered for a paused row')
        check(not errs, f'no page errors with late data {errs}')
        await pg.close()

        # a condition you wrote that is met shows, and only shows
        pg, errs = await th_page(prime="""() => { }""")
        await pg.evaluate("""() => { const S = window.__sc.thesis; const today = (() => { const n = new Date(); return new Date(n.getTime() - n.getTimezoneOffset() * 60000).toISOString().slice(0, 10); })();
          const scr = window.__sc.screen(); const r = scr.by.get('AAPL'); const ev = S.thesisEvidence('AAPL', {});
          const e = S.appendThesis([], { kind: 'thesis', t: 'AAPL', written: today, stance: 'owned', horizon: 'long', reason: 'r', thesis: 'c', catalysts: [{ text: 'x' }], risks: [{ text: 'y' }],
            invalidation: [{ text: 'Price is above $1', rule: { type: 'price_above', value: 1 } }], evidence: ev }, today, new Date().toISOString());
          S.THS.save(e.entries); }""")
        await pg.goto(base + '?selftest=1&p=advisor')
        await pg.wait_for_timeout(1800)
        rows1 = await th_rows(pg)
        card = await pg.inner_text('section[aria-label="Thesis and decisions"]')
        check('A condition you wrote is met today: Price is above $1' in card, f'a written condition that is met is shown: {card[:400]!r}')
        check(rows1 == rows0, 'a met condition changes no advice on what you hold')
        check(not errs, f'no page errors with a met condition {errs}')
        await pg.close()

        # the company page: its thesis in a line, and a buy report only when the page's long-term call is a buy
        pg, errs = await page_with(ctx, base, fresh, {}, '&t=KO', 'stock-ok', None, with_events)
        await pg.wait_for_timeout(1500)
        sc_ = await pg.inner_text('section[aria-label="Your thesis"]')
        check('No thesis recorded for this stock.' in sc_ and 'Write the thesis' in sc_ and 'Decision report for a buy' in sc_, f'company page: the thesis card is there: {sc_[:300]!r}')
        await pg.click('section[aria-label="Your thesis"] button:has-text("Decision report for a buy")')
        await pg.wait_for_timeout(500)
        sc_ = await pg.inner_text('section[aria-label="Your thesis"]')
        check('Save this decision' in sc_ or 'no long-term buy call to save' in sc_, f'company page: the report either offers to save a buy call or says there is none: {sc_[-400:]!r}')
        check(not errs, f'no page errors on the company page {errs}')
        await pg.close()

        # the company page: a long-term buy call is saved with its evidence when the page's call is a buy, and not when the Shariah ledger blocks it
        pg, errs = await page_with(ctx, base, fresh, book([], 10000), '', 'stock-ok')
        await pg.evaluate(SEED_SPEC, [{'t': 'KO', 'status': 'compliant', 'ago': 3}])
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1500)
        call_txt = await pg.inner_text('.act-row >> nth=0')
        await pg.click('section[aria-label="Your thesis"] button:has-text("Decision report for a buy")')
        await pg.wait_for_timeout(500)
        panel = await pg.inner_text('section[aria-label="Your thesis"] .editbox')
        check(panel.startswith('Buy KO') and 'Save this decision' in panel, f'company page: a buy call is offered for saving with its explanation: {panel[:240]!r}')
        await pg.click('section[aria-label="Your thesis"] button:has-text("Save this decision")')
        await pg.wait_for_timeout(400)
        ent = await pg.evaluate("JSON.parse(localStorage.getItem('thesis')).entries")
        check(len(ent) == 1 and ent[0]['action'] == 'buy' and ent[0]['source'] == 'stock' and ent[0]['call'] in call_txt and ent[0]['reasons'][0] in call_txt, f'company page: the saved buy keeps the page’s own title and sentence: {ent[0]["call"]!r} {ent[0]["reasons"]!r}')
        check(ent[0]['evidence']['shariah']['ledgerOk'] is True and ent[0]['evidence']['valuation']['buyBelow'] is not None and ent[0]['evidence']['risk']['limitsAllowBuy'] is True, 'company page: the saved buy keeps the buy price, the limits result and the Shariah ledger result of the day')
        check(not errs, f'no page errors saving a buy call {errs}')
        await pg.close()
        pg, errs = await page_with(ctx, base, fresh, book([], 10000), '', 'stock-ok')
        await pg.goto(base + '?selftest=1&t=KO')
        await pg.wait_for_timeout(1500)
        await pg.click('section[aria-label="Your thesis"] button:has-text("Decision report for a buy")')
        await pg.wait_for_timeout(400)
        panel = await pg.inner_text('section[aria-label="Your thesis"] .editbox')
        # 29 Nov 2026 (user's decision): an empty Shariah ledger no longer stops a buy call being saved
        check('Save this decision' in panel and 'Blocked by the Shariah ledger' not in panel, f'company page: an empty Shariah ledger does not block saving a buy: {panel[:240]!r}')
        check(await pg.evaluate("localStorage.getItem('thesis')") is None, 'company page: nothing was saved yet')
        await pg.close()

        # backups carry the record, and joining one never overwrites what is here
        pg, errs = await th_page()
        res = await pg.evaluate("""() => { const S = window.__sc.thesis; const today = (() => { const n = new Date(); return new Date(n.getTime() - n.getTimezoneOffset() * 60000).toISOString().slice(0, 10); })();
          const ev = S.thesisEvidence('AAPL', {}); const mk = (reason) => ({ kind: 'thesis', t: 'AAPL', written: today, stance: 'owned', horizon: 'long', reason, thesis: 'c', catalysts: [{ text: 'x' }], risks: [{ text: 'y' }], invalidation: [{ text: 'z' }], evidence: ev });
          const local = S.appendThesis([], mk('local reason'), today, new Date().toISOString()).entries;
          const other = S.appendThesis([], mk('other reason'), today, new Date().toISOString()).entries;
          S.THS.save(local);
          const b = window.__sc.backupOf({ trades: [], backup: null });
          const m = window.__sc.mergeBackup({ journal: { trades: [] }, watch: { items: [] }, advisor: { other: [], hp: {} }, shariah: { entries: [] }, thesis: { entries: local } }, { trades: [], extra: { thesis: { entries: other, anchor: null } } });
          return { inBackup: b.extra.thesis.entries.length, mergedOk: m.thesis.ok, kept: m.thesis.entries[0].reason, added: m.thesis.added, verifies: S.verifyThesisLog(m.thesis.entries).ok }; }""")
        check(res['inBackup'] == 1, 'backup: the backup file carries the thesis record')
        check(res['mergedOk'] and res['kept'] == 'local reason' and res['verifies'], f'backup: joining another copy keeps this device’s entries first: {res}')
        check(not errs, f'no page errors in the backup test {errs}')
        await pg.close()

        # ---- the ledger page: the countdown starts only from a confirmed move from compliant, with the change date
        async def ledger_text(specs, held=('AAA',)):
            st = {'watch': {'v': 1, 'items': [{'t': t, 'added': '2026-01-01', 'shares': 10, 'cost': 100} for t in held], 'snap': None, 'prev': None}}
            pg, errs = await page_with(ctx, base, fresh, st, '&p=shariah')
            await pg.evaluate(SEED_SPEC, specs)
            await pg.goto(base + '?selftest=1&p=shariah')
            await pg.wait_for_timeout(900)
            t = await pg.inner_text('#page-shariah section[aria-label="AAA"]')
            await pg.close()
            return t, errs
        t1, e1 = await ledger_text([{'t': 'AAA', 'status': 'non_compliant', 'ago': 3, 'change': 5}])
        check('Exit deadline' not in t1 and 'countdown has not started' in t1 and 'no earlier Zoya check that said compliant' in t1, f'ledger page: a first-ever not-compliant record starts no countdown even with a change date: {t1[:500]!r}')
        t2, e2 = await ledger_text([{'t': 'AAA', 'status': 'compliant', 'ago': 40}, {'t': 'AAA', 'status': 'non_compliant', 'ago': 3}])
        check('Exit deadline' not in t2 and 'status-change date is not recorded' in t2 and 'countdown has not started' in t2, f'ledger page: a confirmed move without its change date starts no countdown: {t2[:500]!r}')
        dl2 = (today - dt.timedelta(days=12) + dt.timedelta(days=90)).isoformat()
        t3, e3 = await ledger_text([{'t': 'AAA', 'status': 'compliant', 'ago': 40}, {'t': 'AAA', 'status': 'non_compliant', 'ago': 3, 'change': 12}])
        check(f'Exit deadline {dl2}' in t3 and '78 days left' in t3, f'ledger page: compliant then not compliant, with the change date: deadline {dl2}: {t3[:500]!r}')
        t4, e4 = await ledger_text([{'t': 'AAA', 'status': 'compliant', 'ago': 120}])
        check('Exit deadline' not in t4 and 'stale' in t4 and 'New buys: blocked' in t4, f'ledger page: a stale record starts no countdown and blocks new buys, and says so: {t4[:500]!r}')
        t5, e5 = await ledger_text([{'t': 'AAA', 'status': 'compliant', 'ago': 40}, {'t': 'AAA', 'status': 'questionable', 'ago': 3}])
        check('Exit deadline' not in t5 and 'New buys: blocked' in t5 and 'questionable' in t5, f'ledger page: a questionable record starts no countdown and blocks new buys: {t5[:500]!r}')
        t6, e6 = await ledger_text([{'t': 'AAA', 'status': 'compliant', 'ago': 3}])
        check('New buys: the ledger allows them' in t6 and 'Your limits and the site’s other checks still apply' in t6, f'ledger page: a current Zoya compliant record says new buys are allowed, and that the other checks still apply: {t6[:500]!r}')
        check(not (e1 or e2 or e3 or e4 or e5 or e6), f'no page errors on the ledger page cases {[e1, e2, e3, e4, e5, e6]}')

        # ---- purification is off: no amount, estimate or calculator anywhere, and the old records are kept
        div_extra = json.load(open(os.path.join(FIX, 'stock-ok.json')))
        div_extra['dividends'] = {'pays': True, 'yield': 0.031, 'perShare': 1.84, 'paidPerShare': 1.84, 'payoutProfit': 0.62, 'payoutFcf': 0.7, 'yearsPaid': 12, 'growth5y': 0.05, 'special': False}
        pg, errs = await page_with(ctx, base, fresh, book([], 10000), '&t=KO', None, {'data/KO.json': div_extra})
        await pg.wait_for_timeout(1000)
        dv = await pg.inner_text('#divCard') if await pg.locator('#divCard').count() else ''
        check('Dividend yield' in dv and '3.10%' in dv, f'dividend card: yield and payout are still shown: {dv[:300]!r}')
        check('Off, pending a scholar-approved method' in dv and 'does not calculate, estimate or show an amount to purify' in dv, f'dividend card: purification is off, pending a scholar-approved method: {dv[-400:]!r}')
        check('purify about' not in dv and 'Impure share' not in dv and '0.50%' not in dv and '0.5%' not in dv and await pg.locator('#divCard input').count() == 0, 'dividend card: no calculator, no amount and no percentage to purify')
        check(await pg.locator('#divCard button:has-text("Open the Shariah ledger")').count() == 1, 'dividend card: a way to the Shariah ledger for keeping a record')
        whole = await pg.evaluate("document.documentElement.textContent")
        check('Purify dividends with the calculator' not in whole and 'Purification calculator' not in whole and 'is estimated from interest income' not in whole, 'no text anywhere sends you to a purification calculator or estimate')
        check(not errs, f'no page errors on the dividend card {errs}')
        await pg.close()
        wl = {'watch': {'v': 1, 'items': [{'t': 'AAPL', 'added': '2026-01-01', 'shares': 2, 'cost': 150}, {'t': 'MSFT', 'added': '2026-01-01', 'shares': 1, 'cost': 300}], 'snap': None, 'prev': None}}
        pg, errs = await page_with(ctx, base, fresh, wl, '&p=watchlist')
        wtxt = await pg.inner_text('#page-watchlist')
        check(re.search(r'(?i)Purification\s+Off\s+pending a scholar-approved method', wtxt) is not None, f'watchlist: the purification figure is replaced by Off, pending a scholar-approved method: {wtxt[:600]!r}')
        check('Purification is switched off: no amount is calculated or estimated' in wtxt and 'estimated from the last 12 months of dividends' not in wtxt, 'watchlist: the estimate note is replaced')
        check(not errs, f'no page errors on the watchlist {errs}')
        await pg.close()
        pg, errs = await page_with(ctx, base, fresh, gl_state, '&p=advisor', None, {'data/lt-summary.json': LT}, with_events)
        ptxt = await pg.inner_text('#page-advisor')
        check('Purification is switched off until a qualified Shariah scholar gives you a method' in ptxt and 'with the calculator' not in ptxt, 'portfolio page: the old "purify with the calculator" step is replaced')
        await pg.close()
        # records kept before the change are preserved, exactly as entered, and no total or figure is made from them
        st = {'watch': {'v': 1, 'items': [{'t': 'AAA', 'added': '2026-01-01', 'shares': 10, 'cost': 100}], 'snap': None, 'prev': None}}
        pg, errs = await page_with(ctx, base, fresh, st, '&p=shariah')
        await pg.evaluate(SEED_SPEC, [{'t': 'AAA', 'status': 'compliant', 'ago': 3}, {'kind': 'purification', 't': 'AAA', 'amount': 12.5, 'ago': 2}, {'kind': 'purification', 't': 'AAA', 'amount': 3.25, 'ago': 1}])
        await pg.goto(base + '?selftest=1&p=shariah')
        await pg.wait_for_timeout(900)
        pc = await pg.inner_text('#page-shariah section[aria-label="Purification"]')
        check('Inactive: pending a scholar-approved method' in pc and 'does not calculate, estimate or show purification amounts' in pc, f'ledger page: purification is marked inactive, pending a scholar-approved method: {pc[:400]!r}')
        check('2 records kept' in pc and '12.5' not in pc and '3.25' not in pc and 'Totals' not in pc, f'ledger page: records are kept but no amount or total is shown in the purification card: {pc!r}')
        hist = await pg.evaluate("document.querySelector('#page-shariah section[aria-label=\"AAA\"]').textContent")
        check('Purification due: 12.5 USD' in hist and 'Purification due: 3.25 USD' in hist and 'basis: Scholar X, fixture' in hist, 'ledger page: both earlier records are still in the stock history, exactly as entered, with their basis')
        stv = await lg_store(pg)
        check(len(stv['entries']) == 3 and [e['kind'] for e in stv['entries']] == ['check', 'purification', 'purification'], 'the history is untouched: three entries')
        check(await pg.evaluate("window.__sc.shariah.verifyLedger(JSON.parse(localStorage.getItem('shariah')).entries).ok"), 'the chain of the earlier records still verifies')
        check(not errs, f'no page errors on the purification card {errs}')
        await pg.close()

        # ---- Stage 6: the portfolio ledger. It records and measures; it never changes a call, a limit or a valuation.
        PF_SEED = [{'t': t, 'status': 'compliant', 'ago': 3} for t in ('AAPL', 'MSFT', 'KO')]

        async def pf_page(path='&p=pfledger', st=None, specs=PF_SEED, wait=1800):
            pg, errs = await page_with(ctx, base, fresh, st or gl_state, '', None, {'data/lt-summary.json': LT}, with_events)
            if specs is not None:
                await pg.evaluate(SEED_SPEC, specs)
            await pg.goto(base + '?selftest=1' + path)
            await pg.wait_for_timeout(wait)
            return pg, errs

        PF_FILL = r"""(o) => { const f = document.querySelector('form[aria-label="Record an entry"]');
          const sel = f.querySelector('select'); sel.value = o.kind; sel.dispatchEvent(new Event('change', { bubbles: true }));
          const set = (label, v) => { const l = [...f.querySelectorAll('label.field')].find((x) => x.querySelector('span') && x.querySelector('span').textContent.startsWith(label)); const i = l.querySelector('input'); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); };
          for (const [k, v] of Object.entries(o.f)) set(k, v);
          if (o.ack) f.querySelector('input[type=checkbox]').checked = true;
          if (!o.nosubmit) f.requestSubmit(); }"""
        PF_STORE = "JSON.parse(localStorage.getItem('portfolio') || '{\"entries\":[]}').entries"
        PF_STATE = "(() => { const S = window.__sc.portfolio; const e = JSON.parse(localStorage.getItem('portfolio') || '{\"entries\":[]}').entries; return S.pfReplay(e); })()"

        async def pf_add(pg, kind, f, ack=False, wait=900):
            await pg.evaluate(PF_FILL, {'kind': kind, 'f': f, 'ack': ack})
            await pg.wait_for_timeout(wait)

        # the Portfolio page: a card for the ledger, "not started", with the advice above it exactly as it was
        pg, errs = await pf_page('&p=advisor')
        rows0 = await th_rows(pg)
        plan0 = await pg.inner_text('section[aria-label="This month"]')
        card = await pg.inner_text('section[aria-label="Portfolio ledger"]')
        check('Not started' in card and 'Start the ledger' in card and 'changes no advice' in card, f'portfolio: the ledger card says it has not started and offers to start: {card[:260]!r}')
        check(await pg.evaluate("localStorage.getItem('portfolio')") is None and await pg.evaluate("localStorage.getItem('portfolio_hist')") is None, 'portfolio: looking at the card writes nothing while the ledger is empty')
        check(not errs, f'no page errors on the Portfolio page with the ledger card {errs}')
        await pg.close()

        # the ledger page: empty, then started from the holdings the Portfolio page already has
        pg, errs = await pf_page()
        txt = await pg.inner_text('#page-pfledger')
        check('No entries yet' in txt and 'Start the ledger from my current holdings' in txt, f'ledger page: an empty ledger says so and offers to start from current holdings: {txt[:300]!r}')
        check('Only on the Portfolio page' in txt and 'AAPL' in txt and 'MSFT' in txt, 'ledger page: the comparison names the holdings that are only on the Portfolio page')
        await pg.click('button:has-text("Start the ledger from my current holdings")')
        prev = await pg.inner_text('#page-pfledger section[aria-label="Compared with Your portfolio"]')
        check('Already held: 2 AAPL at an average of $150.00' in prev and 'Already held: 1 MSFT at an average of $300.00' in prev, f'ledger page: the preview lists the opening entries before anything is written: {prev[-400:]!r}')
        check(await pg.evaluate("localStorage.getItem('portfolio')") is None, 'ledger page: nothing is written until the opening entries are confirmed')
        await pg.click('button:has-text("Add 2 entries")')
        await pg.wait_for_timeout(1500)
        ent = await pg.evaluate(PF_STORE)
        check([(e['kind'], e['t'], e['shares'], e['cost']) for e in ent] == [('open', 'AAPL', 2, 150), ('open', 'MSFT', 1, 300)], f'ledger page: the opening entries are the holdings and their costs: {ent}')
        check(await pg.evaluate("window.__sc.portfolio.verifyPortfolioLog(JSON.parse(localStorage.getItem('portfolio')).entries).ok"), 'ledger page: the stored record passes its own check')
        txt = await pg.inner_text('#page-pfledger')
        check('Record intact: 2 entries' in txt and 'Match' in txt and 'differ' not in txt.split('Compared with')[1][:200], 'ledger page: the ledger and the holdings match after starting')
        pos = await pg.evaluate("window.__sc.portfolio.pfPicture(null)")
        # AAPL 2 x 342 and MSFT 1 x 539.44, put in 600: the gain is the unrealized result
        tot = await pg.inner_text('#page-pfledger section[aria-label="Ledger totals"]')
        check('$1,223.44' in tot and '+$623.44' in tot and '$600.00' in tot, f'ledger page: total value, gain and the money put in are the fixture prices against the costs: {tot[:400]!r}')
        positions = await pg.inner_text('#page-pfledger section[aria-label="Ledger positions"]')
        check('+$384.00' in positions and '+$239.44' in positions, f'ledger page: unrealized result per position: {positions[-500:]!r}')
        h1 = await pg.evaluate("JSON.parse(localStorage.getItem('portfolio_hist') || '{\"lines\":[]}').lines")
        check(len(h1) == 1 and h1[0]['d'] == fresh and abs(h1[0]['v'] - 1223.44) < 0.01 and abs(h1[0]['i'] - 600) < 1e-6, f'ledger page: one value-history line was saved for the price date: {h1}')
        check(not errs, f'no page errors on the ledger page {errs}')
        await pg.close()

        # record cash, a buy that breaks a rule, a sale, a dividend and a fee through the form
        pg, errs = await pf_page('&p=pfledger', specs=PF_SEED)
        await pg.evaluate("(() => { const P = window.__sc.portfolio; for (const f of [{ kind: 'open', t: 'AAPL', date: '2026-09-01', shares: 2, cost: 150 }, { kind: 'open', t: 'MSFT', date: '2026-09-01', shares: 1, cost: 300 }]) P.PFL.add(f); })()")
        await pg.goto(base + '?selftest=1&p=pfledger'); await pg.wait_for_timeout(1500)
        await pf_add(pg, 'deposit', {'Date': '2026-10-01', 'Amount': '1,000', 'Note': 'start'})
        st_ = await pg.evaluate(PF_STATE)
        check(near(st_['cash'], 1000) and near(st_['invested'], 1600), f'form: money put in raises cash and the amount put in: {st_["cash"]} {st_["invested"]}')
        # the buy: rule check shown as you type; unticked, it is not recorded
        await pg.evaluate(PF_FILL, {'kind': 'buy', 'f': {'Ticker': 'ko', 'Date': '2026-10-02', 'Shares': '5', 'Price per share': '90', 'Fees': '1'}, 'nosubmit': True})
        pv = await pg.inner_text('#page-pfledger .pf-preview')
        check('This buy costs $451.00' in pv and 'average cost in KO would be $90.20' in pv, f'form: the buy shows its cost and the new average cost: {pv!r}')
        check('your limit for one stock is 10%' in pv and 'within your' not in pv, f'form: the one-stock limit is applied to the buy: {pv!r}')
        check('Shariah ledger' not in pv or 'current Zoya check that says compliant' in pv, f'form: the Shariah ledger answer is shown (compliant is seeded): {pv!r}')
        await pg.evaluate("document.querySelector('form[aria-label=\"Record an entry\"]').requestSubmit()")
        await pg.wait_for_timeout(500)
        msg = await pg.inner_text('#page-pfledger form[aria-label="Record an entry"] .callout')
        check('breaks a rule' in msg and len(await pg.evaluate(PF_STORE)) == 3, f'form: a buy that breaks a rule is not recorded until you confirm it: {msg!r}')
        await pf_add(pg, 'buy', {'Ticker': 'KO', 'Date': '2026-10-02', 'Shares': '5', 'Price per share': '90', 'Fees': '1'}, ack=True)
        ent = await pg.evaluate(PF_STORE)
        check(len(ent) == 4 and ent[3]['kind'] == 'buy' and ent[3].get('acknowledged') is True and any(r['rule'] == 'buyCap' and r['state'] == 'fail' for r in ent[3]['rules']), f'form: the buy is recorded with the rule check of that day and the confirmation: {ent[3] if len(ent) > 3 else ent}')
        hist_txt = await pg.inner_text('#page-pfledger section[aria-label="Ledger history"]')
        check('Broke a rule' in hist_txt and 'Bought 5 KO at $90.00, fees $1.00' in hist_txt, f'ledger page: the history marks the buy that broke a rule: {hist_txt[:300]!r}')
        await pf_add(pg, 'sell', {'Ticker': 'AAPL', 'Date': '2026-10-20', 'Shares': '1', 'Price per share': '350', 'Fees': '1'})
        await pf_add(pg, 'dividend', {'Ticker': 'KO', 'Date': '2026-10-25', 'Amount': '2.50'})
        await pf_add(pg, 'fee', {'Date': '2026-10-26', 'Amount': '3'})
        st_ = await pg.evaluate(PF_STATE)
        check(near(st_['cash'], 897.5) and near(st_['realized'], 199) and near(st_['dividends'], 2.5) and near(st_['otherFees'], 3) and near(st_['tradeFees'], 2), f'form: cash, realized result, dividends and fees come out right: {st_["cash"]} {st_["realized"]} {st_["dividends"]} {st_["otherFees"]}')
        kos = [p for p in st_['positions'] if p['t'] == 'KO'][0]
        check(near(kos['avgCost'], 90.2) and near(kos['shares'], 5), 'form: the average cost includes the buying fee')
        txt = await pg.inner_text('#page-pfledger')
        check('+$199.00' in txt and 'Sales and realized results' in txt, 'ledger page: the sale and its realized result are listed')
        # limits: AAPL is now 15.3% of the ledger, MSFT 24.1%, KO 20.5%; tech is 66% of the long-term stocks
        positions = await pg.inner_text('#page-pfledger section[aria-label="Ledger positions"]')
        check('Trim about' in positions and 'Your limits: one stock up to 10%' in positions, f'ledger page: positions above the size line show the trim the rule gives: {positions[:700]!r}')
        sec = await pg.inner_text('#page-pfledger section[aria-label="Sector exposure"]')
        check('Technology' in sec and 'no new money' in sec and 'Consumer Staples' in sec, f'ledger page: the sector over its limit says no new money: {sec!r}')
        rk = await pg.inner_text('#page-pfledger section[aria-label="Portfolio risk"]')
        check('Largest holding' in rk and 'MSFT' in rk and 'Over your limit' in rk and 'Largest sector' in rk and 'Technology' in rk and 'not a forecast' in rk, f'ledger page: the risk card names the largest holding and sector against the limits: {rk!r}')
        check(not any(w in rk for w in ['BUY', 'SELL', 'WAIT']), 'ledger page: the risk card has no verdict words')
        check(await pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'ledger page: no sideways scroll with the risk card')
        # the advice on the Portfolio page is not touched by any of this
        await pg.goto(base + '?selftest=1&p=advisor'); await pg.wait_for_timeout(1800)
        check(await th_rows(pg) == rows0, 'a ledger full of entries changes no advice on what you hold')
        check(await pg.inner_text('section[aria-label="This month"]') == plan0, 'a ledger full of entries changes nothing in this month’s plan')
        card = await pg.inner_text('section[aria-label="Portfolio ledger"]')
        check('Worth $' in card and 'Realized +$199.00' in card and 'over your size line' in card and 'at the limit' in card, f'portfolio: the ledger card summarizes value, realized result and the limits: {card!r}')
        check('Two separate records' in card and 'never added together' in card and 'count them once' in card, f'portfolio: the ledger card says it is a separate record from Your portfolio now and that totals are never added together: {card!r}')
        await pg.goto(base + '?selftest=1&p=pfledger'); await pg.wait_for_timeout(1800)
        ltxt = await pg.inner_text('#page-pfledger')
        check('separate record from' in ltxt and 'never added together' in ltxt, 'portfolio: the ledger page labels its purpose apart from Your portfolio now and says the totals are never added together')
        check(not errs, f'no page errors recording entries and on the Portfolio page {errs}')
        await pg.close()

        # a correction voids an entry, keeps it visible, and cannot break the record
        pg, errs = await pf_page('&p=pfledger', specs=PF_SEED)
        await pg.evaluate("(() => { const P = window.__sc.portfolio; for (const f of [{ kind: 'deposit', date: '2026-10-01', amount: 1000 }, { kind: 'buy', t: 'KO', date: '2026-10-02', shares: 5, price: 90, fees: 0 }, { kind: 'fee', date: '2026-10-26', amount: 3 }]) { const r = P.PFL.add(f.kind === 'buy' ? { ...f, rules: [{ rule: 'cash', state: 'pass', text: 'ok' }] } : f); if (!r.ok) throw new Error(r.errors.join()); } })()")
        await pg.goto(base + '?selftest=1&p=pfledger'); await pg.wait_for_timeout(1500)
        async def void_entry(n, why):
            await pg.evaluate("(n) => { const li = [...document.querySelectorAll('#page-pfledger .pf-list > li')].find((x) => x.textContent.startsWith('#' + n + ' ')); li.querySelector('button').click(); }", n)
            await pg.evaluate("(why) => { const i = document.querySelector('#page-pfledger .pf-list input[type=text]'); i.value = why; }", why)
            await pg.evaluate("() => { [...document.querySelectorAll('#page-pfledger .pf-list button')].find((b) => b.textContent === 'Void this entry').click(); }")
            await pg.wait_for_timeout(900)
        await void_entry(0, 'wrong')
        err_ = await pg.inner_text('#page-pfledger .pf-list .callout')
        check('would make the record impossible' in err_ and len(await pg.evaluate(PF_STORE)) == 3, f'correction: voiding the deposit that paid for a buy is refused with the reason: {err_!r}')
        await pg.goto(base + '?selftest=1&p=pfledger'); await pg.wait_for_timeout(1500)
        await void_entry(2, 'typed twice')
        ent = await pg.evaluate(PF_STORE)
        check(len(ent) == 4 and ent[3]['kind'] == 'correction' and ent[3]['fixes'] == 2 and ent[2] == (await pg.evaluate(PF_STORE))[2], 'correction: a new entry voids the old one, which is still in the record')
        st_ = await pg.evaluate(PF_STATE)
        check(near(st_['otherFees'], 0) and near(st_['cash'], 550), f'correction: the voided fee no longer counts: {st_["otherFees"]} {st_["cash"]}')
        txt = await pg.inner_text('#page-pfledger section[aria-label="Ledger history"]')
        check('Voided' in txt and 'Voided entry 2: typed twice' in txt, 'correction: the history shows the voided entry and the correction')
        check(not errs, f'no page errors voiding entries {errs}')
        await pg.close()

        # tampering is shown, and nothing more can be added
        pg, errs = await pf_page('&p=pfledger', specs=PF_SEED)
        await pg.evaluate("(() => { const P = window.__sc.portfolio; P.PFL.add({ kind: 'deposit', date: '2026-10-01', amount: 1000 }); P.PFL.add({ kind: 'deposit', date: '2026-10-02', amount: 50 }); })()")
        await pg.evaluate("(() => { const d = JSON.parse(localStorage.getItem('portfolio')); d.entries[0].amount = 99999; localStorage.setItem('portfolio', JSON.stringify(d)); })()")
        await pg.goto(base + '?selftest=1&p=pfledger'); await pg.wait_for_timeout(1500)
        txt = await pg.inner_text('#page-pfledger')
        check('failed its integrity check' in txt and 'Recording is switched off' in txt, f'tamper: an edited entry is reported and recording is switched off: {txt[:400]!r}')
        check(await pg.locator('#page-pfledger form[aria-label="Record an entry"]').count() == 0, 'tamper: the form is not offered')
        check(await pg.evaluate("JSON.parse(localStorage.getItem('portfolio_hist') || '{\"lines\":[]}').lines.length") == 0, 'tamper: no value-history line is saved from a record that fails its check')
        # entries cut off the end show against the kept anchor
        await pg.evaluate("(() => { const P = window.__sc.portfolio; localStorage.clear(); P.PFL.add({ kind: 'deposit', date: '2026-10-01', amount: 1000 }); P.PFL.add({ kind: 'deposit', date: '2026-10-02', amount: 50 }); const d = JSON.parse(localStorage.getItem('portfolio')); d.entries = d.entries.slice(0, 1); localStorage.setItem('portfolio', JSON.stringify(d)); })()")
        await pg.goto(base + '?selftest=1&p=pfledger'); await pg.wait_for_timeout(1500)
        txt = await pg.inner_text('#page-pfledger')
        check('failed its integrity check' in txt and 'removed' in txt, f'tamper: an entry cut off the end shows against the anchor: {txt[:500]!r}')
        check(not errs, f'no page errors on a tampered record {errs}')
        await pg.close()

        # unreadable data in the ledger's storage can never stop the Portfolio page or the ledger page from drawing
        for bad_json in ({'entries': [None, 5, 'x']}, {'entries': 'nope'}, {'v': 1}):
            pg, errs = await pf_page('&p=advisor', specs=PF_SEED)
            await pg.evaluate("(b) => { localStorage.setItem('portfolio', JSON.stringify(b)); localStorage.setItem('portfolio_hist', JSON.stringify({ lines: 'x' })); }", bad_json)
            await pg.goto(base + '?selftest=1&p=advisor'); await pg.wait_for_timeout(1800)
            check(await th_rows(pg) == rows0, f'corrupt ledger storage {bad_json}: the advice on the Portfolio page is drawn exactly as before')
            await pg.goto(base + '?selftest=1&p=pfledger'); await pg.wait_for_timeout(1500)
            txt = await pg.inner_text('#page-pfledger')
            check(('failed its integrity check' in txt or 'No entries yet' in txt), f'corrupt ledger storage {bad_json}: the ledger page draws and says what is wrong: {txt[:200]!r}')
            check(not errs, f'no page errors with corrupt ledger storage {bad_json}: {errs}')
            await pg.close()

        # a missing price is never guessed: the position is valued at cost, marked, the gain is withheld and no history line is saved
        pg, errs = await pf_page('&p=pfledger', specs=PF_SEED)
        await pg.evaluate("(() => { const P = window.__sc.portfolio; for (const f of [{ kind: 'deposit', date: '2026-10-01', amount: 1000 }, { kind: 'buy', t: 'ZZZ', date: '2026-10-02', shares: 2, price: 100, fees: 0 }, { kind: 'open', t: 'AAPL', date: '2026-09-01', shares: 1, cost: 150 }]) { const r = P.PFL.add(f.kind === 'buy' ? { ...f, rules: [{ rule: 'cash', state: 'pass', text: 'ok' }] } : f); if (!r.ok) throw new Error(r.errors.join()); } })()")
        await pg.goto(base + '?selftest=1&p=pfledger'); await pg.wait_for_timeout(1500)
        txt = await pg.inner_text('#page-pfledger')
        tot = await pg.inner_text('#page-pfledger section[aria-label="Ledger totals"]')
        check('No price for ZZZ' in txt and 'no price' in txt and 'withheld until every position has a price' in tot and re.search(r'(?i)total gain\s+n/a', tot) is not None, f'missing price: marked, valued at cost, gain withheld: {tot!r}')
        check(await pg.evaluate("JSON.parse(localStorage.getItem('portfolio_hist') || '{\"lines\":[]}').lines.length") == 0, 'missing price: no value-history line is saved from a partial valuation')
        check(not errs, f'no page errors with a missing price {errs}')
        await pg.close()

        # your saved limits are the ones used; a fund is outside the one-stock limits
        lim_state = json.loads(json.dumps(gl_state)); lim_state['advisor']['limits'] = {'buyCap': 0.5, 'trimAt': 0.6, 'sectorMax': 1}
        pg, errs = await pf_page('&p=pfledger', st=lim_state, specs=PF_SEED)
        await pg.evaluate("(() => { const P = window.__sc.portfolio; for (const f of [{ kind: 'open', t: 'AAPL', date: '2026-09-01', shares: 2, cost: 150 }, { kind: 'open', t: 'MSFT', date: '2026-09-01', shares: 1, cost: 300 }, { kind: 'open', t: 'ISDW', date: '2026-09-01', shares: 10, cost: 20 }]) { const r = P.PFL.add(f); if (!r.ok) throw new Error(r.errors.join()); } })()")
        await pg.goto(base + '?selftest=1&p=pfledger'); await pg.wait_for_timeout(1500)
        positions = await pg.inner_text('#page-pfledger section[aria-label="Ledger positions"]')
        check('one stock up to 50%' in positions and 'Trim about' not in positions and 'Within limits' in positions, f'limits: the limits you saved are the ones applied: {positions[:500]!r}')
        check('not under the one-stock limits' in positions, 'limits: a fund is outside the one-stock limits')
        check(not errs, f'no page errors with saved limits {errs}')
        await pg.close()

        # the Shariah ledger answer is part of the buy check; without a current Zoya check it fails and says why
        pg, errs = await pf_page('&p=pfledger', specs=None)
        await pg.evaluate("(() => { window.__sc.portfolio.PFL.add({ kind: 'deposit', date: '2026-10-01', amount: 5000 }); })()")
        await pg.goto(base + '?selftest=1&p=pfledger'); await pg.wait_for_timeout(1500)
        await pg.evaluate(PF_FILL, {'kind': 'buy', 'f': {'Ticker': 'AAPL', 'Date': '2026-10-02', 'Shares': '1', 'Price per share': '342'}, 'nosubmit': True})
        pv = await pg.inner_text('#page-pfledger .pf-preview')
        check('Shariah ledger:' in pv, f'buy check: without a Zoya check in the ledger the Shariah rule fails and says why: {pv!r}')
        await pg.close()

        # backup: the ledger and its history travel with the file, are joined (never overwritten), and a second join adds nothing
        pg, errs = await pf_page('&p=pfledger', specs=PF_SEED)
        await pg.evaluate("(() => { const P = window.__sc.portfolio; for (const f of [{ kind: 'open', t: 'AAPL', date: '2026-09-01', shares: 2, cost: 150 }, { kind: 'deposit', date: '2026-10-01', amount: 100 }]) P.PFL.add(f); })()")
        await pg.goto(base + '?selftest=1&p=pfledger'); await pg.wait_for_timeout(1500)
        bk = await pg.evaluate("window.__sc.backupOf(window.__sc.holdingsFrom ? { v: 1, trades: [], backup: null } : null)")
        pf_b = bk['extra']['portfolio']
        check(len(pf_b['entries']) == 2 and pf_b['anchor'] and len(pf_b['hist']) == 1, f'backup: the file carries the ledger, its anchor and the value history: {list(pf_b)}')
        await pg.evaluate("localStorage.removeItem('portfolio'); localStorage.removeItem('portfolio_anchor'); localStorage.removeItem('portfolio_hist')")
        mj = await pg.evaluate("(inc) => { const P = window.__sc.portfolio; const m = window.__sc.mergeBackup({ journal: { v: 1, trades: [] }, watch: { v: 1, items: [] }, advisor: { v: 1, other: [], hp: {} }, portfolio: P.PFL.load(), pfHist: P.PFL.hist() }, inc); return { ok: m.portfolio.ok, added: m.portfolio.added, hist: m.pfHist.added, n: m.portfolio.entries.length }; }", bk)
        check(mj == {'ok': True, 'added': 2, 'hist': 1, 'n': 2}, f'backup: restoring into an empty device brings the ledger and its history back: {mj}')
        tam = json.loads(json.dumps(bk)); tam['extra']['portfolio']['entries'][1]['amount'] = 5
        mt = await pg.evaluate("(inc) => { const P = window.__sc.portfolio; const m = window.__sc.mergeBackup({ journal: { v: 1, trades: [] }, watch: { v: 1, items: [] }, advisor: { v: 1, other: [], hp: {} }, portfolio: P.PFL.load(), pfHist: [] }, inc); return { ok: m.portfolio.ok, added: m.portfolio.added }; }", tam)
        check(mt['ok'] is False and mt['added'] == 0, f'backup: a ledger in a file that fails its own check is not merged: {mt}')
        old_bk = json.loads(json.dumps(bk)); del old_bk['extra']['portfolio']
        mo = await pg.evaluate("(inc) => { const P = window.__sc.portfolio; const m = window.__sc.mergeBackup({ journal: { v: 1, trades: [] }, watch: { v: 1, items: [] }, advisor: { v: 1, other: [], hp: {} }, portfolio: P.PFL.load(), pfHist: [] }, inc); return { portfolio: m.portfolio, hist: m.pfHist }; }", old_bk)
        check(mo == {'portfolio': None, 'hist': None}, f'backup: a file from before the ledger existed still loads and changes nothing: {mo}')
        check(not errs, f'no page errors in the backup checks {errs}')
        await pg.close()

        # ---- stage 7: the investment report on the company page
        IVH = {'version': 1, 'builtAt': fresh + 'T02:00:00.000Z', 'priceDate': fresh, 'commit': None, 'worst': 'ok',
               'checks': [{'id': i, 'status': 'ok', 'label': l, 'text': 't'} for i, l in [('coverage', 'Companies analysed'), ('history', 'Price history'), ('record', 'Permanent record')]]}

        def iv_files(d_over=None, t_over=None, health=True, setup=None):
            d = json.load(open(os.path.join(FIX, 'stock-ok.json')))
            T = json.load(open(os.path.join(FIX, 'tech-ok.json')))
            d['freshness'].update({'priceDate': fresh, 'balanceSheetDate': weekday_back(25), 'daysSinceBalanceSheet': 36})
            d['priceTime'] = 'close on ' + fresh
            d['nextEarnings'] = {'date': (dt.date.today() + dt.timedelta(days=14)).isoformat()}
            d['filings'] = [{'form': '8-K', 'filed': weekday_back(8), 'items': ['2.02']}]
            T['asOf'] = fresh
            if setup:
                T['setup'].update(setup)
            if d_over:
                d_over(d)
            if t_over:
                t_over(T)
            ex = {'data/KO.json': d, 'data/tech/KO.json': T, 'data/lt-summary.json': LT}
            if health:
                ex['data/health.json'] = IVH
            return ex

        def iv_state(shares=0, cash=10000):
            # a second holding in another sector, so that the sector limit (40% of your stocks) does not stop a buy of KO
            items = [{'t': 'KO', 'added': '2026-01-01', 'shares': shares, 'cost': 40}, {'t': 'MSFT', 'added': '2026-01-01', 'shares': 10, 'cost': 300}] if shares else []
            return {'watch': {'v': 1, 'items': items, 'snap': None, 'prev': None},
                    'advisor': {'v': 1, 'profile': {'horizon': 'long', 'drop': 'hold', 'time': 'mid', 'focus': 'stocks', 'hold': 'auto', 'swing': 'no', 'broker': 'fixed', 'monthlyAed': 0}, 'hp': {}, 'other': [{'id': 'o1', 'sym': 'CASH', 'kind': 'cash', 'market': '', 'shares': None, 'value': cash}]}}

        def ko_row(**kw):
            def f(scr):
                F = scr['fields']
                for r in scr['rows']:
                    if r[0] == 'KO':
                        for k, v in kw.items():
                            r[F.index(k)] = v
            return f
        KO_OK = dict(price=50.0, verdict='BUY_STRONG', buyBelow=67.87, trimAbove=110.21, trend='up', shariah='pass', fair=79.84)
        IVC = 'section[aria-label="Investment report"]'

        async def iv_open(label, shares=0, files=None, row=None, wait=900):
            pg, errs = await page_with(ctx, base, fresh, iv_state(shares), '&t=KO', 'stock-ok', files or iv_files(), ko_row(**(row or KO_OK)), zoya=['KO'])
            await pg.wait_for_timeout(1500)
            if label:
                await pg.click(f'{IVC} button:has-text("{label}")')
                await pg.wait_for_timeout(wait)
            return pg, errs

        # the card is there but empty until a strategy is picked; opening a report changes nothing
        pg, errs = await iv_open(None)
        card0 = await pg.inner_text(IVC)
        check('Investment report' in card0 and 'Not financial advice' in card0 and 'Long-term investing (1 to 5 years or more)' in card0 and 'Position investing (weeks to months)' in card0 and 'Swing trading (days to weeks)' in card0, f'report: the card offers the three strategies: {card0[:300]!r}')
        check('Evidence' not in card0 and 'Sourced' not in card0, 'report: nothing is built until a strategy is picked')
        rows_before = await pg.evaluate("[...document.querySelectorAll('.act-row')].map((e) => e.innerText)")
        thesis_before = await pg.inner_text('section[aria-label="Your thesis"]')
        store_before = await pg.evaluate("JSON.stringify(Object.entries(localStorage).sort())")
        await pg.click(f'{IVC} button:has-text("Long-term investing")')
        await pg.wait_for_timeout(900)
        rep = await pg.inner_text(IVC)
        check('Long-term investing (1 to 5 years or more)' in rep and 'Buy' in rep and 'The rule behind the call' in rep, f'report: a long-term report is built: {rep[:500]!r}')
        for want in ['Sourced', 'Calculated', 'Not available', 'SEC filing 10-K', 'Nasdaq earnings calendar', 'Only the dated items above are known', 'no news, product, guidance or analyst feed', 'Recent company filings (already happened)', '8-K filed',
                     'Which portfolio record this uses', 'Portfolio and Watchlist pages', 'do not use the Portfolio ledger', 'not a complete portfolio-risk picture', 'Data freshness', 'Zoya has the final word', 'allows up to $1,000.00 more']:
            check(want in rep, f'report: shows "{want}"')
        check('Treated as a stock you do not hold' in rep, 'report: says whether it treats the stock as held, and why')
        rows_after = await pg.evaluate("[...document.querySelectorAll('.act-row')].map((e) => e.innerText)")
        check(rows_after == rows_before, f'report: What to do now is word for word the same after a report is built: {rows_after!r}')
        check(await pg.inner_text('section[aria-label="Your thesis"]') == thesis_before, 'report: the Your thesis card is unchanged')
        check(await pg.evaluate("JSON.stringify(Object.entries(localStorage).sort())") == store_before, 'report: building a report writes nothing to this device')
        check(not errs, f'no page errors building a long-term report {errs}')
        await pg.close()

        # a report is withheld, with every reason, when critical data is missing, old or unreliable
        old = weekday_back(6)
        pg, errs = await iv_open('Long-term investing', files=iv_files(lambda d: d['freshness'].update({'priceDate': old})))
        rep = await pg.inner_text(IVC)
        check('No call is given.' in rep and 'trading days ago: the nightly update is late' in rep and 'Save this call as a decision' not in rep, f'report: old price withholds the call: {rep[:400]!r}')
        check('Buy' not in rep.split('No call is given.')[0].split('Long-term investing (1 to 5 years or more)')[-1], 'report: a withheld report shows no call word')
        check(await pg.locator(f'{IVC} button:has-text("Draft a thesis from this report")').count() == 1, 'report: a withheld report can still start a draft, which says the reason must be written by the owner')
        await pg.close()
        pg, errs = await iv_open('Long-term investing', files=iv_files(health=False))
        rep = await pg.inner_text(IVC)
        check('No call is given.' in rep and 'nightly health report could not be read' in rep, f'report: a missing health report withholds the call: {rep[:300]!r}')
        await pg.close()
        def bad_dq(d):
            d['dataQuality'] = {'level': 'insufficient', 'label': 'x', 'reasons': ['capital spending looks incomplete'], 'limits': []}
        pg, errs = await iv_open('Long-term investing', files=iv_files(bad_dq))
        rep = await pg.inner_text(IVC)
        check('No call is given.' in rep and 'capital spending looks incomplete' in rep, 'report: insufficient data quality withholds the call and says why')
        await pg.close()
        def bad_health(d):
            pass
        hf = iv_files()
        hf['data/health.json'] = json.loads(json.dumps(IVH)); hf['data/health.json']['checks'][2]['status'] = 'bad'
        pg, errs = await iv_open('Long-term investing', files=hf)
        rep = await pg.inner_text(IVC)
        check('No call is given.' in rep and 'A nightly health check failed: Permanent record' in rep, 'report: a failed record check withholds the call')
        await pg.close()
        pg, errs = await iv_open('Position investing', files=iv_files(t_over=lambda T: T.update({'ok': False, 'reason': 'missing', 'error': 'x'})))
        rep = await pg.inner_text(IVC)
        check('No call is given.' in rep and 'no chart analysis' in rep.lower(), 'report: a position report without a chart is withheld')
        await pg.close()

        # position investing needs the uptrend; swing is paper only
        pg, errs = await iv_open('Position investing')
        rep = await pg.inner_text(IVC)
        check('Position investing (weeks to months)' in rep and 'new in stage 7 and has no rules of its own' in rep and 'Unvalidated' in rep and 'the chart trend is up' in rep, f'report: position investing says it is unvalidated and buys only with an uptrend: {rep[:600]!r}')
        await pg.close()
        pg, errs = await iv_open('Position investing', files=iv_files(t_over=lambda T: T.update({'trend': 'down'})))
        rep = await pg.inner_text(IVC)
        check('Wait' in rep and 'not up' in rep, f'report: a broken trend gives wait for position investing: {rep[:300]!r}')
        await pg.close()
        sw = dict(setup='pullback', status='active', entry=47.4, stop=45.94, maxEntry=48.13, target1=50.13, target2=51.79, riskPct=0.0309, fill='stop', trigger='Buy above the prior high.')
        pg, errs = await iv_open('Swing trading', files=iv_files(setup=sw))
        rep = await pg.inner_text(IVC)
        check('Paper buy' in rep and 'Paper trade only' in rep and 'Entry $47.40, limit $48.13, stop $45.94, target 1 $50.13' in rep, f'report: a swing signal is a paper buy until the record passes: {rep[:500]!r}')
        check('Real money only after' in rep, 'report: the paper-trade gate is explained')
        await pg.close()

        # saving a call goes through the stage 5 record, only on a button, and keeps the report's reasons
        pg, errs = await iv_open('Long-term investing')
        check(await pg.evaluate("localStorage.getItem('thesis')") is None, 'report: nothing is saved before a button is pressed')
        await pg.click(f'{IVC} button:has-text("Save this call as a decision")')
        await pg.wait_for_timeout(500)
        panel = await pg.inner_text(f'{IVC} .editbox')
        check(panel.startswith('Buy KO') and 'Save this decision' in panel and 'Investment report, long-term investing' in panel, f'report: the decision is previewed before it is saved: {panel[:300]!r}')
        check(await pg.evaluate("localStorage.getItem('thesis')") is None, 'report: previewing a decision saves nothing')
        await pg.click(f'{IVC} button:has-text("Save this decision")')
        await pg.wait_for_timeout(400)
        ent = await pg.evaluate("JSON.parse(localStorage.getItem('thesis')).entries")
        check(len(ent) == 1 and ent[0]['kind'] == 'decision' and ent[0]['action'] == 'buy' and ent[0]['call'] == 'Buy (long-term)' and ent[0]['source'] == 'stock', f'report: the saved decision: {ent[0] if ent else None}')
        check(any('Portfolio record used:' in r for r in ent[0]['reasons']) and any(r.startswith('Data dates: Price ' + fresh) for r in ent[0]['reasons']), 'report: the saved decision keeps the portfolio record used and the data dates')
        check(await pg.evaluate("window.__sc.thesis.verifyThesisLog(JSON.parse(localStorage.getItem('thesis')).entries).ok"), 'report: the stage 5 integrity check accepts the saved decision')
        check(not errs, f'no page errors saving a report decision {errs}')
        await pg.close()

        # the draft: labelled, editable, never saved by itself, and an existing thesis is never replaced
        pg, errs = await iv_open('Long-term investing')
        await pg.click(f'{IVC} button:has-text("Draft a thesis from this report")')
        await pg.wait_for_timeout(500)
        dtxt = await pg.inner_text(f'{IVC} .editbox')
        check('Tool draft: not your thesis until you edit it and confirm' in dtxt and 'has not looked at the business' in dtxt and 'None identified from reliable data' not in dtxt, f'report: the draft is labelled as a tool draft: {dtxt[:400]!r}')
        check(await pg.locator(f'{IVC} form button:has-text("Save as my thesis")').is_disabled(), 'report: the draft cannot be saved until the box is ticked')
        check(await pg.evaluate("localStorage.getItem('thesis')") is None, 'report: showing a draft saves nothing')
        await pg.fill(f'{IVC} form textarea >> nth=0', 'I want a steady, cash-generating business at a price below its estimated value.')
        await pg.check(f'{IVC} form input[type=checkbox]')
        check(not await pg.locator(f'{IVC} form button:has-text("Save as my thesis")').is_disabled(), 'report: ticking the box enables saving')
        await pg.click(f'{IVC} form button:has-text("Save as my thesis")')
        await pg.wait_for_timeout(400)
        ent = await pg.evaluate("JSON.parse(localStorage.getItem('thesis')).entries")
        check(len(ent) == 1 and ent[0]['kind'] == 'thesis' and ent[0]['reason'].startswith('Started from a tool draft of ') and 'steady, cash-generating' in ent[0]['reason'] and ent[0]['stance'] == 'considering' and ent[0]['horizon'] == 'long', f'report: the confirmed draft is saved as the owner’s thesis with its origin: {ent[0] if ent else None}')
        check(any(c['text'].startswith('Results due') for c in ent[0]['catalysts']) and ent[0]['catalysts'][0].get('by'), 'report: the draft’s only catalyst is the sourced results date')
        check(await pg.evaluate("window.__sc.thesis.verifyThesisLog(JSON.parse(localStorage.getItem('thesis')).entries).ok"), 'report: the stage 5 integrity check accepts the draft thesis')
        first = json.dumps(ent[0], sort_keys=True)
        await pg.click(f'{IVC} button:has-text("Draft a thesis from this report")')
        await pg.wait_for_timeout(400)
        dtxt = await pg.inner_text(f'{IVC} .editbox')
        check('You already have an open thesis' in dtxt and 'is not saved' in dtxt and await pg.locator(f'{IVC} form button:has-text("Save as my thesis")').count() == 0, 'report: with an open thesis a draft cannot be saved')
        ent2 = await pg.evaluate("JSON.parse(localStorage.getItem('thesis')).entries")
        check(len(ent2) == 1 and json.dumps(ent2[0], sort_keys=True) == first, 'report: the original thesis is untouched')
        check(not errs, f'no page errors with a draft thesis {errs}')
        await pg.close()

        # the report's call agrees with the Portfolio page's advice for the same holding, and the advice itself does not change
        async def advice_of(shares, row, files):
            pg, errs = await page_with(ctx, base, fresh, iv_state(shares), '&p=advisor', None, files, ko_row(**row), zoya=['KO'])
            await pg.wait_for_timeout(1800)
            rows = await pg.evaluate("[...document.querySelectorAll('section[aria-label=\"Advice on what you hold\"] .srow')].map((e) => e.innerText)")
            await pg.close()
            line = next((r for r in rows if r.startswith('KO')), '')
            return next((l for l in line.split('\n') if l in ('Add', 'Hold', 'Trim', 'Sell', 'Take profit', 'Check halal', 'Review', 'Paused')), None)
        cases = [
            ('an owner below the buy price', 10, KO_OK, None, 'Add'),
            ('an owner over the trim price', 10, dict(KO_OK, price=120.0), lambda d: d.update({'price': 120.0}), 'Trim'),
            ('an owner whose Shariah screen fails (a tag, not a sale)', 10, dict(KO_OK, shariah='fail'), lambda d: d['labels']['shariah'].update({'status': 'fail'}), 'Add'),
            ('an owner of a weak business', 10, dict(KO_OK, verdict='AVOID_WEAK'), lambda d: d['verdict'].update({'code': 'AVOID_WEAK'}), 'Sell'),
            ('an owner who should wait', 10, dict(KO_OK, price=80.0), lambda d: d.update({'price': 80.0}), 'Hold'),
        ]
        for name, shares, row, dmod, want in cases:
            files = iv_files(dmod)
            got = await advice_of(shares, row, files)
            pg, errs = await iv_open('Long-term investing', shares=shares, files=iv_files(dmod), row=row)
            rep = await pg.inner_text(IVC)
            calls = [l for l in rep.split('\n') if l in ('Add', 'Hold', 'Trim', 'Sell')]
            check(got == want and bool(calls) and calls[0] == want, f'report: {name}: the Portfolio advice says {got!r}, the report says {calls[:1]!r}, both should say {want!r}')
            check('Treated as a holding of yours' in rep, f'report: {name} is treated as held')
            check(not errs, f'no page errors for {name} {errs}')
            await pg.close()

        # ---- stale data warning on the home page
        pg, errs = await page_with(ctx, base, weekday_back(6))
        check(await pg.locator('.hint.stale').count() == 1, 'old data shows a warning')
        await pg.close()
        pg, errs = await page_with(ctx, base, fresh)
        check(await pg.locator('.hint.stale').count() == 0, 'fresh data shows no warning')
        await pg.close()
        await b.close()
    httpd.shutdown()
    shutil.rmtree(tmp, ignore_errors=True)
    print(f'\n{len(failures)} failed' if failures else '\nall page tests passed')
    sys.exit(1 if failures else 0)

asyncio.run(main())
