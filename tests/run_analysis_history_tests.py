"""Persistent article explanation history, using only temporary data/mock models."""
import copy
import json
from concurrent.futures import ThreadPoolExecutor
import unittest
from unittest.mock import patch

from run_web_tests import WebTests, config, store, llm
from kandu import core_sentence
from webapp import analysis_history as history


class AnalysisHistoryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        WebTests.setUpClass()

    @classmethod
    def tearDownClass(cls):
        WebTests.tearDownClass()

    def setUp(self):
        self.api = WebTests('test_sentence_analysis_uses_existing_cache')
        self.api.setUp()
        self.article = copy.deepcopy(WebTests.article)
        self.cfg = config.load_settings()['llms'][0]
        self.context = core_sentence.context(self.article, 0, self.article['paragraphs'][0])
        self.result = dict(context='评价回答的态度。', translation='这个回答很坦率。',
            grammarComponents=[dict(text='The reply', label='主语')], vocab=[], grammarPoints=[])
        self.base = '/api/books/sample/articles/0/analysis-history'
        for path in store._cache_dir('sample').glob('analysis_*.json'):
            path.unlink()
        for path in store._cache_dir('sample').glob('sentence_history_*.json'):
            path.unlink()

    def generate(self, **extra):
        return self.api.wait_job(self.api.post('/books/sample/articles/0/analyze',
            dict(sentence=self.context['sentence'], paragraph=0, start=0, **extra)))

    def rows(self):
        response = self.api.client.get(self.base)
        self.assertEqual(response.status_code, 200)
        return response.json['records']

    def test_normal_and_deep_results_survive_cache_replacement_restart_and_model_removal(self):
        with patch.object(llm, 'chat', return_value=json.dumps(self.result)) as chat:
            self.assertEqual(self.generate()['state'], 'done')
            deep = dict(self.result, translation='深度复核的译文。')
            chat.return_value = json.dumps(deep)
            self.assertEqual(self.generate(deep=True)['state'], 'done')
            self.assertEqual(chat.call_count, 2)
        rows = self.rows()
        self.assertEqual(len(rows), 2)
        self.assertEqual({r['mode'] for r in rows}, {'normal', 'deep'})
        self.assertNotIn('result', rows[0])
        self.assertNotIn('paragraphText', rows[0])
        self.assertNotIn(self.cfg['apiKey'], json.dumps(rows))
        translations = {self.api.client.get(self.base+'/'+r['id']).json['result']['translation'] for r in rows}
        self.assertEqual(translations, {self.result['translation'], deep['translation']})
        with patch.object(config, 'load_settings', return_value=dict(config.load_settings(), llms=[])):
            self.assertEqual(len(self.rows()), 2)
        # Persistence is a file, independent of ephemeral Jobs or memory state.
        from webapp.server import create_app
        app = create_app()
        try:
            client = app.test_client()
            self.assertEqual(client.post('/api/login', json=dict(password=WebTests.authcode)).status_code, 200)
            self.assertEqual(len(client.get(self.base).json['records']), 2)
        finally:
            app.extensions['jobs'].pool.shutdown(wait=True)

    def test_cache_reopen_does_not_duplicate_and_failed_review_keeps_both_successes(self):
        with patch.object(llm, 'chat', return_value=json.dumps(self.result)) as chat:
            self.generate()
            self.generate()
            self.assertEqual(chat.call_count, 1)
            self.assertEqual(len(self.rows()), 1)
            self.generate(deep=True)
        with patch.object(llm, 'chat', side_effect=llm.LlmError('mock failure')):
            self.assertEqual(self.generate(force=True)['state'], 'error')
        self.assertEqual(len(self.rows()), 2)

    def test_recovers_old_current_and_legacy_cache_without_model_calls_or_changing_cache(self):
        sentence = self.context['sentence']
        identity = core_sentence.identity(self.context, self.cfg)
        store.save_analysis('sample', sentence, 0, self.result, identity)
        second = self.article['paragraphs'][1]
        store.save_analysis('sample', second, 0, dict(self.result, translation='旧版讲解'))
        folder = store._cache_dir('sample')
        originals = {p:p.read_bytes() for p in folder.glob('analysis_*.json')}
        rows = self.rows()
        self.assertEqual({r['sentence'] for r in rows}, {sentence, second})
        self.assertTrue(all(r['imported'] for r in rows))
        self.assertEqual(len(self.rows()), 2)
        self.assertEqual({p:p.read_bytes() for p in originals}, originals)
        self.assertEqual(len(list(folder.glob('analysis_*.json'))), 2)

    def test_review_preserves_old_cached_answer_even_if_history_was_never_opened(self):
        store.save_analysis('sample', self.context['sentence'], 0, self.result,
            core_sentence.identity(self.context, self.cfg))
        with patch.object(llm, 'chat', return_value=json.dumps(dict(self.result, translation='复核结果'))):
            self.assertEqual(self.generate(deep=True)['state'], 'done')
        self.assertEqual(len(self.rows()), 2)

    def test_same_sentence_in_different_paragraphs_and_articles_is_not_merged(self):
        article = dict(self.article, paragraphs=[self.context['sentence']]*2)
        for paragraph in [0, 1]:
            history.save(WebTests.meta, article, core_sentence.context(article, paragraph, self.context['sentence']), self.result, self.cfg)
        other = dict(article, index=1)
        history.save(WebTests.meta, other, core_sentence.context(other, 0, self.context['sentence']), self.result, self.cfg)
        self.assertEqual(len(history.listing(WebTests.meta, article)), 2)
        self.assertEqual(len(history.listing(WebTests.meta, other)), 1)
        changed = dict(article, paragraphs=['Different article text.'])
        self.assertEqual(history.listing(WebTests.meta, changed), [])

    def test_concurrent_different_models_and_partial_results(self):
        def save(i):
            history.save(WebTests.meta, self.article, self.context, self.result, dict(self.cfg, name=f'Model {i}'))
        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(save, range(20)))
        self.assertEqual(len(self.rows()), 20)
        for invalid in [dict(self.result, partial=True), dict(self.result, translation=''), {}]:
            history.save(WebTests.meta, self.article, self.context, invalid, self.cfg)
        self.assertEqual(len(self.rows()), 20)

    def test_authenticated_article_scoped_read_only_endpoints(self):
        client = WebTests.app.test_client()
        self.assertEqual(client.get(self.base).status_code, 401)
        self.assertEqual(client.get(self.base+'/unknown').status_code, 401)
        self.assertEqual(self.api.client.get('/api/books/sample/articles/999/analysis-history').status_code, 404)
        self.assertEqual(self.api.client.get(self.base+'/unknown').status_code, 404)
        self.assertEqual(self.rows(), [])
        history.save(WebTests.meta, self.article, self.context, self.result, self.cfg)
        row = self.rows()[0]
        self.assertEqual(self.api.client.get(self.base+'/'+row['id']).status_code, 200)
        self.assertEqual(self.api.client.get('/api/books/other/articles/0/analysis-history/'+row['id']).status_code, 404)


if __name__ == '__main__':
    unittest.main(defaultTest='AnalysisHistoryTests', verbosity=2)
