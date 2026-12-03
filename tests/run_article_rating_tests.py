"""Article ratings use isolated data and never call a real model."""
import unittest

from run_web_tests import WebTests, config, store
from run_article_duplicate_tests import publication
from webapp import article_ratings


class RatingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        WebTests.setUpClass()
        cls.app, cls.authcode = WebTests.app, WebTests.authcode
        cls.config_password = WebTests.config_password

    @classmethod
    def tearDownClass(cls):
        WebTests.tearDownClass()

    post = WebTests.post

    def setUp(self):
        WebTests.setUp(self)
        article_ratings.path('sample').unlink(missing_ok=True)

    def test_save_update_reload_and_independent_article_ratings(self):
        endpoint = '/books/sample/articles/0/rating'
        self.assertIsNone(self.client.get('/api/books/sample/articles/0').json['rating'])
        self.assertIsNone(self.client.get('/api/books/sample').json['articles'][0]['rating'])
        for rating in [1, 5, 3]:
            response = self.post(endpoint, dict(rating=rating))
            self.assertEqual(response.status_code, 200, response.json)
            self.assertEqual(response.json, dict(rating=rating))
            self.assertEqual(article_ratings.load('sample'), {'0': rating})
            self.assertEqual(self.client.get('/api/books/sample/articles/0').json['rating'], rating)
            self.assertEqual(self.client.get('/api/books/sample').json['articles'][0]['rating'], rating)
        other, _ = publication('other-rating', 'Other-rating.epub', ['Another article'])
        store.save_library([WebTests.meta, other])
        try:
            self.assertEqual(self.post('/books/other-rating/articles/0/rating', dict(rating=2)).status_code, 200)
            self.assertEqual(article_ratings.load('sample'), {'0': 3})
        finally:
            store.save_library([WebTests.meta])

    def test_strict_range_and_article_validation(self):
        endpoint = '/books/sample/articles/0/rating'
        self.post(endpoint, dict(rating=4))
        for invalid in [None, 0, -1, 6, True, False, 1.5, 3.0, '5', [], {}]:
            with self.subTest(invalid=invalid):
                self.assertEqual(self.post(endpoint, dict(rating=invalid)).status_code, 400)
                self.assertEqual(article_ratings.load('sample'), {'0': 4})
        self.assertEqual(self.post(endpoint, {}).status_code, 400)
        self.assertEqual(self.post('/books/sample/articles/99/rating', dict(rating=5)).status_code, 404)
        self.assertEqual(self.post('/books/absent/articles/0/rating', dict(rating=5)).status_code, 404)

    def test_auth_and_csrf_are_required(self):
        endpoint = '/api/books/sample/articles/0/rating'
        self.assertEqual(self.app.test_client().post(endpoint, json=dict(rating=5)).status_code, 401)
        self.assertEqual(self.client.post(endpoint, json=dict(rating=5)).status_code, 403)
        self.assertEqual(self.client.post(endpoint, json=dict(rating=5),
            headers=dict(self.headers, Origin='https://evil.invalid')).status_code, 403)
        self.assertEqual(article_ratings.load('sample'), {})

    def test_rating_preserves_completion_progress_stats_and_generated_data(self):
        self.post('/books/sample/state', dict(articleIndex=0, state='read'))
        names = ['article_states/sample.json', 'reading_history/sample.json', 'reading-stats.json',
                 'cache/sample/content.json', 'cache/sample/digest.json']
        before = {name: (config.app_dir()/name).read_bytes() if (config.app_dir()/name).exists() else None
                  for name in names}
        self.assertEqual(self.post('/books/sample/articles/0/rating', dict(rating=5)).status_code, 200)
        for name, content in before.items():
            path = config.app_dir()/name
            self.assertEqual(path.read_bytes() if path.exists() else None, content, name)
        self.post('/books/sample/state', dict(articleIndex=0, state='unread'))
        self.assertEqual(self.client.get('/api/books/sample/articles/0').json['rating'], 5)

    def test_podcast_series_uses_episode_identity_not_directory_index(self):
        older, _ = publication('rating-episode-41', 'episode-41.epub', ['Episode 41'])
        newer, _ = publication('rating-episode-42', 'episode-42.epub', ['Episode 42'])
        for meta, number in [(older, 41), (newer, 42)]:
            meta.update(sourceType='podcast', sourceId='lex-fridman', episodeNumber=number)
        store.save_library([WebTests.meta, older, newer])
        try:
            self.assertEqual(self.post('/books/rating-episode-41/articles/0/rating', dict(rating=2)).status_code, 200)
            articles = self.client.get('/api/books/podcast-series-lex-fridman').json['articles']
            self.assertEqual([(a['bookId'], a['index'], a['articleIndex'], a['rating']) for a in articles],
                             [('rating-episode-42', 0, 0, None), ('rating-episode-41', 1, 0, 2)])
        finally:
            store.save_library([WebTests.meta])


if __name__ == '__main__':
    unittest.main(defaultTest='RatingTests', verbosity=2)
