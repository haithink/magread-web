"""BBC import and reading UI, with a synthetic library, official HTML and fake model."""
import os
import threading
import time
from unittest.mock import patch
from wsgiref.simple_server import make_server

from PIL import Image
from playwright.sync_api import sync_playwright, expect
from run_bbc_english_tests import _WebTests, catalog_html, episode_html, fake_model
from run_mobile_reading_browser_tests import BrowserServer
from webapp import podcasts, podcast_covers
from kandu import core_llm as llm


def main():
    _WebTests.setUpClass()
    def fetch(spec, url, control):
        control.check()
        time.sleep(.15)
        return catalog_html(2) if url == spec['url'] else episode_html(not url.endswith('261202'))
    server = make_server('127.0.0.1', 0, _WebTests.app, server_class=BrowserServer)
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    base = f'http://127.0.0.1:{server.server_port}'
    errors = []
    try:
        with patch.object(podcasts, 'fetch_html', side_effect=fetch), \
                patch.object(llm, 'conversation', side_effect=fake_model), \
                patch.object(podcast_covers, '_official_image', side_effect=lambda *a:Image.new('RGB',(640,640),'teal')), \
                sync_playwright() as playwright:
            engine = os.environ.get('KANDU_TEST_ENGINE', 'chromium')
            browser = getattr(playwright, engine).launch(headless=True, **(
                {'executable_path':os.environ['KANDU_TEST_CHROME']} if engine=='chromium' else {}))
            for mobile in [False, True]:
                context = browser.new_context(viewport=dict(width=393 if mobile else 1440,height=852),
                    is_mobile=mobile,has_touch=mobile,service_workers='block')
                page = context.new_page(); page.on('pageerror',lambda error:errors.append(str(error)))
                page.goto(base+'/#/library')
                page.locator('#password').fill(_WebTests.authcode);page.locator('#login-form button').click()
                page.get_by_role('button',name='刊物来源',exact=True).click()
                source = page.locator('.podcast-source').filter(has=page.get_by_role('heading',name='BBC 6 Minute English',exact=True))
                expect(source).to_contain_text('无网页文字稿的节目自动跳过')
                source.get_by_role('button',name='导入 / 更新最近 50 期',exact=True).click()
                page.get_by_role('button',name='关闭',exact=True).click()
                page.get_by_role('button',name='刊物来源',exact=True).click()
                expect(source.locator('.podcast-status')).to_contain_text('无文字稿跳过 1 期',timeout=20000)
                expect(source.locator('progress')).to_have_attribute('value','4')
                page.get_by_role('button',name='关闭',exact=True).click()
                expect(page.locator('.publication-card')).to_have_count(2)
                card = page.locator('.publication-card[data-book-id="podcast-series-bbc-6-minute-english"]')
                expect(card.locator('.count')).to_have_text('1 篇文章 · 未读 1 篇 · 1 篇已有摘要')
                card.locator('.cover-link').click()
                expect(page.locator('.digest-head h1')).to_have_text('BBC 6 Minute English')
                expect(page.locator('.article-card')).to_have_count(1)
                expect(page.locator('.article-card')).to_contain_text('关于科学的对话')
                page.locator('.article-card .card-bottom a').click()
                expect(page.locator('.reader-head h1')).to_have_text('A BBC conversation')
                expect(page.locator('#para-0 p')).to_contain_text('Neil: Hello')
                expect(page.locator('#vocab-button')).to_have_text('生成生词表')
                expect(page.get_by_role('link',name='官方 Transcript ↗')).to_have_attribute('href',
                    'https://www.bbc.co.uk/learningenglish/english/features/6-minute-english_2026/ep-261203')
                assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
                context.close()
            browser.close()
        assert not errors,errors
        print(f'BBC BROWSER PASS ({engine}): desktop/touch; source, background import/reopen, missing transcript skip, '
            'progress, series cover/directory/summary, speaker paragraphs, official source and no auto vocabulary')
    finally:
        server.shutdown();server.server_close();thread.join(timeout=5);_WebTests.tearDownClass()


if __name__ == '__main__':
    main()
