"""BBC source contracts and imports in a temporary library; no network or paid LLM."""
import json
import unittest
from unittest.mock import patch

from run_web_tests import WebTests as _WebTests, config, store, llm
from run_podcast_tests import fake_model
from webapp import podcasts, bbc_english, podcast_covers, podcast_library


def catalog_html(count=55):
    return ''.join(f'<a href="/learningenglish/english/features/6-minute-english_2026/ep-{261203-i}">'
        '</a><h2><a href="/learningenglish/english/features/6-minute-english_2026/ep-'
        f'{261203-i}">A BBC conversation {i}</a></h2>' for i in range(count))


def episode_html(transcript=True):
    turns = ''.join('<strong>Neil</strong><br>Hello, this is a conversation about '
        '<strong>scientific evidence</strong> and how we understand the world. '
        'We compare different explanations and discuss what researchers have found. '
        '<br> <br><strong>Sam</strong><br>That is an interesting question. '
        'We should consider the evidence before we make a decision.<br> <br>' for _ in range(5))
    return ('<div class="widget-heading" id="heading-6-minute-english"><h3>6 Minute English</h3></div>'
        '<div class="widget-heading" id="heading-topic"><h3>A BBC conversation</h3></div>'
        '<div class="details"><h3>Episode 261203 / 03 Dec 2026</h3></div>'
        '<div class="text"><h3>Introduction</h3><p>UNWANTED INTRODUCTION</p>'
        '<h3>Vocabulary</h3><p>UNWANTED VOCABULARY</p>' +
        ('<p><strong>TRANSCRIPT</strong></p><p>Note: This is not a word-for-word transcript.</p>'
         f'<p>{turns}</p><p><a href="mailto:learningenglish@bbc.co.uk">UNWANTED EMAIL</a></p>'
         if transcript else '<p><a href="https://example.invalid/audio.mp3">Listen</a></p>') +
        '<h3>Next</h3><p>UNWANTED NEXT</p></div>'
        '<div class="details">Episode 251218 / 18 Dec 2025</div>')


class BbcTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        _WebTests.setUpClass()
        cls.app, cls.authcode = _WebTests.app, _WebTests.authcode
        cls.config_password = _WebTests.config_password

    @classmethod
    def tearDownClass(cls):
        _WebTests.tearDownClass()

    post, wait_job = _WebTests.post, _WebTests.wait_job

    def setUp(self):
        _WebTests.setUp(self)
        store.save_library([_WebTests.meta])
        self.spec = podcasts.source('bbc-6-minute-english')
        self.covers = patch.object(podcast_covers, '_official_image', side_effect=ValueError('Fixture offline'))
        self.covers.start()
        self.addCleanup(self.covers.stop)

    def test_latest_50_unique_links_and_titles_in_official_order(self):
        items = podcasts.catalog(self.spec, catalog_html(), 50)
        self.assertEqual(len(items), 50)
        self.assertEqual(items[0]['title'], 'A BBC conversation 0')
        self.assertEqual(items[-1]['title'], 'A BBC conversation 49')
        self.assertEqual(len({item['id'] for item in items}), 50)
        self.assertEqual(items, podcasts.catalog(self.spec, catalog_html(), 50))
        with self.assertRaises(ValueError):
            podcasts.catalog(self.spec, '<p>Not a catalog</p>', 50)

    def test_transcript_preserves_speakers_inline_vocabulary_and_only_current_episode(self):
        item = bbc_english.transcript({}, episode_html())
        self.assertEqual(item['title'], 'A BBC conversation')
        self.assertEqual(item['episodeNumber'], 261203)
        self.assertEqual(item['publishedAt'], '2026-12-03')
        self.assertEqual(len(item['paragraphs']), 10)
        self.assertTrue(item['paragraphs'][0].startswith('Neil: Hello'))
        self.assertTrue(item['paragraphs'][1].startswith('Sam: That'))
        self.assertIn('scientific evidence and how', item['paragraphs'][0])
        self.assertNotIn('UNWANTED', json.dumps(item))
        self.assertIn('not a word-for-word', item['transcriptNote'])

    def test_multiple_paragraphs_and_heading_marker(self):
        html = episode_html().replace('<p><strong>TRANSCRIPT</strong></p>', '<h3>Transcript:</h3>')
        html = html.replace('<br> <br><strong>Sam', '</p><p><strong>Sam')
        self.assertEqual(len(bbc_english.transcript({}, html)['paragraphs']), 10)

    def test_use_displayed_date_instead_of_typo_in_bbc_url(self):
        item = bbc_english.transcript(dict(sourceUrl=self.spec['url']+'_2026/ep-261122'),
            episode_html().replace('261203 / 03 Dec 2026', '261112 / 12 Nov 2026'))
        self.assertEqual(item['episodeNumber'], 261112)
        self.assertEqual(item['publishedAt'], '2026-11-12')

    def test_missing_transcript_skip_but_invalid_or_incomplete_pages_fail(self):
        with self.assertRaises(bbc_english.TranscriptUnavailable):
            bbc_english.transcript({}, episode_html(False))
        for html in ['<p>Robot check</p>', episode_html().replace('scientific evidence', '')[:650]]:
            with self.assertRaises(ValueError) as error:
                bbc_english.transcript({}, html)
            self.assertNotIsInstance(error.exception, bbc_english.TranscriptUnavailable)

    def test_only_official_episode_urls_and_unique_selection(self):
        valid = podcasts.catalog(self.spec, catalog_html(1), 1)[0]['sourceUrl']
        self.assertEqual(podcasts.validate_selection(self.spec, [valid]), [valid])
        for value in [valid.replace('https:', 'http:'), valid+'?q=1', valid+'#part',
                valid.replace('www.bbc.co.uk', '127.0.0.1'), valid.replace('/ep-', '/download-'),
                'https://www.bbc.co.uk/other-page', 'https://www.bbc.co.uk@evil.invalid/x']:
            with self.subTest(value=value), self.assertRaises(ValueError):
                podcasts.validate_selection(self.spec, [value])
        with self.assertRaises(ValueError):
            podcasts.validate_selection(self.spec, [valid, valid])

    def test_api_import_skip_no_transcript_summary_epub_and_repeat_without_vocab(self):
        def fetch(spec, url, control):
            control.check()
            return catalog_html(2) if url == spec['url'] else episode_html(not url.endswith('261202'))
        with patch.object(podcasts, 'fetch_html', side_effect=fetch) as network, \
                patch.object(llm, 'conversation', side_effect=fake_model) as model, \
                patch('kandu.core_gen.generate_vocab', side_effect=AssertionError('No auto vocabulary')):
            result = self.wait_job(self.post('/podcast-sources/bbc-6-minute-english/import', dict(limit=2)))
            self.assertEqual(result['state'], 'done', result)
            report = result['result']
            self.assertEqual((report['imported'], report['summaries'], report['skipped'], report['failed']), (1,1,1,0))
            self.assertIn('无文字稿跳过 1 期', report['status'])
            meta = store.get_book(report['books'][0])
            content = store.ensure_content(meta)
            self.assertEqual(len(content['articles']), 1)
            self.assertEqual(len(content['articles'][0]['paragraphs']), 10)
            self.assertEqual(meta['sourceId'], self.spec['id'])
            self.assertEqual(meta['transcriptType'], 'official')
            info = store._json_read(store._cache_dir(meta['id'])/'podcast-source.json')
            self.assertIn('not a word-for-word', info['transcriptNote'])
            series = self.client.get('/api/books/'+podcast_library.PREFIX+self.spec['id']).json
            self.assertEqual(len(series['articles']), 1)
            self.assertEqual(series['articles'][0]['titleZh'], '关于科学的对话')
            again = self.wait_job(self.post('/podcast-sources/bbc-6-minute-english/import', dict(limit=2)))['result']
            self.assertEqual((again['imported'],again['existing'],again['skipped']), (0,1,1))
            self.assertEqual(model.call_count, 1)
            self.assertEqual(network.call_count, 5)  # catalog twice, skip twice, full transcript once
            source = next(s for s in self.client.get('/api/podcast-sources').json['sources'] if s['id']==self.spec['id'])
            self.assertTrue(source['htmlTranscript'])
            self.assertFalse(source['transcription'])


if __name__ == '__main__':
    unittest.main(defaultTest='BbcTests', verbosity=2)
