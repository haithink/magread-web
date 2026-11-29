"""Desktop/mobile local import UI; disposable server and synthetic EPUBs."""
import os
import threading

from playwright.sync_api import sync_playwright, expect
from waitress import create_server

from run_local_import_tests import LocalImportTests, publication, store


def main():
    fixture = LocalImportTests()
    fixture.setUp()
    server = create_server(fixture.app, host='127.0.0.1', port=0, threads=4)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    url = f'http://127.0.0.1:{server.effective_port}'
    errors = []
    try:
        for name in ('PhoneIssue', 'UploadedIssue'):
            (fixture.sources / (name + '.epub')).write_bytes(publication(name))
        with sync_playwright() as p:
            chrome = os.environ.get('KANDU_TEST_CHROME')
            browser = p.chromium.launch(headless=True, **({'executable_path': chrome} if chrome else {}))
            for mobile, name in ((False, 'NewIssue'), (True, 'PhoneIssue')):
                context = browser.new_context(viewport={'width': 393 if mobile else 1360, 'height': 852},
                                              is_mobile=mobile, has_touch=mobile)
                page = context.new_page()
                page.on('pageerror', lambda e: errors.append(str(e)))
                page.goto(url)
                page.locator('#password').fill((fixture.root / 'access-code.txt').read_text().strip())
                page.locator('#login-form button').click()
                page.get_by_role('button', name='＋ 添加刊物').click()
                files = page.request.get(url + '/api/local-library').json()['files']
                item = next(f for f in files if f['name'] == name + '.epub')
                page.get_by_role('checkbox', name=item['name'], exact=True).check()
                page.get_by_role('button', name='直接导入，不复制', exact=True).click()
                page.wait_for_url('**/#/book/' + name, timeout=30000)
                expect(page.get_by_role('heading', name=name, exact=True, level=1)).to_be_visible()
                assert store.get_book(name)['path'] == str((fixture.sources / (name + '.epub')).resolve())
                assert not (fixture.root / 'books' / (name + '.epub')).exists()
                page.get_by_role('link', name='书库', exact=True).click()
                page.get_by_role('button', name='＋ 添加刊物').click()
                expect(page.get_by_label('选择刊物')).to_be_visible()
                expect(page.get_by_role('checkbox', name=name + '.epub', exact=True)).to_have_count(0)
                if not mobile:
                    source = fixture.sources / 'UploadedIssue.epub'
                    page.get_by_label('选择刊物').set_input_files({
                        'name': source.name, 'mimeType': 'application/epub+zip',
                        'buffer': source.read_bytes(),
                    })
                    assert page.get_by_label('选择刊物').evaluate('input => input.files.length') == 1
                    with page.expect_response(lambda r: r.url == url + '/api/books' and r.request.method == 'POST') as uploaded:
                        page.get_by_role('button', name='上传并加入书库', exact=True).click()
                    assert uploaded.value.status == 202, uploaded.value.text()
                    page.wait_for_url('**/#/book/UploadedIssue', timeout=30000)
                    assert store.get_book('UploadedIssue')['path'] == str((fixture.sources / 'UploadedIssue.epub').resolve())
                    assert not (fixture.root / 'books/UploadedIssue.epub').exists()
                context.close()
            # Ordinary remote/no-config clients continue to see the original upload UI.
            context = browser.new_context()
            page = context.new_page()
            page.route('**/api/local-library', lambda r: r.fulfill(json={'enabled': False, 'files': []}))
            page.goto(url)
            page.locator('#password').fill((fixture.root / 'access-code.txt').read_text().strip())
            page.locator('#login-form button').click()
            page.get_by_role('button', name='＋ 添加刊物').click()
            expect(page.get_by_label('服务器目录中的刊物')).to_have_count(0)
            expect(page.get_by_role('button', name='上传并加入书库')).to_be_visible()
            context.close()
            browser.close()
        assert not errors, errors
        print('PASS: desktop/mobile reference import, duplicate filtering, upload reuse and ordinary upload UI')
    finally:
        server.close()
        thread.join(timeout=5)
        fixture.doCleanups()


if __name__ == '__main__':
    main()
