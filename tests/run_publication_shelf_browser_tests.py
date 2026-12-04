"""Category shelves on desktop and iPhone, using an isolated synthetic library."""
import os
from pathlib import Path
import threading
from unittest.mock import patch
from wsgiref.simple_server import make_server

from playwright.sync_api import sync_playwright, expect
from PIL import Image
from run_web_tests import WebTests, config, store, core_dict
from run_article_duplicate_tests import publication
from run_mobile_reading_browser_tests import BrowserServer


def main():
    expect.set_options(timeout=15000)
    WebTests.setUpClass()
    issues = []
    for month, day in [(9, 5), (10, 31), (12, 4)]:
        meta, _ = publication(f'economist-{month}', f'TheEconomist.2026.{month:02}.{day:02}.epub',
            [f'Economist article {month}', f'Another economist article {month}'])
        issues.append(meta)
        Image.new('RGB',(120,160),'darkgreen').save(store.cover_file(meta['id']))
    other, _ = publication('science', 'Science-2026.11.01.pdf', ['An independent science story'], ext='pdf')
    other['publication'] = 'Science & Nature / 科学'
    episode, _ = publication('lex-local', 'lex-local.epub', ['A podcast conversation'])
    episode.update(sourceId='lex-fridman',sourceType='podcast',episodeNumber=1,title='A podcast conversation')
    store.save_library([*issues,other,episode])
    store.save_reading_progress(issues[0]['id'],0,dict(title='Economist article 9',paragraphIndex=0,
        paragraphOffset=0,paragraphCount=1,wordCount=6,progress=.2))
    server=make_server('127.0.0.1',0,WebTests.app,server_class=BrowserServer)
    thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
    base=f'http://127.0.0.1:{server.server_port}'
    errors=[]
    try:
        with (sync_playwright() as playwright,patch.object(core_dict,'ensure_db'),
              patch.object(core_dict,'lookup_many',return_value={})):
            engine=os.environ.get('KANDU_TEST_ENGINE','chromium')
            browser=getattr(playwright,engine).launch(headless=True,**(
                {'executable_path':os.environ['KANDU_TEST_CHROME']} if engine=='chromium' else {}))
            for mobile in [False,True]:
                context=browser.new_context(viewport=dict(width=393 if mobile else 1440,height=852),
                    is_mobile=mobile,has_touch=mobile,service_workers='block')
                page=context.new_page();page.set_default_timeout(15000)
                page.on('pageerror',lambda error:errors.append(str(error)))
                cover_requests=[]
                page.on('request',lambda req:cover_requests.append(req.url) if '/cover' in req.url else None)
                page.goto(base+'/#/library')
                page.locator('#password').fill(WebTests.authcode);page.locator('#login-form button').click()
                expect(page.locator('.publication-card')).to_have_count(3)
                expect(page.locator('.publication-grid img')).to_have_count(2)  # latest issue + podcast; science uses a placeholder
                economist=page.locator('.publication-card[data-publication="TheEconomist"]')
                expect(economist.locator('h3')).to_have_text('TheEconomist')
                expect(economist.locator('.count')).to_have_text('3 期 · 未读 6 篇')
                expect(economist.locator('.publication-folder-label')).to_have_text('3 期刊物')
                expect(page.locator('#recent-reading .recent-card')).to_have_count(1)
                page.wait_for_timeout(400)
                assert not any('economist-9/cover' in u or 'economist-10/cover' in u for u in cover_requests),cover_requests
                assert any('economist-12/cover' in u for u in cover_requests),cover_requests
                search=page.get_by_role('searchbox',name='搜索刊物',exact=True)
                search.fill('2026.10.31')
                expect(page.locator('.publication-card')).to_have_count(1)
                expect(economist.locator('.count')).to_have_text('3 期 · 未读 6 篇')
                search.fill('not a real issue');expect(page.get_by_role('heading',name='没有匹配的刊物')).to_be_visible()
                search.fill('')
                if folder:=os.environ.get('KANDU_TEST_ARTIFACTS'):
                    target=Path(folder);target.mkdir(parents=True,exist_ok=True)
                    page.screenshot(path=str(target/f'publication-home-{engine}-{mobile}.png'),full_page=True)
                # Category is a real route, so refresh, back, and cached navigation work.
                economist.locator('.cover-link').tap() if mobile else economist.locator('.cover-link').click()
                expect(page.locator('.page-heading h1')).to_have_text('TheEconomist')
                expect(page.locator('.issue-shelf .book-card')).to_have_count(3)
                assert page.locator('.issue-shelf .book-card').evaluate_all('nodes=>nodes.map(n=>n.dataset.bookId)')==['economist-12','economist-10','economist-9']
                expect(page.locator('.issue-shelf .count').first).to_contain_text('未读 2 篇')
                query=page.get_by_role('searchbox',name='搜索本类刊物',exact=True)
                query.fill('10.31');expect(page.locator('.issue-shelf .book-card')).to_have_count(1)
                query.fill('no issue');expect(page.get_by_role('heading',name='没有匹配的刊物')).to_be_visible()
                query.fill('');page.reload()
                expect(page.locator('.issue-shelf .book-card')).to_have_count(3)
                if folder:=os.environ.get('KANDU_TEST_ARTIFACTS'):
                    page.screenshot(path=str(Path(folder)/f'publication-issues-{engine}-{mobile}.png'),full_page=True)
                page.locator('.issue-shelf .book-card').first.locator('.cover-link').click()
                expect(page.locator('.article-card')).to_have_count(2)
                back=page.get_by_role('link',name='← TheEconomist',exact=True)
                expect(back).to_have_attribute('href','#/publication/TheEconomist')
                back.click();expect(page.locator('.issue-shelf .book-card')).to_have_count(3)
                context.set_offline(True)
                page.get_by_role('link',name='← 全部刊物类别',exact=True).click()
                expect(page.locator('.publication-card')).to_have_count(3)
                page.locator('.publication-card[data-publication="TheEconomist"] .cover-link').click()
                expect(page.locator('.issue-shelf .book-card')).to_have_count(3)
                context.set_offline(False)
                page.get_by_role('link',name='← 全部刊物类别',exact=True).click()
                special=page.locator('.publication-card[data-publication="Science & Nature / 科学"]')
                special.locator('.cover-link').click()
                expect(page.locator('.page-heading h1')).to_have_text('Science & Nature / 科学')
                expect(page.locator('.issue-shelf .book-card')).to_have_count(1)
                assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
                page.get_by_role('link',name='← 全部刊物类别',exact=True).click()
                # Podcast still opens its episode directory directly.
                page.locator('.publication-card[data-book-id="podcast-series-lex-fridman"] .cover-link').click()
                expect(page.locator('.digest-head h1')).to_have_text('Lex Fridman Podcast')
                expect(page.locator('.article-card')).to_have_count(1)
                page.goto(base+'/#/publication/Removed-category')
                expect(page.get_by_role('heading',name='本类别暂无刊物',exact=True)).to_be_visible()
                context.close()
            browser.close()
        assert not errors,errors
        print(f'PUBLICATION SHELF PASS ({engine}): desktop + touch; category grouping/counts, latest cover only, '
              'newest-first issues, search, refresh/back, offline cache, encoded names, direct podcast and missing category')
    finally:
        server.shutdown();server.server_close();thread.join(timeout=5);WebTests.tearDownClass()


if __name__=='__main__':
    main()
