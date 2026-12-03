"""Personal 1–5 star ratings, stored separately from generated reading data."""
from kandu import core_config as config, core_parsers as store


def path(book_id):
    return config.app_dir() / 'article_ratings' / (store.sanitize_id(book_id) + '.json')


def load(book_id):
    value = store._json_read(path(book_id)) or {}
    return {key: rating for key, rating in value.items()
            if type(rating) is int and 1 <= rating <= 5}


def save(book_id, index, rating):
    if type(rating) is not int or not 1 <= rating <= 5:
        raise ValueError('请选择 1 至 5 星的评分')
    value = load(book_id)
    value[str(index)] = rating
    store._atomic_json_write(path(book_id), value)
    return rating
