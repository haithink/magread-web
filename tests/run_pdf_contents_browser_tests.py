"""Synthetic printed-contents upgrade visible in desktop and touch readers."""
import os
import threading
from unittest.mock import patch

from playwright.sync_api import sync_playwright, expect
from waitress import create_server

from run_pdf_contents_tests import PdfContentsTests, TITLES, store
from kandu import core_llm as llm, core_dict
from webapp.server import create_app


def main():
    fixture = PdfContentsTests()
    fixture.setUp()
    fixture.old_cache()
    meta = dict(fixture.meta, lastModified=0)
    store.save_library([meta])
    app = create_app()
    server = create_server(app, host='127.0.0.1', port=0, threads=4)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    url = f'http://127.0.0.1:{server.effective_port}'
    errors = []
    try:
        with patch.object(llm, 'chat', side_effect=AssertionError('No model calls')), \
             patch.object(core_dict, 'ensure_db'), patch.object(core_dict, 'lookup_many', return_value={}), \
             sync_playwright() as p:
            chrome = os.environ.get('KANDU_TEST_CHROME')
            browser = p.chromium.launch(headless=True, **({'executable_path': chrome} if chrome else {}))
            for mobile in (False, True):
                context = browser.new_context(viewport={'width': 393 if mobile else 1360, 'height': 852},
                                              is_mobile=mobile, has_touch=mobile)
                page = context.new_page()
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(url + '/#/book/' + meta['id'])
                page.locator('#password').fill((store.cfgmod.app_dir() / 'access-code.txt').read_text().strip())
                page.locator('#login-form button').click()
                expect(page.locator('.article-card')).to_have_count(5)
                expect(page.locator('#issue-article-count')).to_contain_text('5')
                page.get_by_role('heading', name=TITLES[1], exact=True).click()
                expect(page.locator('.paragraph')).to_contain_text(['Another headline', 'SECOND ARTICLE BODY MARKER'])
                assert 'FIRST ARTICLE' not in ' '.join(page.locator('.paragraph').all_text_contents())
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                response = page.request.get(url + '/api/books/' + meta['id']).json()
                assert len(response['articles']) == 5
                context.close()
            browser.close()
        assert not errors, errors
        print('PASS: desktop/touch contents migration, five directory cards and independent shared-page reader')
    finally:
        server.close()
        thread.join(timeout=5)
        app.extensions['jobs'].pool.shutdown(wait=True)
        fixture.doCleanups()


if __name__ == '__main__':
    main()
