# Page tests for stage 9 (professional redesign): navigation, sub-navigation and layout at phone, tablet and desktop widths in
# the light and dark themes. Reuses the fixture-serving helpers of test/scanner-page.test.py (everything before its main()).
# Run: python3 test/layout-page.test.py   (needs Python Playwright with Chromium; serves the page locally, no network)
import asyncio, os, re, shutil, sys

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


ALL = ['dashboard', 'alerts', 'ask', 'stock', 'terminal', 'shortlist', 'scanner', 'watchlist', 'record', 'strategies', 'journal', 'advisor', 'shariah', 'thesis', 'pfledger', 'builder']
TABS = [('dashboard', 'Home'), ('watchlist', 'Watchlist'), ('stock', 'Discover'), ('markets', 'Markets'), ('advisor', 'Portfolio'), ('journal', 'Journal')]
PARENT = {'alerts': 'dashboard', 'ask': 'dashboard', 'terminal': 'stock', 'shortlist': 'stock', 'scanner': 'stock', 'record': 'journal', 'strategies': 'journal', 'shariah': 'advisor', 'thesis': 'advisor', 'pfledger': 'advisor', 'builder': 'advisor'}
GROUPS = {
    'dashboard': ['dashboard', 'ask', 'alerts'],
    'stock': ['stock', 'terminal', 'shortlist', 'scanner'],
    # Paper bot added to the Journal sub-navigation on purpose (approved new page, display only); the other tabs keep their order.
    'journal': ['journal', 'tradecheck', 'paperbot', 'record', 'strategies'],
    'advisor': ['advisor', 'builder', 'pfledger', 'thesis', 'shariah'],
}
HELD = {'watch': {'v': 1, 'items': [{'t': 'AAPL', 'added': '2026-01-01', 'shares': 10, 'cost': 200}, {'t': 'KO', 'added': '2026-01-01', 'shares': 3, 'cost': 50}, {'t': 'MSFT', 'added': '2026-01-01'}], 'snap': None, 'prev': None}}
HELD_AL = {**HELD, 'alerts': {'v': 1, 'rules': [{'id': 'r1', 't': 'AAPL', 'dir': 'above', 'level': 100, 'on': True, 'created': '2026-11-01'}, {'id': 'r2', 't': 'KO', 'dir': 'below', 'level': 20, 'on': True, 'created': '2026-11-01'}], 'hist': [], 'set': {'types': {}, 'notify': False}}}
CLIPPED = r"""() => {
  const W = document.documentElement.clientWidth; const out = [];
  const scrolls = (el) => { for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) { const o = getComputedStyle(n).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return true; } return false; };
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('.aurora, svg, [aria-hidden="true"], .tip')) continue;
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    if (!r.width || !r.height || cs.visibility === 'hidden' || (el.offsetParent === null && cs.position !== 'fixed')) continue;
    if ((r.right > W + 1 || r.left < -1) && !scrolls(el)) out.push(el.tagName.toLowerCase() + '.' + (typeof el.className === 'string' ? el.className : '') + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
  }
  return out.slice(0, 5);
}"""
SIZES = [(360, 780), (390, 844), (820, 1100), (1280, 900)]


