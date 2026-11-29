"""按 PDF 书签、链接或经页码校验的纸面目录切分文章。"""
import re
from collections import Counter
from pathlib import Path

import pymupdf

PARSER_VERSION = 2
PARAGRAPH_VERSION = 1
CONTENTS_VERSION = 1
_NAV = re.compile(r"^\|?\s*(?:(?:Next|Previous|Section menu|Main menu)\s*\|\s*)+(?:Next|Previous|Section menu|Main menu)?\s*\|?$", re.I)
_WATERMARK = re.compile(r"zlibrary|this (?:article|file) was downloaded by|中商海外高资", re.I)


def _text(value):
    return " ".join(value.replace("\u00ad", "").split())


def _continues(previous, current):
    """Only join body text spilling across consecutive pages, never article boundaries."""
    if not previous or current['page'] != previous['page'] + 1:
        return False
    a, b = previous, current
    # A complete sentence, heading, list, indent or short last line is evidence
    # for a real paragraph break. Prefer leaving an ambiguous break intact.
    if re.search(r'[.!?…:][\s\)\]”’"\']*$', a['text']):
        return False
    if re.match(r'(?:[•●▪*]|\d+[.)])\s', b['text']):
        return False
    return (a['bottom'] >= a['height'] * .80 and b['top'] <= b['height'] * .20
            and a['lines'] >= 2 and abs(a['size'] - b['size']) <= .5 and a['font'] == b['font']
            and abs(a['left'] - b['left']) <= max(3, a['size'] * .3)
            and a['lastWidth'] >= a['width'] * .80)


def _layout(page, block, text):
    lines = block['lines']
    first = lines[0]
    return dict(text=text, page=page.number, height=page.rect.height,
                top=block['bbox'][1], bottom=block['bbox'][3], left=first['bbox'][0],
                width=block['bbox'][2] - block['bbox'][0], lines=len(lines),
                size=first['spans'][0]['size'],
                font=first['spans'][0]['font'],
                lastWidth=lines[-1]['bbox'][2] - lines[-1]['bbox'][0])


def _outline_starts(doc):
    toc = doc.get_toc(simple=False)
    starts = []
    for i, item in enumerate(toc):
        level, title, page = item[:3]
        # 刊名和栏目是父节点，只有叶节点代表文章。
        if i + 1 < len(toc) and toc[i + 1][0] > level:
            continue
        dest = item[3] if len(item) > 3 else {}
        if not title.strip() or not 1 <= page <= len(doc) or dest.get("kind") != pymupdf.LINK_GOTO:
            continue
        point = dest.get("to")
        y = max(0, min(float(point.y), doc[page - 1].rect.height)) if point is not None else 0
        starts.append({"title": _text(title), "page": page - 1, "y": y})
    return _unique_starts(starts)


def _unique_starts(starts):
    # 同一锚点的目录别名不重复创建文章；同页不同位置仍是独立文章。
    unique = {}
    for start in starts:
        unique.setdefault((start["page"], round(start["y"], 1)), start)
    return sorted(unique.values(), key=lambda s: (s["page"], s["y"]))


def _linked_starts(doc):
    """无书签时，尝试封面后的可点击目录；忽略逐页的前后翻页导航。"""
    starts = []
    for page in list(doc.pages(0, min(12, len(doc)))):
        blocks = page.get_text("blocks")
        links = [link for link in page.get_links() if link.get("kind") == pymupdf.LINK_GOTO
                 and 0 <= link.get("page", -1) < len(doc) and link["page"] > page.number]
        candidates = []
        for link in links:
            rect = link["from"]
            label = _text(page.get_textbox(rect))
            if len(label) < 8 or not re.search(r"[A-Za-z]{3}", label) or _NAV.fullmatch(label):
                continue
            # 目录中的换行标题可能覆盖多个链接矩形，取所在文本块。
            block = next((b for b in blocks if b[6] == 0 and pymupdf.Rect(b[:4]).contains(rect)), None)
            if block and len(_text(block[4])) <= 250:
                label = _text(block[4])
            point = link.get("to")
            candidates.append({"title": label, "page": link["page"], "y": max(0, point.y) if point else 0})
        # 真实目录应同时指向几篇不同文章，文章中的推荐链接不作为目录。
        if len({c["page"] for c in candidates}) >= 3 and re.search(
                r"\b(?:contents|articles|in this issue)\b", page.get_text(), re.I):
            starts.extend(candidates)
    return _unique_starts(starts)


def _page_lines(page):
    data = page.get_text('dict', flags=pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES)
    return [line for block in data['blocks'] if block['type'] == 0 for line in block['lines']]


