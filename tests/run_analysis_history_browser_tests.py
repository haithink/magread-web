"""Read saved normal/deep explanations on desktop and iPhone, without an LLM."""
import os
import threading
from unittest.mock import patch
from wsgiref.simple_server import make_server

from playwright.sync_api import sync_playwright, expect
from run_web_tests import WebTests, store, config, core_dict
from run_mobile_reading_browser_tests import BrowserServer
from kandu import core_sentence
from webapp import analysis_history as history


def main():
    expect.set_options(timeout=15000)
    WebTests.setUpClass()
    article = dict(index=0, title='Saved explanations', paragraphs=[
        'The reply was candid. The reader wanted to understand every detail. '*8,
        'It certainly won’t paper over the uncertainty. The scientists continued their research. '*8,
        'The reply was candid. We find the same sentence in a different paragraph. '*8])
    store._atomic_json_write(store._cache_dir('sample')/'content.json', dict(bookSize=WebTests.meta['size'],
        format='epub', articles=[article]))
    cfg = config.load_settings()['llms'][0]
    sentence = 'The reply was candid.'
    context = core_sentence.context(article, 0, sentence)
    result = dict(context='SAVED_MEANING', translation='NORMAL_TRANSLATION',
        grammarComponents=[dict(text='The reply', label='主语'), dict(text='was candid.', label='谓语')],
        grammarPoints=[dict(title='表语', text='candid 表示坦率。')], vocab=[])
    history.save(WebTests.meta, article, context, result, cfg)
    deep = dict(result, translation='DEEP_REVIEW_TRANSLATION', generationStats=dict(reviewMode='deep', model='test-model'))
    history.save(WebTests.meta, article, context, deep, cfg)
    history.save(WebTests.meta, article, core_sentence.context(article, 2, sentence), result, cfg)
    second = 'It certainly won’t paper over the uncertainty.'
    history.save(WebTests.meta, article, core_sentence.context(article, 1, second), dict(result, translation='PHRASE_TRANSLATION'), cfg)
    server = make_server('127.0.0.1', 0, WebTests.app, server_class=BrowserServer)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with sync_playwright() as playwright, patch.object(core_dict, 'ensure_db'), patch.object(core_dict, 'lookup_many', return_value={}):
            engine = os.environ.get('KANDU_TEST_ENGINE', 'chromium')
            browser = getattr(playwright, engine).launch(headless=True, **(
                {'executable_path':os.environ['KANDU_TEST_CHROME']} if engine == 'chromium' else {}))
            for mobile in [False, True]:
                browser_context = browser.new_context(viewport=dict(width=393 if mobile else 1440, height=852),
                    is_mobile=mobile, has_touch=mobile, service_workers='block')
                page = browser_context.new_page()
                page.set_default_timeout(20000)
                errors, requests = [], []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.on('request', lambda request: requests.append((request.method, request.url)))
                page.goto(f'http://127.0.0.1:{server.server_port}/#/read/sample/0')
                page.locator('#password').fill(WebTests.authcode)
                page.locator('#login-form button').click()
                page.wait_for_function('() => state.reader?.ready&&state.reader.vocab')
                if mobile:
                    page.locator('#reader-more-toggle').click()
                original_y = page.evaluate('scrollY')
                page.get_by_role('button', name='句子讲解记录', exact=True).click()
                expect(page.locator('.analysis-history-count')).to_have_text('共 3 个句子 · 4 个结果')
                expect(page.locator('.analysis-history-item')).to_have_count(3)
                group = page.locator('.analysis-history-item').filter(has_text='含深度复核')
                group.locator('summary').click()
                group.get_by_role('button', name='普通讲解').click()
                expect(group).to_contain_text('NORMAL_TRANSLATION')
                expect(group).to_contain_text('test-model')
                group.get_by_role('button', name='深度复核').click()
                expect(group).to_contain_text('DEEP_REVIEW_TRANSLATION')
                expect(group.locator('.analysis-component')).to_have_count(2)
                assert page.locator('#sheet').evaluate('node=>node.scrollWidth<=node.clientWidth+1')
                page.get_by_label('筛选讲解记录').select_option('deep')
                expect(page.locator('.analysis-history-item')).to_have_count(1)
                page.get_by_label('搜索句子讲解记录').fill('missing')
                expect(page.locator('.analysis-history-list')).to_contain_text('没有符合条件的句子')
                page.get_by_label('搜索句子讲解记录').fill('')
                page.get_by_label('筛选讲解记录').select_option('all')
                # An already opened record remains readable if network connectivity is lost.
                page.wait_for_function("() => ReadingCache.get('analysis-history:'+JSON.stringify(['/books/sample/articles/0',state.reader.contentVersion,''])).then(Boolean)")
                page.locator('#sheet-close').click()
                assert abs(page.evaluate('scrollY')-original_y) < 2, 'Opening history must preserve the current reading position'
                if mobile:
                    page.locator('#reader-more-toggle').click()
                page.route('**/analysis-history', lambda route: route.fulfill(status=400, json=dict(error='模拟断网')))
                page.get_by_role('button', name='句子讲解记录', exact=True).click()
                expect(page.locator('#sheet-content')).to_contain_text('当前显示本机已缓存的记录')
                group = page.locator('.analysis-history-item').filter(has_text='含深度复核')
                group.locator('summary').click()
                group.get_by_role('button', name='深度复核').click()
                expect(group).to_contain_text('DEEP_REVIEW_TRANSLATION')
                assert not any(method == 'POST' and url.endswith('/analyze') for method, url in requests), requests
                assert not errors, errors
                browser_context.close()
            browser.close()
        print(f'ANALYSIS HISTORY PASS: {engine}, desktop + iPhone, grouping, normal/deep versions, search/filter, lazy cached detail, offline list, no model requests or overflow.')
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
        WebTests.tearDownClass()


if __name__ == '__main__':
    main()
