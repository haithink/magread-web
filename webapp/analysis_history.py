"""Article-scoped successful explanations, independent of the replaceable AI cache."""
import hashlib
import json
import re
import threading
import time

from kandu import core_parsers as store, core_sentence, core_gen as gen

_LOCK = threading.RLock()


def _path(meta, article):
    return store._cache_dir(meta['id']) / f"sentence_history_{article['index']}.json"


def _read(meta, article):
    value = store._json_read(_path(meta, article)) or {}
    return value.get('records', [])


def _complete(result):
    return isinstance(result, dict) and not result.get('partial') and not gen._analysis_partial(result)


def _record(article, context, result, cfg, created_at=None, source_key=''):
    paragraph = context['paragraphIndex']
    row = dict(sentence=context['sentence'], paragraph=paragraph,
        start=context['paragraphOffset'] + context['selectedStart'],
        paragraphText=article['paragraphs'][paragraph],
        mode='deep' if result.get('generationStats', {}).get('reviewMode') == 'deep' else 'normal',
        model=dict(name=str(cfg.get('name', ''))[:80], model=str(result.get('generationStats', {}).get('model') or cfg.get('model', ''))[:200]),
        result=result)
    row['id'] = hashlib.sha256(json.dumps(row, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    row['createdAt'] = created_at if created_at is not None else int(time.time() * 1000)
    if source_key:
        row['sourceKey'] = source_key
        row['imported'] = True
    return row


def save(meta, article, context, result, cfg):
    """Keep every successful version; a cache hit does not create another entry."""
    if not _complete(result):
        return
    row = _record(article, context, result, cfg)
    row['sourceKey'] = store.analysis_key(meta['id'], article['index'], context['sentence'], core_sentence.identity(context, cfg))
    with _LOCK:
        records = _read(meta, article)
        if any(r['id'] == row['id'] for r in records):
            return
        records.append(row)
        store._atomic_json_write(_path(meta, article), dict(version=1, records=records))


def preserve_cache(meta, article, context, cfg):
    """Archive the previous answer before a successful review can replace it."""
    identity = core_sentence.identity(context, cfg)
    key = store.analysis_key(meta['id'], article['index'], context['sentence'], identity)
    path = store._cache_dir(meta['id']) / f'analysis_{key}.json'
    if not path.is_file():
        return
    result = store.load_analysis(meta['id'], context['sentence'], article['index'], identity)
    if not _complete(result):
        return
    row = _record(article, context, result, cfg, int(path.stat().st_mtime * 1000), key)
    with _LOCK:
        records = _read(meta, article)
        if not any(r['id'] == row['id'] for r in records):
            records.append(row)
            store._atomic_json_write(_path(meta, article), dict(version=1, records=records))


def recover(meta, article, configs):
    """Recover identifiable old sentence caches without a model call or rewriting them.

    Old files contain no sentence text, so only current-context/current-config and
    legacy sentence-only keys can be matched. An already overwritten answer cannot
    be reconstructed. Existing histories remain usable after models are removed.
    """
    with _LOCK:
        records = _read(meta, article)
        folder = store._cache_dir(meta['id'])
        available = {p.stem[9:] for p in folder.glob('analysis_*.json')
            if re.fullmatch(r'analysis_[a-f0-9]{40}', p.stem)}
        available -= {r.get('sourceKey') for r in records}
        if not available:
            return
        known = {r['id'] for r in records}
        changed = False
        for paragraph, text in enumerate(article['paragraphs']):
            # The browser can select a whole paragraph or an individual sentence.
            choices = {(text.strip(), len(text)-len(text.lstrip()))}
            for begin, end, sentence in gen.split_sentences(text):
                choices.add((sentence, text.find(sentence, begin, end)))
            for sentence, start in sorted(choices, key=lambda item: item[1]):
                if not sentence or len(sentence) > 5000 or start < 0:
                    continue
                context = core_sentence.context(article, paragraph, sentence, start)
                candidates = [('', {})] + [(core_sentence.identity(context, cfg), cfg) for cfg in configs]
                for identity, cfg in candidates:
                    key = store.analysis_key(meta['id'], article['index'], sentence, identity)
                    if key not in available:
                        continue
                    result = store.load_analysis(meta['id'], sentence, article['index'], identity)
                    if not _complete(result):
                        continue
                    path = folder / f'analysis_{key}.json'
                    row = _record(article, context, result, cfg, int(path.stat().st_mtime * 1000), key)
                    if row['id'] not in known:
                        records.append(row)
                        known.add(row['id'])
                        changed = True
                    available.discard(key)
        if changed:
            store._atomic_json_write(_path(meta, article), dict(version=1, records=records))


def _located(records, article):
    """Do not show a different article's explanations after a content rebuild."""
    for row in records:
        paragraph, text = row['paragraph'], row['paragraphText']
        if not 0 <= paragraph < len(article['paragraphs']) or article['paragraphs'][paragraph] != text:
            matches = [i for i, value in enumerate(article['paragraphs']) if value == text]
            if len(matches) != 1:
                continue
            paragraph = matches[0]
        yield dict(row, paragraph=paragraph)


def listing(meta, article):
    with _LOCK:
        rows = _located(_read(meta, article), article)
        return sorted(({k: v for k, v in row.items() if k not in ('result', 'paragraphText', 'sourceKey')}
            for row in rows), key=lambda row: (row['createdAt'], row['id']), reverse=True)


def detail(meta, article, record_id):
    with _LOCK:
        return next((dict(id=row['id'], result=row['result'])
            for row in _located(_read(meta, article), article) if row['id'] == record_id), None)
