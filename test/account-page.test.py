# Page test: account sign-in (Supabase). Ships dark; with a project configured, email-code sign-in, joining without deleting anything,
# download, sign out and delete. A stand-in service keeps rows in memory (no network).
# Run: python3 test/account-page.test.py
import asyncio, json, os, re, sys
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


URL = 'https://abcdefgh.supabase.co'
KEY = 'k' * 40
HDR = {'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}


async def mock(ctx, st):
    async def route(r):
        q = r.request
        path = q.url.replace(URL, '')
        st['log'].append((q.method, path, q.post_data or ''))
        if q.method == 'OPTIONS':
            await r.fulfill(status=204, headers=HDR); return
        body = json.loads(q.post_data) if q.post_data else {}
        if path.startswith('/auth/v1/signup'):
            if st.get('confirm'):
                await r.fulfill(status=200, headers=HDR, body=json.dumps({'id': 'u-1', 'email': body['email'], 'confirmation_sent_at': 'x'}))
            else:
                await r.fulfill(status=200, headers=HDR, body=json.dumps({'access_token': 'at', 'refresh_token': 'rt', 'expires_in': 3600, 'user': {'id': 'u-1', 'email': body['email']}}))
        elif path.startswith('/auth/v1/token?grant_type=password'):
            if body.get('password') == 'goodpass123':
                await r.fulfill(status=200, headers=HDR, body=json.dumps({'access_token': 'at', 'refresh_token': 'rt', 'expires_in': 3600, 'user': {'id': 'u-1', 'email': body['email']}}))
            else:
                await r.fulfill(status=400, headers=HDR, body=json.dumps({'msg': 'Invalid login credentials'}))
        elif path.startswith('/auth/v1/recover'):
            await r.fulfill(status=200, body='{}', headers=HDR)
        elif path == '/auth/v1/otp':
            await r.fulfill(status=200, body='{}', headers=HDR)
        elif path == '/auth/v1/verify':
            if body.get('token') == '123456':
                await r.fulfill(status=200, headers=HDR, body=json.dumps({'access_token': 'at', 'refresh_token': 'rt', 'expires_in': 3600, 'user': {'id': 'u-1', 'email': body['email']}}))
            else:
                await r.fulfill(status=403, headers=HDR, body=json.dumps({'msg': 'Token has expired or is invalid'}))
        elif path.startswith('/rest/v1/backups') and q.method == 'GET':
            await r.fulfill(status=200, headers=HDR, body=json.dumps([st['row']] if st['row'] else []))
        elif path.startswith('/rest/v1/backups') and q.method == 'POST':
            st['row'] = {'data': body['data'], 'updated_at': body['updated_at']}; await r.fulfill(status=201, body='', headers=HDR)
        elif path == '/rest/v1/rpc/delete_my_account':
            st['row'] = None; st['deleted'] = True; await r.fulfill(status=200, body='null', headers=HDR)
        elif path == '/auth/v1/logout':
            await r.fulfill(status=204, headers=HDR)
        else:
            await r.fulfill(status=404, body='{}', headers=HDR)
    await ctx.route(URL + '/**', route)


def lists(items):
    return {'v': 1, 'items': [{'t': t, 'added': '2026-11-01', 'addPx': None} for t in items], 'snap': None, 'prev': None}


async def main():
    httpd, tmp = serve()
    base = f'http://127.0.0.1:{httpd.server_address[1]}/'
    fresh = weekday_back(1)
    html_path = os.path.join(tmp, 'index.html')
    dark = re.sub(r"const SUPABASE = \{[^}]*\};", "const SUPABASE = { url: '', anonKey: '', show: true };", open(html_path, encoding='utf-8').read(), count=1)
    open(html_path, 'w', encoding='utf-8').write(dark)
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width': 1000, 'height': 1200})
        st = {'log': [], 'row': None}
        await mock(ctx, st)
        # 1. dark by default
        pg, errs = await page_with(ctx, base, fresh, storage={'watch': lists(['AAPL'])}, path='&p=dashboard')
        await pg.wait_for_timeout(1500)
        check('Your account' not in await pg.inner_text('.rec-box'), 'with no project configured nothing about accounts shows')
        await pg.close()
        # 2. configured
        live = dark.replace("const SUPABASE = { url: '', anonKey: '', show: true };", f"const SUPABASE = {{ url: '{URL}', anonKey: '{KEY}', show: true }};")
        check(live != dark, 'config line found')
        open(html_path, 'w', encoding='utf-8').write(live)
        st['row'] = {'data': {'trades': [], 'extra': {'watch': lists(['KO', 'PEP'])}}, 'updated_at': '2026-11-01T00:00:00Z'}
        pg, errs = await page_with(ctx, base, fresh, storage={'watch': lists(['AAPL', 'MSFT'])}, path='&p=dashboard')
        await pg.wait_for_timeout(1500)
        check('Your account' in await pg.inner_text('.rec-box'), 'with a project configured the account box shows')
        EM = '.acct-box input[aria-label="Email address"]'; PW = '.acct-box input[aria-label="Password"]'
        check(await pg.get_attribute(PW, 'type') == 'password', 'the password is hidden by default')
        await pg.click('.acct-box button[aria-label="Show password"]')
        check(await pg.get_attribute(PW, 'type') == 'text', 'Show reveals the password')
        await pg.click('.acct-box button[aria-label="Hide password"]')
        await pg.fill(EM, 'a@b.co'); await pg.fill(PW, 'short'); await pg.click('.acct-box .ai button:text-is("Create account")'); await pg.wait_for_timeout(300)
        check('at least 8 characters.' in (await pg.inner_text('.acct-box')).lower().replace('at least 8 characters, with', '') and not any(x[1].startswith('/auth/v1/signup') for x in st['log']), 'a weak password is refused before anything is sent')
        await pg.fill(PW, 'abcdefgh'); await pg.click('.acct-box .ai button:text-is("Create account")'); await pg.wait_for_timeout(300)
        check('number' in await pg.inner_text('.acct-box'), 'a password with no number is refused')
        # confirm-email project: signup returns no session
        st['confirm'] = True
        await pg.fill(PW, 'goodpass123'); await pg.click('.acct-box .ai button:text-is("Create account")'); await pg.wait_for_timeout(600)
        check('confirmation link' in await pg.inner_text('.acct-box') and await pg.evaluate("!localStorage.getItem('acct')"), 'with email confirmation on, it says to confirm first and does not sign in')
        st['confirm'] = False
        # sign in: wrong password, then right
        await pg.click('.acct-box button:text-is("Sign in")'); await pg.wait_for_timeout(200)
        await pg.fill(EM, 'a@b.co'); await pg.fill(PW, 'wrongpass1'); await pg.click('.acct-box .ai button:text-is("Sign in")'); await pg.wait_for_timeout(500)
        check('Wrong email or password' in await pg.inner_text('.acct-box'), 'a wrong password is refused in plain words')
        # forgot password
        await pg.click('text=Forgot password?'); await pg.fill(EM, 'a@b.co'); await pg.click('text=Email me a reset link'); await pg.wait_for_timeout(500)
        check(any(x[1].startswith('/auth/v1/recover') for x in st['log']) and 'reset link is on its way' in await pg.inner_text('.acct-box'), 'forgot password asks for a reset link without saying whether the email has an account')
        await pg.click('.acct-box button:text-is("Back")'); await pg.fill(EM, 'a@b.co'); await pg.fill(PW, 'goodpass123'); await pg.click('.acct-box .ai button:text-is("Sign in")'); await pg.wait_for_timeout(1200)
        txt = await pg.inner_text('.acct-box')
        check('Signed in as a@b.co' in txt and 'Copy to my account' in txt, f'signed in, asks before copying: {txt[:200]}')
        check(st['row']['data']['extra']['watch']['items'][0]['t'] == 'KO', 'nothing was written before the user confirmed')
        check('Watchlist in your account' in txt or 'Positions already in your account' in txt, 'shows the account counts before confirming')
        await pg.click('text=Copy to my account'); await pg.wait_for_timeout(2500)
        local = await pg.evaluate("JSON.parse(localStorage.getItem('watch')).items.map((i) => i.t).sort()")
        check(local == ['AAPL', 'KO', 'MSFT', 'PEP'], f'device keeps its stocks and gains the account ones: {local}')
        acc = sorted(i['t'] for i in st['row']['data']['extra']['watch']['items'])
        check(acc == ['AAPL', 'KO', 'MSFT', 'PEP'], f'account holds the joined result: {acc}')
        check('Cloud backup' not in await pg.inner_text('.rec-box'), 'with accounts on, the old Cloud backup card is gone while it is off on this device')
        # download
        await pg.reload(); await pg.wait_for_timeout(1500)
        async with pg.expect_download() as dl:
            await pg.click('text=Download my data')
        d = await dl.value
        data = json.load(open(await d.path()))
        check(len(data['extra']['watch']['items']) == 4, 'Download my data gives the account copy')
        # sign out keeps local data
        await pg.click('text=Sign out of this device'); await pg.wait_for_timeout(800)
        check(await pg.evaluate("!localStorage.getItem('acct')") and len(json.loads(await pg.evaluate("localStorage.getItem('watch')"))['items']) == 4, 'sign out forgets the session but keeps the records')
        # empty device never wipes the account
        await pg.close()
        pg, errs2 = await page_with(ctx, base, fresh, storage={'acct': {'uid': 'u-1', 'email': 'a@b.co', 'access': 'at', 'refresh': 'rt', 'exp': 9999999999999, 'sync': True, 'last': '', 'rh': '', 'hash': ''}}, path='&p=dashboard')
        await pg.wait_for_timeout(9500)
        check(len(st['row']['data']['extra']['watch']['items']) == 4, 'an empty device joined the account copy and did not wipe it')
        # delete
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await pg.click('text=Delete my account and data'); await pg.wait_for_timeout(1200)
        check(st.get('deleted') and await pg.evaluate("!localStorage.getItem('acct')"), 'delete account removes it and forgets the session')
        check(len(json.loads(await pg.evaluate("localStorage.getItem('watch')"))['items']) == 4, 'records on this device stay after deleting the account')
        check(not errs and not errs2, f'no page errors {errs[:2]} {errs2[:2]}')
        # the confirm-email link brings the session back in the address
        st['row'] = None
        async def user(r):
            await r.fulfill(status=200, headers=HDR, body=json.dumps({'id': 'u-2', 'email': 'c@d.co'}))
        await ctx.route(URL + '/auth/v1/user', user)
        pg3, errs3 = await page_with(ctx, base, fresh, storage={'watch': lists(['AAPL'])}, path='&p=dashboard#access_token=at2&refresh_token=rt2&expires_in=3600&token_type=bearer')
        await pg3.wait_for_timeout(2500)
        check('Signed in as c@d.co' in await pg3.inner_text('.acct-box'), 'opening the confirmation link signs in')
        check('access_token' not in pg3.url, 'the session is removed from the address bar')
        # the reset link: asks for a new password, saves it, then signs in
        pg6, errs6 = await page_with(ctx, base, fresh, storage={'watch': lists(['AAPL'])}, path='&p=dashboard#access_token=at3&refresh_token=rt3&expires_in=3600&token_type=bearer&type=recovery')
        await pg6.wait_for_timeout(2000)
        t6 = await pg6.inner_text('.acct-box')
        check('Choose a new password' in t6 and 'Signed in as' not in t6, 'a reset link asks for a new password and does not sign in yet')
        await pg6.fill('.acct-box input[aria-label="New password"]', 'newpass999'); await pg6.click('.acct-box .ai button:text-is("Save new password")'); await pg6.wait_for_timeout(1200)
        check('Signed in as' in await pg6.inner_text('.acct-box'), 'saving the new password signs in')
        # the old cloud backup card
        ctx2 = await b.new_context(viewport={'width': 1000, 'height': 1200}); await mock(ctx2, st)
        pgc, errsc = await page_with(ctx2, base, fresh, storage={'cloud': {'url': 'https://w.example.workers.dev', 'secret': 'x' * 32, 'last': '', 'hash': ''}}, path='&p=dashboard')
        await pgc.wait_for_timeout(1500)
        check('Cloud backup' in await pgc.inner_text('.rec-box'), 'a device where the old cloud backup is still on keeps seeing it')
        pgd, errsd = await page_with(ctx2, base, fresh, storage={}, path='&p=dashboard&cloud=1')
        await pgd.wait_for_timeout(1500)
        check('Restore from a cloud backup' in await pgd.inner_text('.rec-box'), '?cloud=1 still reaches restore from an old recovery key')
        # hidden by config
        open(html_path, 'w', encoding='utf-8').write(live.replace("show: true }", "show: false }"))
        pg4, errs4 = await page_with(ctx, base, fresh, storage={'watch': lists(['AAPL'])}, path='&p=dashboard')
        await pg4.wait_for_timeout(1500)
        check('Your account' not in await pg4.inner_text('.rec-box'), 'show:false hides the sign-in')
        pg5, errs5 = await page_with(ctx, base, fresh, storage={'watch': lists(['AAPL'])}, path='&p=dashboard&account=1')
        await pg5.wait_for_timeout(1500)
        check('Your account' in await pg5.inner_text('.rec-box'), 'the ?account=1 preview link shows it while hidden')
        await b.close()
    sys.exit(1 if failures else 0)


asyncio.run(main())