def _printed_starts(doc):
    """Read aligned title/folio rows, then verify their offset against page footers.

    A printed contents page is evidence, unlike guessing articles from every
    large heading. Require several increasing entries and a well-supported
    page-number offset before accepting this fallback.
    """
    entries = []
    for page in doc.pages(0, min(16, len(doc))):
        lines = _page_lines(page)
        headings = [line for line in lines if re.fullmatch(
            r'(?:table of )?contents', _text(''.join(s['text'] for s in line['spans'])), re.I)
            and line['bbox'][1] < page.rect.height * .35]
        if not headings:
            continue
        candidates = []
        number_lines = [line for line in lines if re.fullmatch(r'\d{1,4}',
                        _text(''.join(s['text'] for s in line['spans'])))]
        for line in lines:
            text = _text(''.join(s['text'] for s in line['spans']))
            if not re.fullmatch(r'\d{1,4}', text) or not 1 <= int(text) <= len(doc):
                continue
            box = line['bbox']
            if not page.rect.height * .08 < box[1] < page.rect.height * .90:
                continue
            nearby = [other for other in lines if other is not line
                      and other['bbox'][2] <= box[0] + 1
                      and abs(other['bbox'][3] - box[3]) <= max(3, (box[3] - box[1]) * .4)]
            nearby = [other for other in nearby if re.search(r'[A-Za-z]{3}',
                      ''.join(s['text'] for s in other['spans']))]
            if not nearby:
                continue
            # The title is nearest the number; a section label may sit to its left.
            title_line = max(nearby, key=lambda other: other['bbox'][2])
            title_lines = [title_line]
            while True:
                first = title_lines[0]
                previous = [other for other in lines if abs(other['bbox'][0] - first['bbox'][0]) <= 2
                            and 0 <= first['bbox'][1] - other['bbox'][3] <= 6
                            and re.search(r'[A-Za-z]{3}', ''.join(s['text'] for s in other['spans']))
                            and not any(abs(number['bbox'][3] - other['bbox'][3]) <= 3
                                        and number['bbox'][0] > other['bbox'][2] for number in number_lines)]
                if not previous:
                    break
                title_lines.insert(0, max(previous, key=lambda other: other['bbox'][3]))
            title = _text(' '.join(''.join(s['text'] for s in other['spans']) for other in title_lines)).strip(' .·')
            if 8 <= len(title) <= 250:
                candidates.append(dict(title=title, printed=int(text), toc=page.number, numberX=box[2]))
        # Aligned page-number columns exclude contributor sidebars and stray dates.
        columns = Counter(round(item['numberX'] / 6) for item in candidates)
        candidates = [item for item in candidates if columns[round(item['numberX'] / 6)] >= 4]
        if len(candidates) >= 5 and all(a['printed'] < b['printed'] for a, b in zip(candidates, candidates[1:])):
            entries.extend(candidates)
    if not entries:
        return []
    offsets = Counter()
    for page in doc:
        numbers = {int(word[4]) for word in page.get_text('words')
                   if word[1] > page.rect.height * .93 and re.fullmatch(r'\d{1,4}', word[4])}
        offsets.update(page.number - number for number in numbers)
    if not offsets:
        return []
    offset, votes = offsets.most_common(1)[0]
    if votes < max(3, min(12, len(doc) // 5)):
        return []
    starts = [dict(title=item['title'], page=item['printed'] + offset, y=0)
              for item in entries if item['toc'] < item['printed'] + offset < len(doc)]
    if len(starts) < 5 or len(starts) < len(entries) * .9:
        return []
    for start in starts:
        start.update(_column_start(doc[start['page']]))
    return _unique_starts(starts)


def _column_start(page):
    """A new article may begin halfway down a later column of a shared page."""
    blocks = page.get_text('dict', flags=pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES)['blocks']
    blocks = [b for b in blocks if b['type'] == 0 and b.get('lines')]
    body = [b for b in blocks if len(_text(' '.join(''.join(s['text'] for s in line['spans'])
             for line in b['lines'])).split()) >= 20
            and max(s['size'] for line in b['lines'] for s in line['spans']) < 15
            and page.rect.width * .18 < b['bbox'][2] - b['bbox'][0] < page.rect.width * .55]
    headings = [b for b in blocks if max(s['size'] for line in b['lines'] for s in line['spans']) >= 16
                and len(_text(' '.join(''.join(s['text'] for s in line['spans']) for line in b['lines']))) >= 6]
    for heading in sorted(headings, key=lambda b: b['bbox'][1]):
        x, y = heading['bbox'][:2]
        if x < page.rect.width * .30:
            return dict(x=0, y=0)
        preceding = [b for b in body if b['bbox'][2] < x + 8 and b['bbox'][1] <= y + 20]
        column = [b['bbox'][0] for b in body if abs(b['bbox'][0] - x) <= page.rect.width * .06]
        if preceding and column:
            return dict(x=min(column), y=y)
    return dict(x=0, y=0)


def _printed_position(block, start):
    # All columns left of a new heading belong to the preceding article, even
    # when their text sits below that heading. Later columns follow it entirely.
    x = start.get('x', 0)
    left, top = block['bbox'][:2]
    if left < x - 8:
        return -1
    if left > x + 30:
        return 1
    return -1 if top < start['y'] - 2 else 1


def _printed_fonts(doc, starts):
    counts = Counter()
    for start in starts:
        for line in _page_lines(doc[start['page']]):
            for span in line['spans']:
                counts[span['font']] += len(span['text'].strip())
    return {font for font, count in counts.items() if count >= 80}


def _printed_blocks(page, blocks, fonts, is_start):
    blocks = [b for b in blocks if b['type'] == 0 and b.get('lines')]
    # Advertisements often interrupt an article across two physical pages. Keep
    # unnumbered opener pages, but exclude an intervening page only when both
    # its footer and every known editorial typeface are absent.
    numbered = any(w[1] > page.rect.height * .93 and re.fullmatch(r'\d{1,4}', w[4])
                   for w in page.get_text('words'))
    if not is_start and not numbered and fonts and not any(
            s['font'] in fonts for b in blocks for line in b['lines'] for s in line['spans']):
        return []
    # PDF object order is not reading order. The contents fallback is for print
    # layouts; follow each body column from top to bottom instead of zigzagging.
    columns = []
    for block in sorted(blocks, key=lambda b: b['bbox'][0]):
        box = block['bbox']
        if (page.rect.width * .18 < box[2] - box[0] < page.rect.width * .55
                and sum(len(s['text']) for line in block['lines'] for s in line['spans']) >= 150
                and max(s['size'] for line in block['lines'] for s in line['spans']) < 15):
            if not columns or box[0] - columns[-1] > 30:
                columns.append(box[0])
    if len(columns) < 2:
        return sorted(blocks, key=lambda b: (b['bbox'][1], b['bbox'][0]))
    return sorted(blocks, key=lambda b: (min(range(len(columns)), key=lambda i: abs(columns[i] - b['bbox'][0])),
                                          b['bbox'][1], b['bbox'][0]))


def parse(file_path):
    with pymupdf.open(file_path) as doc:
        if not len(doc):
            raise ValueError("PDF 没有页面")
        starts = _outline_starts(doc)
        method = "outline"
        if not starts:
            starts = _linked_starts(doc)
            method = "linked_contents"
        if not starts:
            starts = _printed_starts(doc)
            method = 'printed_contents'
        if not starts:
            starts = [{"title": Path(file_path).stem + "（完整 PDF · 未识别文章目录）", "page": 0, "y": 0}]
            method = "document"

        articles = []
        page_blocks = {}
        printed_fonts = _printed_fonts(doc, starts) if method == 'printed_contents' else set()
        start_pages = {s['page'] for s in starts}
        for i, start in enumerate(starts):
            end = starts[i + 1] if i + 1 < len(starts) else {"page": len(doc), "y": 0}
            paragraphs, paragraph_pages = [], []
            previous = None
            for page_no in range(start["page"], min(end["page"] + 1, len(doc))):
                lower = start["y"] if page_no == start["page"] else 0
                upper = end["y"] if page_no == end["page"] else float("inf")
                if upper <= lower and method != 'printed_contents':
                    continue
                if page_no not in page_blocks:
                    # Article starts are ordered; only the shared boundary page
                    # can be needed again. Do not retain every page's font spans.
                    page_blocks.clear()
                    page_blocks[page_no] = doc[page_no].get_text(
                        "dict", flags=pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES)['blocks']
                    if method == 'printed_contents':
                        page_blocks[page_no] = _printed_blocks(doc[page_no], page_blocks[page_no],
                                                              printed_fonts, page_no in start_pages)
                for block in page_blocks[page_no]:
                    if block['type'] != 0 or not block.get('lines'):
                        continue
                    box = block['bbox']
                    if method == 'printed_contents':
                        if page_no == start['page'] and _printed_position(block, start) < 0:
                            continue
                        if page_no == end['page'] and _printed_position(block, end) > 0:
                            continue
                        # Folios and running headers are not article paragraphs.
                        if box[1] > doc[page_no].rect.height * .93:
                            continue
                    # 按行判断同页边界，跨越目录锚点的文本块也不会串篇。
                    if method != 'printed_contents' and (box[3] <= lower or box[1] >= upper):
                        continue
                    if method != 'printed_contents' and (box[1] < lower - 2 or box[3] > upper + 2):
                        text = doc[page_no].get_textbox(pymupdf.Rect(box[0], max(box[1], lower),
                                                                   box[2], min(box[3], upper)))
                    else:
                        text = '\n'.join(''.join(s['text'] for s in line['spans']) for line in block['lines'])
                    text = _text(text)
                    if not text or _NAV.fullmatch(text) or _WATERMARK.search(text):
                        continue
                    if text.casefold() == start["title"].casefold():
                        continue
                    layout = _layout(doc[page_no], block, text)
                    if _continues(previous, layout):
                        paragraphs[-1] += ' ' + text
                    else:
                        paragraphs.append(text)
                        paragraph_pages.append(page_no + 1)
                    previous = layout
            if not paragraphs:
                continue
            articles.append({"index": len(articles), "title": start["title"], "paragraphs": paragraphs,
                             "pageStart": start["page"] + 1, "pageEnd": previous['page'] + 1,
                             "paragraphPages": paragraph_pages, "pdfSplitMethod": method})
        if not articles:
            raise ValueError("PDF 未提取到可阅读文字，可能是扫描件，需要先进行 OCR 文字识别。")
        return articles


def relocate_document_record(old_article, record, articles):
    old_index = record.get('paragraphIndex', -1)
    if not 0 <= old_index < len(old_article.get('paragraphs', [])):
        return None
    page = old_article['paragraphPages'][old_index]
    text = old_article['paragraphs'][old_index]
    for article in articles:
        for index, (paragraph, source_page) in enumerate(zip(article['paragraphs'], article['paragraphPages'])):
            offset = paragraph.find(text)
            if source_page != page or offset < 0:
                continue
            offset = min(len(paragraph), offset + record.get('paragraphOffset', 0))
            consumed = sum(len(p) + 1 for p in article['paragraphs'][:index]) + offset
            total = sum(len(p) + 1 for p in article['paragraphs'])
            return article['index'], dict(record, title=article['title'], titleZh='', paragraphIndex=index,
                paragraphOffset=offset, paragraphStart=paragraph[:160], paragraphCount=len(article['paragraphs']),
                wordCount=len(re.findall(r"[A-Za-z]+(?:[’'-][A-Za-z]+)*", ' '.join(article['paragraphs']))),
                progress=consumed / max(total, 1), atStart=consumed == 0, atEnd=False)
    return None


def relocate_legacy_record(file_path, old_article, record, articles):
    """旧版一页一段的位置迁到对应文章；不把整本阅读状态套到第一篇。"""
    old_paragraphs = old_article.get("paragraphs", [])
    old_index = record["paragraphIndex"]
    if old_index >= len(old_paragraphs):
        return None
    old_text = old_paragraphs[old_index]
    page_no = None
    with pymupdf.open(file_path) as doc:
        index = 0
        for page in doc:
            text = _text(page.get_text())
            if text and not _WATERMARK.search(text):
                if index == old_index and text == _text(old_text):
                    page_no = page.number + 1
                    break
                index += 1
    if page_no is None:
        return None
    choices = []
    for article in articles:
        for i, (text, source_page) in enumerate(zip(article["paragraphs"], article["paragraphPages"])):
            if source_page != page_no:
                continue
            offset = old_text.find(text)
            if offset >= 0:
                # 优先取包含旧字符位置的段落，其次取最近的段落。
                distance = max(offset - record["paragraphOffset"], record["paragraphOffset"] - offset - len(text), 0)
                choices.append((distance, article["index"], i, offset))
    if not choices:
        return None
    _, index, paragraph, old_offset = min(choices)
    article = next(a for a in articles if a["index"] == index)
    offset = max(0, min(record["paragraphOffset"] - old_offset, len(article["paragraphs"][paragraph])))
    consumed = sum(len(p) + 1 for p in article["paragraphs"][:paragraph]) + offset
    total = sum(len(p) + 1 for p in article["paragraphs"])
    return index, dict(record, title=article["title"], titleZh="", paragraphIndex=paragraph,
                       paragraphOffset=offset, paragraphStart=article["paragraphs"][paragraph][:160],
                       paragraphCount=len(article["paragraphs"]),
                       wordCount=len(re.findall(r"[A-Za-z]+(?:[’'-][A-Za-z]+)*", " ".join(article["paragraphs"]))),
                       progress=consumed / max(total, 1), atStart=consumed == 0, atEnd=False)
