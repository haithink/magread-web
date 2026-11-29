"""Printed TOC fallback and scoped migration; synthetic PDFs and no model calls."""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from kandu import core_pdf as pdf, core_parsers as store


TITLES = ['A complete first article', 'Another article sharing a page',
          'The third feature about science', 'An ordinary fourth article', 'The final story about technology']


def body(page, point, marker):
    page.insert_text(point, marker + '\n' + '\n'.join([
        'Several ordinary words explain this topic.',
        'More context follows in this body column.',
        'The reader can continue with these details.',
        'This paragraph has enough words to classify.',
    ]), fontname='helv', fontsize=10)


def make_pdf(path, *, contents=True, folios=True, outline=False, wrap=False):
    with pymupdf.open() as doc:
        for i in range(10):
            page = doc.new_page(width=600, height=800)
            if folios and 2 <= i <= 8:
                page.insert_text((30, 765), str(i - 1), fontsize=10)
            if i == 0:
                page.insert_text((30, 80), 'A synthetic monthly magazine', fontsize=28)
            elif i == 2 and contents:
                page.insert_text((30, 50), 'Contents', fontsize=18)
                for index, title in enumerate(TITLES):
                    y = 110 + index * 42
                    if wrap and index == 1:
                        page.insert_text((90, y - 14), 'Another article sharing', fontsize=10)
                        title = 'a page'
                    page.insert_text((30, y), 'Features', fontname='hebo', fontsize=10)
                    page.insert_text((90, y), title, fontsize=10)
                    page.insert_text((450, y), str(index + 3), fontsize=10)
                page.insert_text((490, 110), 'Contributor sidebar', fontsize=9)
            elif i == 4:
                page.insert_text((30, 60), 'A different headline', fontsize=24)
                body(page, (30, 120), 'FIRST ARTICLE BODY MARKER')
            elif i == 5:
                body(page, (30, 90), 'FIRST ARTICLE LEFT CONTINUATION')
                body(page, (320, 90), 'FIRST ARTICLE RIGHT CONTINUATION')
                page.insert_text((320, 310), 'Another headline', fontsize=18)
                body(page, (320, 350), 'SECOND ARTICLE BODY MARKER')
            elif 6 <= i <= 8:
                page.insert_text((30, 70), 'Independent feature headline', fontsize=22)
                body(page, (30, 120), f'FEATURE NUMBER {i - 4}')
            elif i == 9:
                page.insert_text((30, 100), 'UNRELATED ADVERTISEMENT CONTENT', fontname='cour', fontsize=20)
        if outline:
            doc.set_toc([[1, 'Author supplied article one', 5], [1, 'Author supplied article two', 7]])
        doc.save(path)


class PdfContentsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='kandu-pdf-contents-')
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.env = patch.dict(os.environ, {'KANDU_DATA_DIR': str(self.folder / 'data')})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.path = self.folder / 'magazine.pdf'
        make_pdf(self.path)
        self.meta = dict(id='synthetic-monthly', fileName='magazine.pdf', path=str(self.path),
                         ext='pdf', size=self.path.stat().st_size)

    def old_cache(self):
        with patch.object(pdf, '_printed_starts', return_value=[]):
            old = pdf.parse(self.path)
        payload = dict(bookSize=self.meta['size'], format='pdf', pdfParserVersion=pdf.PARSER_VERSION,
                       pdfParagraphVersion=pdf.PARAGRAPH_VERSION, articles=old)
        store._atomic_json_write(store._cache_dir(self.meta['id']) / 'content.json', payload)
        return payload

    def test_printed_titles_folios_and_shared_column_boundaries(self):
        articles = pdf.parse(self.path)
        self.assertEqual([a['title'] for a in articles], TITLES)
        self.assertEqual([a['pageStart'] for a in articles], [5, 6, 7, 8, 9])
        self.assertEqual([a['pdfSplitMethod'] for a in articles], ['printed_contents'] * 5)
        first, second = (' '.join(a['paragraphs']) for a in articles[:2])
        self.assertIn('FIRST ARTICLE LEFT CONTINUATION', first)
        self.assertIn('FIRST ARTICLE RIGHT CONTINUATION', first)
        self.assertNotIn('SECOND ARTICLE BODY MARKER', first)
        self.assertIn('SECOND ARTICLE BODY MARKER', second)
        self.assertNotIn('FIRST ARTICLE', second)
        self.assertEqual(articles[0]['pageEnd'], 6)
        all_text = ' '.join(p for a in articles for p in a['paragraphs'])
        self.assertNotIn('UNRELATED ADVERTISEMENT', all_text)
        self.assertNotIn('Contributor sidebar', all_text)
        self.assertNotIn('Contents', all_text)

    def test_multiline_title(self):
        path = self.folder / 'wrapped.pdf'
        make_pdf(path, wrap=True)
        self.assertEqual(pdf.parse(path)[1]['title'], TITLES[1])

    def test_uncertain_folios_or_missing_contents_keep_document_fallback(self):
        for option in (dict(folios=False), dict(contents=False)):
            path = self.folder / ('fallback-' + next(iter(option)) + '.pdf')
            make_pdf(path, **option)
            articles = pdf.parse(path)
            self.assertEqual(len(articles), 1)
            self.assertEqual(articles[0]['pdfSplitMethod'], 'document')

    def test_outline_has_priority(self):
        path = self.folder / 'outline.pdf'
        make_pdf(path, outline=True)
        articles = pdf.parse(path)
        self.assertEqual([a['title'] for a in articles], ['Author supplied article one', 'Author supplied article two'])
        self.assertTrue(all(a['pdfSplitMethod'] == 'outline' for a in articles))

    def test_linked_contents_have_priority(self):
        path = self.folder / 'linked.pdf'
        with pymupdf.open(self.path) as doc:
            page = doc[2]
            for index in (0, 2, 3):
                page.insert_link({'kind': pymupdf.LINK_GOTO, 'from': page.search_for(TITLES[index])[0],
                                  'page': 4 + index, 'to': pymupdf.Point(0, 0)})
            doc.save(path)
        articles = pdf.parse(path)
        self.assertEqual(len(articles), 3)
        self.assertTrue(all(a['pdfSplitMethod'] == 'linked_contents' for a in articles))

    def test_fallback_cache_upgrades_once_backing_up_and_relocating_progress(self):
        old = self.old_cache()
        article = old['articles'][0]
        paragraph = next(i for i, p in enumerate(article['paragraphs']) if 'SECOND ARTICLE BODY MARKER' in p)
        history = {'0': dict(paragraphIndex=paragraph, paragraphOffset=4, lastReadAt=12345, progress=.7)}
        store._atomic_json_write(store._reading_history_file(self.meta['id']), history)
        store._atomic_json_write(store._article_states_file(self.meta['id']), {'0': 'read'})
        folder = store._cache_dir(self.meta['id'])
        for name in ('digest.json', 'vocab_0_cet4.json', 'analysis_old.json'):
            store._atomic_json_write(folder / name, {'original': name})
        original_source = self.path.read_bytes()
        upgraded = store.ensure_content(self.meta)
        self.assertEqual(len(upgraded['articles']), 5)
        backup = folder / 'before_pdf_contents_v1'
        self.assertEqual(store._json_read(backup / 'content.json'), old)
        self.assertEqual(store._json_read(backup / 'reading_history.json'), history)
        self.assertEqual(store._json_read(backup / 'article_states.json'), {'0': 'read'})
        for name in ('digest.json', 'vocab_0_cet4.json', 'analysis_old.json'):
            self.assertTrue((backup / name).exists())
            self.assertFalse((folder / name).exists())
        self.assertEqual(store.load_article_states(self.meta['id']), {})
        moved = store.load_reading_history(self.meta['id'])
        self.assertEqual(set(moved), {'1'})
        self.assertEqual(moved['1']['lastReadAt'], 12345)
        self.assertEqual(moved['1']['paragraphOffset'], 4)
        self.assertFalse(moved['1']['atEnd'])
        self.assertEqual(self.path.read_bytes(), original_source)
        with patch.object(store, 'pdf_parse', side_effect=AssertionError('Already upgraded')):
            self.assertEqual(store.ensure_content(self.meta), upgraded)

    def test_unrecognized_fallback_preserves_existing_generated_work(self):
        path = self.folder / 'no-contents.pdf'
        make_pdf(path, contents=False)
        self.path = path
        self.meta.update(path=str(path), size=path.stat().st_size)
        self.old_cache()
        folder = store._cache_dir(self.meta['id'])
        store._atomic_json_write(folder / 'digest.json', {'keep': 'existing summary'})
        result = store.ensure_content(self.meta)
        self.assertEqual(len(result['articles']), 1)
        self.assertEqual(store._json_read(folder / 'digest.json'), {'keep': 'existing summary'})
        self.assertFalse((folder / 'before_pdf_contents_v1').exists())
        with patch.object(store, 'pdf_parse', side_effect=AssertionError('Already checked')):
            store.ensure_content(self.meta)

    def test_existing_split_caches_are_not_invalidated(self):
        result = pdf.parse(self.path)
        payload = dict(format='pdf', bookSize=self.meta['size'], pdfParserVersion=pdf.PARSER_VERSION,
                       pdfParagraphVersion=pdf.PARAGRAPH_VERSION, articles=result)
        store._atomic_json_write(store._cache_dir(self.meta['id']) / 'content.json', payload)
        with patch.object(store, 'pdf_parse', side_effect=AssertionError('Existing split stays intact')):
            self.assertEqual(store.ensure_content(self.meta)['articles'], result)

    def test_interrupted_backup_is_safe_to_retry(self):
        self.old_cache()
        def fail(source, target):
            Path(target).write_bytes(b'{partial')
            raise OSError('Interrupted backup')
        with patch('shutil.copy2', side_effect=fail):
            with self.assertRaises(OSError):
                store.ensure_content(self.meta)
        backup = store._cache_dir(self.meta['id']) / 'before_pdf_contents_v1'
        self.assertFalse((backup / 'content.json').exists())
        self.assertFalse(list(backup.glob('*.tmp')))
        self.assertEqual(len(store.ensure_content(self.meta)['articles']), 5)


if __name__ == '__main__':
    unittest.main()
