"""Article-directory short queries, IME text, filter scope and stale cache recovery."""
import os
import threading
from wsgiref.simple_server import make_server

from playwright.sync_api import sync_playwright, expect
from run_article_duplicate_tests import publication, WebTests, config, store, duplicates
from run_mobile_reading_browser_tests import BrowserServer


def main():
    WebTests.setUpClass()
    current, articles = publication('issue', 'TheEconomist.2026.12.05.epub', [
        'The risks of AI and war', 'China will invest', 'What comes next',
        'A finished AI story', 'An older AI story', 'A tagged story'])
    older, _ = publication('older', 'TheEconomist.2026.11.28.epub', ['An older AI story'])
    store.save_library([current, older])
    digest = store.load_digest('issue')
    digest['articles'][2]['summaryZh'] = 'AI is changing the world.'
    store.save_digest(digest)
    store._atomic_json_write(config.app_dir()/'article_states/issue.json', {'3':'read'})
    store._atomic_json_write(config.app_dir()/'article_tags/issue.json', {'5':['AI topics']})
    duplicates._cached_titles.cache_clear()
    server = make_server('127.0.0.1', 0, WebTests.app, server_class=BrowserServer)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with sync_playwright() as playwright:
            engine = os.environ.get('KANDU_TEST_ENGINE', 'chromium')
            browser = getattr(playwright, engine).launch(headless=True, **(
                {'executable_path':os.environ['KANDU_TEST_CHROME']}
                if engine == 'chromium' and os.environ.get('KANDU_TEST_CHROME') else {}))
            expect.set_options(timeout=15000)
            for mobile in (False, True):
                context = browser.new_context(viewport=dict(width=393 if mobile else 1440, height=852),
                    is_mobile=mobile, has_touch=mobile, service_workers='block')
                page = context.new_page()
                errors, calls = [], []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.on('request', lambda request: calls.append((request.method, request.url)))
                page.goto(f'http://127.0.0.1:{server.server_port}/#/book/issue')
                page.locator('#password').fill(WebTests.authcode)
                page.locator('#login-form button').click()
                expect(page.locator('.article-card')).to_have_count(4)
                search = page.get_by_role('searchbox', name='搜索文章')
                before = len(calls)
                for query in ('ai', 'AI', 'ＡＩ', 'ａｉ', 'a\u200bi', '\ufeffai\u2060'):
                    search.fill(query)
                    expect(page.locator('.article-card h2')).to_have_text([
                        articles[0]['title'], articles[2]['title'], articles[5]['title']])
                    expect(page.locator('#issue-search-status')).to_contain_text('找到 3 篇 · 未读')
                for query in ('china', 'will', 'CHINA WILL'):
                    search.fill(query)
                    expect(page.locator('.article-card h2')).to_have_text([articles[1]['title']])
                search.fill('ai')
                page.get_by_role('button', name='已读 1', exact=True).click()
                expect(page.locator('.article-card h2')).to_have_text([articles[3]['title']])
                page.get_by_role('button', name='全部 5', exact=True).click()
                expect(page.locator('.article-card')).to_have_count(4)
                page.get_by_role('checkbox', name='显示重复文章（1）').check()
                expect(page.locator('.article-card')).to_have_count(5)
                page.get_by_role('button', name='AI topics 1', exact=True).click()
                expect(page.locator('.article-card h2')).to_have_text([articles[5]['title']])
                search.fill('missing')
                expect(page.locator('#issue-search-status')).to_contain_text('找到 0 篇 · 全部 · AI topics')
                expect(page.get_by_text('搜索仅匹配当前筛选范围', exact=False)).to_be_visible()
                search.fill('')
                expect(page.locator('#issue-search-status')).to_be_hidden()
                assert not any(method != 'GET' or '/analyze' in url for method, url in calls[before:]), calls[before:]
                # Updating tags must update the precomputed search text immediately.
                page.get_by_role('button', name='标签', exact=True).click()
                page.get_by_role('textbox', name='文章标签').fill('New topic')
                page.get_by_role('button', name='保存标签', exact=True).click()
                expect(page.locator('#sheet')).not_to_be_visible()
                search.fill('New topic')
                expect(page.locator('.article-card h2')).to_have_text([articles[5]['title']])
                # A stale cached directory can be refreshed without deleting browser data.
                page.evaluate("""async () => {
                    sessionStorage.removeItem('kandu-topic:issue');
                    const saved=await ReadingCache.get('/books/issue');
                    await ReadingCache.put('/books/issue',{...saved.value,articles:[]});
                    await route();
                }""")
                search.fill('ai')
                expect(page.locator('.article-card')).to_have_count(0)
                page.get_by_role('button', name='重新读取目录', exact=True).click()
                search.fill('ai')
                expect(page.locator('.article-card h2')).to_have_text([articles[0]['title'],articles[2]['title']])
                assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
                assert not errors, errors
                context.close()
                store._atomic_json_write(config.app_dir()/'article_tags/issue.json', {'5':['AI topics']})
            browser.close()
        print(f'ISSUE SEARCH PASS: {engine}, desktop + iPhone, AI/title/summary/tags, IME normalization, filters, tag edits, stale cache refresh.')
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
        WebTests.tearDownClass()


if __name__ == '__main__':
    main()
