"""In-place imports and upload reuse against disposable publications only."""
from io import BytesIO
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from kandu import core_config as config, core_parsers as store, core_llm as llm
from webapp.server import create_app


def publication(title='A fresh article'):
    stream = BytesIO()
    with zipfile.ZipFile(stream, 'w') as archive:
        archive.writestr('META-INF/container.xml', '<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>')
        archive.writestr('content.opf', '<package><manifest><item id="article" href="article.xhtml"/></manifest><spine><itemref idref="article"/></spine></package>')
        archive.writestr('article.xhtml', '<html><body><h1>' + title + '</h1><p>'
            'This publication has enough original text for indexing and comfortable reading.'
            '</p></body></html>')
    return stream.getvalue()


class LocalImportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='kandu-local-import-')
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.sources = self.base / 'originals'
        self.sources.mkdir()
        self.root = self.base / 'web'
        self.env = patch.dict(os.environ, {'KANDU_DATA_DIR': str(self.root)})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.source = self.sources / 'NewIssue.epub'
        self.source.write_bytes(publication())
        self.app = create_app(local_import_dirs=[self.sources], cloudflare_hosts=['read.example.test'])
        self.addCleanup(self.app.extensions['jobs'].pool.shutdown, wait=True)
        self.app.testing = True
        self.client = self.app.test_client()
        code = (self.root / 'access-code.txt').read_text().strip()
        response = self.client.post('/api/login', json={'password': code})
        self.assertEqual(response.status_code, 200)
        self.headers = {'X-CSRF-Token': response.json['csrf']}
        network = patch.object(llm, 'chat', side_effect=AssertionError('No model calls'))
        network.start()
        self.addCleanup(network.stop)

    def files(self):
        return self.client.get('/api/local-library').json['files']

    def start(self, **kwargs):
        return self.client.post('/api/local-library/import',
            json={'fileId': self.files()[0]['id']}, headers=self.headers, **kwargs)

    def wait(self, response):
        self.assertEqual(response.status_code, 202, response.json)
        for _ in range(200):
            job = self.client.get('/api/jobs/' + response.json['jobId']).json
            if job['state'] not in ('queued', 'running'):
                return job
            time.sleep(.02)
        self.fail('Import did not finish')

    def upload(self, data):
        return self.client.post('/api/books', data={'file': (BytesIO(data), self.source.name)}, headers=self.headers)

    def test_in_place_import_does_not_copy_or_charge_upload_quota(self):
        before = self.source.read_bytes()
        result = self.wait(self.start())
        self.assertEqual(result['state'], 'done', result)
        self.assertEqual(result['result']['storage'], 'reference')
        self.assertEqual(store.get_book('NewIssue')['path'], str(self.source.resolve()))
        self.assertFalse((self.root / 'books/NewIssue.epub').exists())
        self.assertTrue((self.root / 'cache/NewIssue/content.json').is_file())
        self.assertEqual(self.client.get('/api/upload-quota').json['usedBytes'], 0)
        self.assertEqual(self.source.read_bytes(), before)
        self.assertTrue(self.files()[0]['imported'])
        self.assertEqual(self.start().status_code, 409)
        config.save_settings(dict(config.DEFAULTS, booksDir=str(self.sources)))
        store.remove_book('NewIssue')
        self.assertIsNone(store.get_book('NewIssue'))
        self.assertEqual(self.source.read_bytes(), before)

    def test_identical_upload_references_original_and_cleans_staging(self):
        result = self.wait(self.upload(self.source.read_bytes()))
        self.assertEqual(result['state'], 'done', result)
        self.assertEqual(result['result']['storage'], 'reference')
        self.assertEqual(store.get_book('NewIssue')['path'], str(self.source.resolve()))
        self.assertFalse((self.root / 'books/NewIssue.epub').exists())
        self.assertEqual(list((self.root / 'uploads').iterdir()), [])

    def test_same_name_and_size_with_different_bytes_keeps_uploaded_content(self):
        original = self.source.read_bytes()
        uploaded = publication('A newer article')
        self.assertEqual(len(uploaded), self.source.stat().st_size)
        result = self.wait(self.upload(uploaded))
        self.assertEqual(result['state'], 'done', result)
        self.assertEqual(result['result']['storage'], 'managed')
        self.assertEqual((self.root / 'books/NewIssue.epub').read_bytes(), uploaded)
        self.assertEqual(self.source.read_bytes(), original)

    def test_login_csrf_and_loopback_only_for_directory_access(self):
        stranger = self.app.test_client()
        self.assertEqual(stranger.get('/api/local-library').status_code, 401)
        self.assertEqual(self.client.post('/api/local-library/import', json={'fileId': self.files()[0]['id']}).status_code, 403)
        for headers, environ in [({}, {'REMOTE_ADDR': '192.0.2.1'}),
                                 ({'X-Forwarded-Proto': 'https'}, {}),
                                 ({'CF-Connecting-IP': '192.0.2.1'}, {})]:
            response = self.client.get('/api/local-library', headers=headers, environ_overrides=environ)
            self.assertEqual(response.json, {'enabled': False, 'files': []})
            response = self.client.post('/api/local-library/import', json={'fileId': self.files()[0]['id']},
                headers=dict(self.headers, **headers), environ_overrides=environ)
            self.assertEqual(response.status_code, 403)
        remote = self.app.test_client()
        response = remote.post('/api/login', base_url='https://read.example.test',
            json={'password': (self.root / 'access-code.txt').read_text().strip()},
            headers={'CF-Connecting-IP': '192.0.2.1'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(remote.get('/api/local-library', base_url='https://read.example.test').json,
                         {'enabled': False, 'files': []})
        self.assertEqual(remote.post('/api/local-library/import', base_url='https://read.example.test',
            json={'fileId': self.files()[0]['id']}, headers={'X-CSRF-Token': response.json['csrf']}).status_code, 403)

    def test_no_arbitrary_paths_or_nested_files(self):
        (self.sources / 'credentials.txt').write_text('not exposed')
        nested = self.sources / 'nested'
        nested.mkdir()
        (nested / 'Hidden.epub').write_bytes(publication())
        outside = self.base / 'Outside.epub'
        outside.write_bytes(publication())
        try:
            (self.sources / 'Escaped.epub').symlink_to(outside)
        except OSError:
            pass  # Some Windows installations do not permit creating symlinks.
        self.assertEqual(len(self.files()), 1)
        for value in ('../credentials.txt', str(self.source), None, [], '0' * 64):
            response = self.client.post('/api/local-library/import', json={'fileId': value}, headers=self.headers)
            self.assertEqual(response.status_code, 400)

    def test_removed_file_and_size_limit(self):
        key = self.files()[0]['id']
        self.source.unlink()
        response = self.client.post('/api/local-library/import', json={'fileId': key}, headers=self.headers)
        self.assertEqual(response.status_code, 400)
        self.source.write_bytes(publication())
        self.app.config['UPLOAD_FILE_BYTES'] = 1
        result = self.wait(self.start())
        self.assertEqual(result['state'], 'error')
        self.assertIsNone(store.get_book('NewIssue'))

    def test_unconfigured_instance_has_no_source_directories(self):
        app = create_app()
        self.addCleanup(app.extensions['jobs'].pool.shutdown, wait=True)
        client = app.test_client()
        client.post('/api/login', json={'password': (self.root / 'access-code.txt').read_text().strip()})
        self.assertEqual(client.get('/api/local-library').json, {'enabled': False, 'files': []})

    def batch(self, ids):
        return self.client.post('/api/local-library/import', json={'fileIds': ids}, headers=self.headers)

    def test_batch_continues_after_errors_skips_duplicates_and_reports_results(self):
        self.assertEqual(self.wait(self.start())['state'], 'done')
        (self.sources / 'Broken.epub').write_bytes(b'not an epub')
        (self.sources / 'Other.epub').write_bytes(publication('Another article'))
        files = self.files()
        result = self.wait(self.batch([f['id'] for f in files]))
        self.assertEqual(result['state'], 'done', result)
        summary = result['result']
        self.assertEqual((summary['total'], summary['completed'], summary['added'], summary['skipped'], summary['failed']), (3, 3, 1, 1, 1))
        statuses = {row['name']: row['status'] for row in summary['items']}
        self.assertEqual(statuses, {'Broken.epub': 'failed', 'NewIssue.epub': 'skipped', 'Other.epub': 'added'})
        self.assertEqual(result['importProgress'], summary)
        self.assertEqual(store.get_book('Other')['path'], str((self.sources / 'Other.epub').resolve()))
        self.assertFalse((self.root / 'books/Other.epub').exists())
        self.assertEqual(self.client.get('/api/upload-quota').json['usedBytes'], 0)

    def test_batch_request_validation_deduplicates_ids(self):
        key = self.files()[0]['id']
        for invalid in ([], [key] * 201, 'not-a-list', [123], ['../Outside.epub'], ['0' * 64]):
            self.assertEqual(self.batch(invalid).status_code, 400)
        result = self.wait(self.batch([key, key]))
        self.assertEqual(result['result']['total'], 1)
        self.assertEqual(result['result']['added'], 1)

    def test_batch_keeps_localhost_and_csrf_guards(self):
        key = self.files()[0]['id']
        self.assertEqual(self.client.post('/api/local-library/import', json={'fileIds': [key]}).status_code, 403)
        self.assertEqual(self.batch([key]).status_code, 202)
        remote = self.client.post('/api/local-library/import', json={'fileIds': [key]},
            headers=dict(self.headers, **{'X-Forwarded-Proto': 'https'}))
        self.assertEqual(remote.status_code, 403)


if __name__ == '__main__':
    unittest.main()
