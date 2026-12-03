"""Five-star review flow on desktop and iPhone-sized touch browsers."""
import os
from pathlib import Path
import threading
from unittest.mock import patch
from wsgiref.simple_server import make_server

from playwright.sync_api import sync_playwright, expect
from browser_helpers import reader_button
from run_web_tests import WebTests, store, core_dict
from run_article_duplicate_tests import publication
from run_mobile_reading_browser_tests import BrowserServer
from webapp import article_ratings


def main():
    expect.set_options(timeout=15000)
    WebTests.setUpClass()
    older, _ = publication('rating-ep-41', 'rating-ep-41.epub', ['Episode 41'])
    newer, _ = publication('rating-ep-42', 'rating-ep-42.epub', ['Episode 42'])
    for meta, number in [(older, 41), (newer, 42)]:
        meta.update(sourceType='podcast', sourceId='lex-fridman', episodeNumber=number, title=f'Episode {number}')
    store.save_library([WebTests.meta, older, newer])
    server = make_server('127.0.0.1', 0, WebTests.app, server_class=BrowserServer)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f'http://127.0.0.1:{server.server_port}'
    errors = []
    try:
        with (sync_playwright() as playwright, patch.object(core_dict, 'ensure_db'),
              patch.object(core_dict, 'lookup_many', return_value={})):
            engine = os.environ.get('KANDU_TEST_ENGINE', 'chromium')
            browser = getattr(playwright, engine).launch(headless=True, **(
                {'executable_path':os.environ['KANDU_TEST_CHROME']} if engine == 'chromium' else {}))
            for mobile in [False, True]:
                store.set_article_state('sample', 0, 'unread')
                store.set_article_state(older['id'], 0, 'unread')
                for book_id in ['sample', older['id'], newer['id']]:
                    article_ratings.path(book_id).unlink(missing_ok=True)
                context = browser.new_context(viewport=dict(width=393 if mobile else 1440, height=852),
                    is_mobile=mobile, has_touch=mobile, service_workers='block')
                page = context.new_page()
                page.set_default_timeout(12000)
                page.on('pageerror', lambda error: errors.append(str(error)))
                submissions = []
                page.on('request', lambda req: submissions.append(req.url) if req.method=='POST' and req.url.endswith('/state') else None)
                page.goto(base+'/#/read/sample/0')
                page.locator('#password').fill(WebTests.authcode)
                page.locator('#login-form button').click()
                page.wait_for_function('() => state.reader?.ready')
                reader_button(page, '标记已读').click()
                review = page.locator('.article-rating')
                expect(review).to_be_visible()
                expect(page.locator('#reader-reading-time')).to_contain_text('已读停计时')
                assert store.load_article_states('sample')['0'] == 'read'
                assert article_ratings.load('sample') == {}
                expect(review.get_by_role('button', name='保存评分')).to_be_disabled()
                assert page.locator('#sheet').evaluate('n=>n.scrollTop') == 0
                assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
                for choice in review.locator('.rating-choice').all():
                    box = choice.bounding_box()
                    assert box['width'] >= 44 and box['height'] >= 44
                elapsed = page.evaluate('state.reader.clock.elapsedMs')
                page.wait_for_timeout(1200)
                assert page.evaluate('state.reader.clock.elapsedMs') == elapsed
                review.get_by_role('button', name='暂不评分').click()
                expect(review).not_to_be_visible()
                assert store.load_article_states('sample')['0'] == 'read'
                # Clicking the completed control reopens the review without marking twice.
                reader_button(page, '已读 ✓').click()
                expect(review).to_be_visible()
                assert len(submissions) == 1
                if mobile:
                    review.locator('.rating-choice').nth(4).tap()
                else:
                    review.get_by_role('radio', name='1 星', exact=True).focus()
                    for _ in range(4):
                        page.keyboard.press('ArrowRight')
                expect(review.get_by_role('radio', name='5 星', exact=True)).to_be_checked()
                expect(review.locator('.rating-choice.filled')).to_have_count(5)
                # A failed save retains the choice and successful read state.
                page.route('**/api/books/sample/articles/0/rating', lambda route: route.fulfill(status=503,json={'error':'模拟保存失败'}))
                review.get_by_role('button', name='保存评分').click()
                expect(review.get_by_role('alert')).to_contain_text('模拟保存失败')
                expect(review.get_by_role('radio', name='5 星', exact=True)).to_be_checked()
                assert store.load_article_states('sample')['0'] == 'read'
                page.unroute('**/api/books/sample/articles/0/rating')
                review.get_by_role('button', name='保存评分').click()
                expect(review).not_to_be_visible()
                assert article_ratings.load('sample') == {'0': 5}
                expect(page.locator('#reader-rating')).to_contain_text('★★★★★')
                assert page.evaluate('state.reader.clock.completedPaused')
                assert len(submissions) == 1
                page.reload()
                page.wait_for_function('() => state.reader?.ready && state.reader.rating===5')
                if not page.locator('#reader-rating').is_visible():
                    page.locator('#reader-more-toggle').click()
                page.locator('#reader-rating').click()
                expect(review.get_by_role('radio', name='5 星', exact=True)).to_be_checked()
                review.locator('.rating-choice').first.click()
                review.get_by_role('button', name='保存评分').click()
                expect(review).not_to_be_visible()
                assert article_ratings.load('sample') == {'0': 1}
                # Summary list shows and edits saved ratings, including the lowest score.
                page.get_by_role('link', name='← 目录', exact=True).click()
                page.get_by_role('button', name='已读 1', exact=True).click()
                expect(page.locator('.article-rating-button')).to_have_text('评分 ★')
                page.locator('.article-rating-button').click()
                expect(review.get_by_role('radio', name='1 星', exact=True)).to_be_checked()
                page.locator('#sheet-close').click()
                # Marking from the unread list prompts even though the card leaves that filter.
                page.get_by_role('combobox', name='文章标记').select_option('unread')
                page.get_by_role('button', name='未读 1', exact=True).click()
                page.get_by_role('combobox', name='文章标记').select_option('read')
                expect(review).to_be_visible()
                expect(page.locator('.article-card')).to_have_count(0)
                page.locator('#sheet-close').click()
                # Directory index 1 must save to the older transcript's actual article 0.
                page.goto(base+'/#/book/podcast-series-lex-fridman')
                card = page.locator('.article-card').filter(has=page.get_by_role('heading', name='Episode 41', exact=True))
                card.get_by_role('combobox', name='文章标记').select_option('read')
                expect(review).to_be_visible()
                expect(review.locator('.rating-article-title')).to_have_text('Episode 41')
                review.locator('.rating-choice').nth(3).click()
                page.wait_for_function("() => [...document.querySelectorAll('.rating-choice.filled > span')].every(n=>getComputedStyle(n).color==='rgb(193, 138, 36)')")
                if folder := os.environ.get('KANDU_TEST_ARTIFACTS'):
                    target=Path(folder); target.mkdir(parents=True,exist_ok=True)
                    page.screenshot(path=str(target/f'rating-{engine}-{mobile}.png'))
                review.get_by_role('button', name='保存评分').click()
                expect(review).not_to_be_visible()
                assert article_ratings.load(older['id']) == {'0': 4}
                assert article_ratings.load(newer['id']) == {}
                page.get_by_role('button', name='已读 1', exact=True).click()
                expect(card.locator('.article-rating-button')).to_have_text('评分 ★★★★')
                context.close()
            browser.close()
        assert not errors, errors
        print(f'ARTICLE RATING PASS ({engine}): desktop + touch; 1–5 stars, skip, keyboard, save retry, '
              'persistence, edit, completed clock stays paused, no duplicate completion, podcast identity')
    finally:
        server.shutdown(); server.server_close(); thread.join(timeout=5)
        WebTests.tearDownClass()


if __name__ == '__main__':
    main()