async def main():
    httpd, tmp = serve()
    base = f'http://127.0.0.1:{httpd.server_address[1]}/'
    fresh = weekday_back(1)
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width': 1280, 'height': 900})

        # ---- the top-level tabs and every address
        pg, errs = await page_with(ctx, base, fresh)
        tabs = await pg.evaluate("[...document.querySelectorAll('#nav button')].map((x) => [x.dataset.page, x.innerText.trim()])")
        check(tabs == [list(t) for t in TABS], f'the tabs are Home, Watchlist, Discover, Markets (added, approved by the user), Portfolio, Journal with their data-page ids unchanged: {tabs}')
        await pg.close()
        for name in ALL:
            pg, errs = await page_with(ctx, base, fresh, path='&p=' + name)
            vis = await pg.evaluate("(ids) => ids.filter((k) => { const e = document.getElementById('page-' + k); return e && !e.hidden; })", ALL)
            check(vis == [name], f'?p={name} shows only page-{name}: {vis}')
            cur = await pg.evaluate("[...document.querySelectorAll('#nav button[aria-current=\"page\"]')].map((x) => x.dataset.page)")
            check(cur == [PARENT.get(name, name)], f'?p={name} highlights the {PARENT.get(name, name)} tab: {cur}')
            check(not errs, f'no page errors on ?p={name} {errs[:2]}')
            await pg.close()

        # ---- sub-navigation: shown for the three groups, hidden elsewhere, links every page of the group
        for name in ALL:
            pg, errs = await page_with(ctx, base, fresh, path='&p=' + name)
            group = PARENT.get(name, name)
            items = await pg.evaluate("[...document.querySelectorAll('#subnav button')].map((x) => [x.dataset.page, x.getAttribute('aria-current')])")
            hidden = await pg.evaluate("document.getElementById('subnav').hidden")
            if group in GROUPS:
                check(not hidden and [i[0] for i in items] == GROUPS[group], f'?p={name}: the sub-navigation lists {GROUPS[group]}: {items}')
                check([i[0] for i in items if i[1] == 'page'] == [name], f'?p={name}: the current page is marked in the sub-navigation')
            else:
                check(hidden and not items, f'?p={name}: no sub-navigation on a page with no group')
            await pg.close()
        for group, members in GROUPS.items():
            pg, errs = await page_with(ctx, base, fresh, path='&p=' + group)
            for m in members[1:]:
                await pg.click(f'#subnav button[data-page="{m}"]')
                check(await pg.evaluate('location.search') == '?selftest=1&p=' + m or (await pg.evaluate('location.search')).endswith('p=' + m), f'sub-navigation to {m} updates the address')
                check(await pg.evaluate(f"!document.getElementById('page-{m}').hidden"), f'sub-navigation opens page-{m}')
                check(await pg.evaluate(f"document.querySelector('#nav button[aria-current=page]').dataset.page") == group, f'{m} keeps the {group} tab highlighted')
            await pg.go_back()
            check(not errs, f'no page errors using the {group} sub-navigation {errs[:2]}')
            await pg.close()

        # ---- tab bar: docked at the bottom on phones and tablets, in the header on desktop, never covering the content
        await ctx.close()
        for theme in ['light', 'dark']:
            for (w, h) in SIZES:
                ctx = await b.new_context(viewport={'width': w, 'height': h}, color_scheme=theme)
                pg, errs = await page_with(ctx, base, fresh, path='&p=shortlist')
                box = await pg.evaluate("(() => { const n = document.getElementById('nav'); const r = n.getBoundingClientRect(); const cs = getComputedStyle(n); return { pos: cs.position, top: r.top, bottom: r.bottom, left: r.left, right: r.right, vh: innerHeight, vw: innerWidth }; })()")
                if w < 1024:
                    check(box['pos'] == 'fixed' and abs(box['bottom'] - box['vh']) < 1 and box['left'] == 0 and abs(box['right'] - box['vw']) < 1, f'{w}px {theme}: the tab bar is docked to the bottom edge, full width: {box}')
                    await pg.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)')
                    foot = await pg.evaluate("(() => { const f = document.querySelector('footer'); return f.getBoundingClientRect().bottom - parseFloat(getComputedStyle(f).paddingBottom); })()")
                    nav_top = await pg.evaluate("document.getElementById('nav').getBoundingClientRect().top")
                    check(foot <= nav_top + 1, f'{w}px {theme}: the end of the page sits above the tab bar (end of footer text {foot:.0f}, bar top {nav_top:.0f})')
                    small = await pg.evaluate("[...document.querySelectorAll('#nav button')].filter((x) => { const r = x.getBoundingClientRect(); return r.height < 44 || r.width < 44; }).length")
                    check(small == 0, f'{w}px {theme}: every tab is at least 44px each way')
                    cut = await pg.evaluate("[...document.querySelectorAll('#nav button span')].filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.innerText)")
                    check(not cut, f'{w}px {theme}: no tab label is cut off: {cut}')
                    # the labels are at least 12px, each one sits fully inside its own tab, the tabs do not overlap and none passes the screen edge
                    lab = await pg.evaluate("(() => { const bs = [...document.querySelectorAll('#nav button')]; const vw = document.documentElement.clientWidth; let prev = -1; const out = { small: [], outside: [], overlap: [], edge: [], tight: 99 }; for (const b of bs) { const s = b.querySelector('span'); const rb = b.getBoundingClientRect(); const rs = s.getBoundingClientRect(); const fs = parseFloat(getComputedStyle(s).fontSize); if (fs < 12) out.small.push(s.innerText + ' ' + fs); if (rs.left < rb.left - 0.5 || rs.right > rb.right + 0.5) out.outside.push(s.innerText); if (rb.left < prev - 0.5) out.overlap.push(s.innerText); prev = rb.right; if (rb.left < 0 || rb.right > vw + 0.5) out.edge.push(s.innerText); out.tight = Math.min(out.tight, Math.min(rs.left - rb.left, rb.right - rs.right)); } out.n = bs.length; return out; })()")
                    check(lab['n'] == 6 and not lab['small'] and not lab['outside'] and not lab['overlap'] and not lab['edge'], f'{w}px {theme}: all 6 tab labels are 12px or larger and inside their own tab, with no overlap or edge overflow: {lab}')
                else:
                    check(box['pos'] != 'fixed' and box['top'] < 100, f'{w}px {theme}: the tabs sit in the header: {box}')
                # ---- no sideways scroll and nothing wider than the screen, on every page
                for name in ALL:
                    await pg.goto(base + '?selftest=1' + ('&p=' + name))
                    await pg.wait_for_timeout(250)
                    ov = await pg.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
                    check(ov <= 0, f'{w}px {theme} ?p={name}: no horizontal scroll (overflow {ov})')
                check(not errs, f'{w}px {theme}: no page errors {errs[:2]}')
                await pg.close()
                # nothing sticks out past the screen edge (the page hides sideways overflow, so the scroll width alone cannot show it)
                pg, errs = await page_with(ctx, base, fresh, storage=HELD_AL, zoya=['AAPL', 'KO'], path='&p=dashboard')
                for name in ALL + ['kostock']:
                    await pg.goto(base + '?selftest=1' + ('&t=KO' if name == 'kostock' else '&p=' + name))
                    await pg.wait_for_timeout(500)
                    off = await pg.evaluate(CLIPPED)
                    check(not off, f'{w}px {theme} {name} with holdings: nothing is clipped at the screen edge {off}')
                await pg.close()
                await ctx.close()
        await b.close()
    httpd.shutdown()
    shutil.rmtree(tmp, ignore_errors=True)
    print(f'\n{len(failures)} failed' if failures else '\nall layout page tests passed')
    sys.exit(1 if failures else 0)

asyncio.run(main())
