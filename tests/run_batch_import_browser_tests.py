"""Batch selection/results, partial failures and sequential multipart limits."""
import os
import threading
from unittest.mock import patch

from flask import request
from playwright.sync_api import sync_playwright, expect
from waitress import create_server

from run_local_import_tests import LocalImportTests, publication, store


def main():
    fixture = LocalImportTests()
    fixture.setUp()
    received_parts = []
    def count_uploaded_files():
        if request.path == '/api/books' and request.method == 'POST':
            received_parts.append(len(request.files.getlist('file')))
    fixture.app.before_request_funcs.setdefault(None, []).append(count_uploaded_files)
    server = create_server(fixture.app, host='127.0.0.1', port=0, threads=4)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    url = f'http://127.0.0.1:{server.effective_port}'
    errors = []
    release = threading.Event()
    original_parse = store.epub_parse
    def parse(path):
        if str(path).endswith('SlowIssue.epub'):
            release.wait(30)
        return original_parse(path)
    try:
        for name in ('OtherIssue', 'SlowIssue'):
            (fixture.sources / (name + '.epub')).write_bytes(publication(name))
        (fixture.sources / 'Broken.epub').write_bytes(b'invalid epub')
        with patch.object(store, 'epub_parse', side_effect=parse), sync_playwright() as p:
            chrome = os.environ.get('KANDU_TEST_CHROME')
            browser = p.chromium.launch(headless=True, **({'executable_path': chrome} if chrome else {}))
            for mobile in (False, True):
                context = browser.new_context(viewport={'width': 393 if mobile else 1360, 'height': 852},
                                              is_mobile=mobile, has_touch=mobile)
                page = context.new_page()
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(url)
                page.locator('#password').fill((fixture.root / 'access-code.txt').read_text().strip())
                page.locator('#login-form button').click()
                page.get_by_role('button', name='＋ 添加刊物').click()
                if not mobile:
                    page.get_by_role('button', name='全选未导入').click()
                    expect(page.locator('.local-import-choice input:checked')).to_have_count(4)
                    page.get_by_role('button', name='清空选择').click()
                    expect(page.locator('.local-import-choice input:checked')).to_have_count(0)
                    expect(page.get_by_role('button', name='直接导入，不复制')).to_be_disabled()
                    page.get_by_role('button', name='全选未导入').click()
                    page.get_by_role('button', name='直接导入，不复制').click()
                    expect(page.locator('.import-batch-summary')).to_contain_text('正在导入')
                    page.get_by_role('button', name='关闭', exact=True).click()
                    page.get_by_role('button', name='查看导入进度', exact=True).click()
                    expect(page.locator('.import-batch')).to_be_visible()
                    release.set()
                    expect(page.locator('.import-batch-summary')).to_contain_text('成功 3 · 跳过 0 · 失败 1', timeout=30000)
                    expect(page.locator('.import-result[data-status=failed]')).to_contain_text('Broken.epub')
                    for name in ('NewIssue', 'OtherIssue', 'SlowIssue'):
                        assert store.get_book(name)['path'] == str((fixture.sources / (name + '.epub')).resolve())
                        assert not (fixture.root / 'books' / (name + '.epub')).exists()
                    page.get_by_role('button', name='返回书库').click()
                    page.get_by_role('button', name='＋ 添加刊物').click()
                    page.get_by_role('button', name='查看上次导入结果').click()
                    expect(page.locator('.import-batch-summary')).to_contain_text('成功 3 · 跳过 0 · 失败 1')
                    page.get_by_role('button', name='关闭', exact=True).click()
                    page.get_by_role('button', name='＋ 添加刊物').click()
                else:
                    expect(page.get_by_role('checkbox', name='NewIssue.epub', exact=True)).to_have_count(0)
                    expect(page.get_by_role('checkbox', name='Broken.epub', exact=True)).to_be_visible()
                # Multi-selection uploads one file per request, skips duplicates,
                # and continues after invalid files on both desktop and touch UI.
                suffix = 'Phone' if mobile else 'Desktop'
                received_parts.clear()
                page.get_by_label('选择刊物').set_input_files([
                    {'name': 'NewIssue.epub', 'mimeType': 'application/epub+zip', 'buffer': publication()},
                    {'name': 'Bad' + suffix + '.epub', 'mimeType': 'application/epub+zip', 'buffer': b'bad zip'},
                    {'name': 'Good' + suffix + '.epub', 'mimeType': 'application/epub+zip', 'buffer': publication('Good article')},
                ])
                page.get_by_role('button', name='上传并加入书库').click()
                expect(page.locator('.import-batch-summary')).to_contain_text('成功 1 · 跳过 1 · 失败 1', timeout=30000)
                assert store.get_book('Good' + suffix)
                assert received_parts == [1, 1, 1], received_parts
                assert page.locator('.import-result[data-status=skipped]').count() == 1
                assert page.locator('.import-result[data-status=failed]').count() == 1
                context.close()
            browser.close()
        assert not errors, errors
        print('PASS: batch select/clear, background progress reopen, partial results, desktop/mobile multipart queues')
    finally:
        release.set()
        server.close()
        thread.join(timeout=5)
        fixture.doCleanups()


if __name__ == '__main__':
    main()
