import asyncio, os, shutil
HERE = os.path.dirname(os.path.abspath(__file__))
name = os.path.join(HERE, 'scanner-page.test.py')
ns = {'__file__': name}
exec(compile(open(name, encoding='utf-8').read().split('async def main', 1)[0], name, 'exec'), ns)
from playwright.async_api import async_playwright

async def main():
    server, folder = ns['serve']()
    base = f'http://127.0.0.1:{server.server_address[1]}/'
    date = ns['weekday_back'](1)
    incident = '2026-12-15_2.ndjson'
    bogus = {'label': 'Untrusted fixture return', 'n': 10, 'up': True}
    sample = {'days': 93, 'since': '2026-10-30', 'groups': {'buy':bogus}, 'url':'https://example.invalid/records'}
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch()
            ctx = await b.new_context(viewport={'width':390,'height':844})
            cases = [
              ({'chain':{'ok':False,'at':incident,'why':'hash'}}, f'({incident})'),
              ({'withheld':'existing_chain_bad','chain':{'ok':False,'at':incident,'why':'hash'}}, f'({incident})'),
              ({'withheld':'stale_session'}, 'the close data could not be verified'),
              ({'withheld':'incomplete_inputs'}, 'the close data could not be verified'),
              ({'chain':{'ok':True}}, 'Untrusted fixture return'),
            ]
            for idx,(payload, text) in enumerate(cases):
                pg, errs = await ns['page_with'](ctx, base, date, path='&p=record', extra={'data/record-summary.json': {**sample, **payload}})
                panel = pg.get_by_role('region',name='The permanent record', exact=True)
                content = await panel.inner_text()
                assert text in content, content
                if idx < 4:
                    assert 'withheld' in content and bogus['label'] not in content
                    assert await panel.get_by_role('link',name='every file on GitHub').count()==1
                assert not errs, errs
                if idx == 1 and os.environ.get('SC_RECORD_SCREENSHOT'):
                    await panel.screenshot(path=os.environ['SC_RECORD_SCREENSHOT'])
                await pg.close()
            await b.close()
    finally:
        server.shutdown()
        shutil.rmtree(folder, ignore_errors=True)
    print('passed: current and guarded broken chain, stale/incomplete hold, intact record, no misleading totals on hold')

if __name__ == '__main__': asyncio.run(main())
