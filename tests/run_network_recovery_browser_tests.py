"""Slow/aborted browser requests: recover polling without repeating model POSTs."""
import os
import threading
from unittest.mock import patch
from wsgiref.simple_server import make_server

from playwright.sync_api import sync_playwright, expect
from run_web_tests import WebTests, core_dict
from run_mobile_reading_browser_tests import BrowserServer


def main():
    WebTests.setUpClass()
    server = make_server('127.0.0.1', 0, WebTests.app, server_class=BrowserServer)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with (sync_playwright() as playwright, patch.object(core_dict, 'ensure_db'),
              patch.object(core_dict, 'lookup_many', return_value={})):
            engine = os.environ.get('KANDU_TEST_ENGINE', 'chromium')
            browser = getattr(playwright, engine).launch(headless=True, **(
                {'executable_path': os.environ['KANDU_TEST_CHROME']}
                if engine == 'chromium' and os.environ.get('KANDU_TEST_CHROME') else {}))
            for mobile in (False, True):
                context = browser.new_context(viewport=dict(width=393 if mobile else 1440, height=852),
                    is_mobile=mobile, has_touch=mobile, service_workers='block')
                page = context.new_page()
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(f'http://127.0.0.1:{server.server_port}/#/read/sample/0')
                page.locator('#password').fill(WebTests.authcode)
                page.locator('#login-form button').click()
                page.wait_for_function('()=>state.reader?.ready&&state.reader.vocab')
                # Keep the actual AbortController/fetch path, but shorten only
                # network deadlines and backoffs so retries are deterministic.
                page.evaluate('''() => {
                    const fetchOriginal=window.fetch, timerOriginal=window.setTimeout;
                    window.probe={posts:0,gets:0,mode:'timeout',budgets:[]};
                    window.setTimeout=(fn,ms,...args)=>{
                        if(ms===20000||ms===60000){probe.budgets.push(ms);ms=80;}
                        else if([500,1000,2000,4000,8000].includes(ms))ms=10;
                        return timerOriginal(fn,ms,...args);
                    };
                    window.fetch=(path,options={})=>{
                        if(!String(path).startsWith('/api/probe'))return fetchOriginal(path,options);
                        const post=options.method==='POST';probe[post?'posts':'gets']++;
                        const attempt=post?probe.posts:probe.gets;
                        if(probe.mode==='timeout')return new Promise((resolve,reject)=>{
                            options.signal.addEventListener('abort',()=>reject(new DOMException('fetch is aborted','AbortError')),{once:true});
                        });
                        if(probe.mode==='retry-get'&&attempt===1)return Promise.reject(new TypeError('Failed to fetch'));
                        if(probe.mode==='cloudflare'&&attempt===1)return Promise.resolve(new Response('<html>Gateway error</html>',{status:530}));
                        if(probe.mode==='forbidden')return Promise.resolve(new Response(JSON.stringify({error:'Denied'}),{status:403}));
                        return Promise.resolve(new Response(JSON.stringify({ok:true,jobId:'probe-job'}),{status:200}));
                    };
                }''')
                result = page.evaluate('''async()=>{
                    try{await runJob('/probe/analyze',{});}catch(e){return {name:e.name,message:e.message};}
                }''')
                assert result['name'] == 'TimeoutError' and '连接服务器超时' in result['message'], result
                assert '任务可能已提交' in result['message'] and 'aborted' not in result['message']
                assert page.evaluate('probe.posts') == 1, 'An ambiguous submission must never auto-repost'
                assert page.evaluate('probe.budgets.includes(60000)'), 'Task submission gets a 60-second deadline'
                page.evaluate("Object.assign(probe,{mode:'retry-get',gets:0})")
                assert page.evaluate("async()=> (await networkApi('/probe/read')).ok")
                assert page.evaluate('probe.gets') == 2
                page.evaluate("Object.assign(probe,{mode:'cloudflare',gets:0})")
                assert page.evaluate("async()=> (await networkApi('/probe/read')).ok")
                assert page.evaluate('probe.gets') == 2, 'HTML tunnel error pages use the safe GET retry path'
                page.evaluate("Object.assign(probe,{mode:'forbidden',gets:0})")
                assert page.evaluate("async()=>{try{await networkApi('/probe/read');}catch(e){return e.status}}") == 403
                assert page.evaluate('probe.gets') == 1, 'Permanent API errors are not retried'
                page.evaluate("Object.assign(probe,{mode:'timeout',gets:0})")
                assert page.evaluate("async()=>{try{await networkApi('/probe/read');}catch(e){return e.code}}") == 'request_timeout'
                assert page.evaluate('probe.gets') == 3, 'Read retries are bounded'
                # Polling timeout + HTML gateway error must recover the same job
                # and preserve its observers and eventual completion callback.
                page.evaluate('''() => {
                    const real=window.fetch;window.pollProbe={calls:0,done:0,failed:0,settled:0,statuses:[]};
                    window.fetch=(path,options={})=>{
                        if(path!='/api/jobs/recovery-test')return real(path,options);
                        const n=++pollProbe.calls;
                        if(n===1)return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))));
                        if(n===2)return Promise.resolve(new Response('gateway',{status:502}));
                        return Promise.resolve(new Response(JSON.stringify({state:'done',status:'完成',result:{}})));
                    };
                    watchJob('recovery-test',()=>pollProbe.done++,job=>pollProbe.statuses.push(job.status),()=>pollProbe.settled++,()=>pollProbe.failed++);
                }''')
                page.wait_for_function('()=>pollProbe.done===1')
                assert page.evaluate('pollProbe.calls') == 3
                assert page.evaluate('pollProbe.failed') == 0 and page.evaluate('pollProbe.settled') == 1
                assert page.evaluate("pollProbe.statuses.some(s=>s.includes('正在重新连接'))")
                # Persistent failures release the UI once the bounded reconnect
                # budget is spent, rather than leaving an unclosable wait card.
                page.evaluate('''() => {
                    const real=window.fetch;window.exhausted={calls:0,failed:0,settled:0};
                    window.fetch=(path,options={})=>path==='/api/jobs/exhausted-test'?
                        (++exhausted.calls,Promise.reject(new TypeError('offline'))):real(path,options);
                    watchJob('exhausted-test',()=>{},()=>{},()=>exhausted.settled++,()=>exhausted.failed++);
                }''')
                page.wait_for_function('()=>exhausted.failed===1')
                assert page.evaluate('exhausted.calls') == 6 and page.evaluate('exhausted.settled') == 1
                assert page.evaluate('state.activeJobs.size===0&&state.jobObservers.size===0')
                # The word lookup's initial POST has its own retry entry point;
                # clicking it restores the original selection after modal opening
                # cleared the selection toolbar, without another manual selection.
                page.evaluate('''() => {
                    const real=window.fetch;window.lookupProbe={calls:0};
                    window.fetch=(path,options={})=>{
                        if(path!='/api/books/sample/articles/0/lookup')return real(path,options);
                        if(++lookupProbe.calls===1)return Promise.reject(new DOMException('fetch is aborted','AbortError'));
                        return Promise.resolve(new Response(JSON.stringify({saved:{word:'candid',sense:'坦率的'},
                            contextMeaning:{sense:'本文中指坦率的',explanation:'针对原文语境的解释'},canExplain:false})));
                    };
                    state.selection={quote:'candid',paragraph:0,start:14};
                    void lookupSelection(state.reader);
                }''')
                expect(page.get_by_role('button', name='重试查词', exact=True)).to_be_visible()
                expect(page.locator('#sheet .error')).to_contain_text('连接暂时中断')
                assert page.evaluate('lookupProbe.calls') == 1
                page.get_by_role('button', name='重试查词', exact=True).click()
                expect(page.locator('.context-sense')).to_have_text('本文中指坦率的')
                assert page.evaluate('lookupProbe.calls') == 2
                expect(page.locator('#sheet-wait')).to_have_count(0)
                assert not errors, errors
                print(f'NETWORK RECOVERY PASS: {engine}, mobile={mobile}; timeout, no duplicate POST, safe GET retry, gateway HTML, reconnect, bounded failure.', flush=True)
                context.close()
            browser.close()
    finally:
        server.shutdown();server.server_close();thread.join(timeout=5)
        WebTests.tearDownClass()


if __name__ == '__main__':
    main()
