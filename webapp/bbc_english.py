"""BBC 6 Minute English: official HTML transcripts only, never audio or PDF guesses."""
from datetime import datetime
import hashlib
import re
from urllib.parse import urljoin, urlsplit

from bs4 import BeautifulSoup


class TranscriptUnavailable(ValueError):
    """A genuine episode page has no readable HTML transcript; skip it."""


def episode_url(spec, url):
    parts = urlsplit(url)
    if (parts.scheme != 'https' or parts.netloc != spec['host'] or
            parts.query or parts.fragment or not re.fullmatch(
                r'/learningenglish/(?:english/)?features/6-minute-english_\d{4}/ep-\d{6}/?', parts.path)):
        raise ValueError('不是 BBC 6 Minute English 官方单期地址')
    return url.rstrip('/')


def catalog(spec, html, limit):
    soup = BeautifulSoup(html, 'html.parser')
    episodes = {}
    # The archive is newest first and repeats links for image/title. Keep its
    # order: occasionally BBC's URL date differs from the displayed episode date.
    for anchor in soup.find_all('a', href=True):
        try:
            url = episode_url(spec, urljoin(spec['url'], anchor['href']))
        except ValueError:
            continue
        title = anchor.get_text(' ', strip=True)
        if url in episodes:
            if title and not episodes[url]['title']:
                episodes[url]['title'] = title
            continue
        episodes[url] = dict(id='bbc-6-minute-english-'+hashlib.sha256(url.encode()).hexdigest()[:16],
            sourceUrl=url, title=title, guest='')
    if not episodes:
        raise ValueError('BBC 官网未找到节目目录，请稍后重试')
    result = list(episodes.values())[:limit]
    for item in result:
        item['title'] = item['title'] or urlsplit(item['sourceUrl']).path.rsplit('/', 1)[-1]
    return result


def transcript(episode, html):
    soup = BeautifulSoup(html, 'html.parser')
    # Only the current page's heading/details, never dates from its sidebar.
    heading = soup.select_one('.widget-heading[id^="heading-"]:not(#heading-6-minute-english) h3')
    details = next((n.get_text(' ', strip=True) for n in soup.select('.details')
        if re.match(r'^Episode\s+\d{6}\b', n.get_text(' ', strip=True))), '')
    match = re.search(r'^Episode\s+(\d{6})\s*/\s*(\d{1,2}\s+[A-Za-z]+\s+\d{4})', details)
    if not match or heading is None:
        raise ValueError('BBC 单期页面结构不完整，未导入网页杂项')
    published = datetime.strptime(match[2], '%d %b %Y').strftime('%Y-%m-%d')
    marker = next((n for n in soup.select('.text p, .text h2, .text h3, .text h4')
        if n.get_text(' ', strip=True).upper().rstrip(':') == 'TRANSCRIPT'), None)
    if marker is None:
        raise TranscriptUnavailable('本期没有网页 Transcript，已跳过')
    paragraphs = []
    for node in marker.next_siblings:
        if not getattr(node, 'name', None):
            continue
        if node.name in ('h2', 'h3', 'h4'):
            break
        if node.name != 'p':
            continue
        plain = node.get_text(' ', strip=True)
        if not plain:
            continue
        if node.find('a', href=re.compile(r'^mailto:')) or plain.startswith('What do you think of the new version'):
            break
        if plain.lower().startswith('note:'):
            continue
        # <br><br> separates speakers, while a single <br> separates the
        # speaker label from speech. Inline bold vocabulary must stay inline.
        fragment = BeautifulSoup(str(node), 'html.parser')
        for br in fragment.find_all('br'):
            br.replace_with('\n')
        text = fragment.get_text().replace('\xa0', ' ')
        for block in re.split(r'\n\s*\n', text):
            lines = [re.sub(r'\s+', ' ', line).strip() for line in block.splitlines()]
            lines = [line for line in lines if line]
            if not lines:
                continue
            if len(lines) > 1 and re.fullmatch(r'[A-Z][A-Za-z .’\x27-]{0,69}', lines[0]):
                paragraphs.append(lines[0]+': '+' '.join(lines[1:]))
            else:
                paragraphs.append(' '.join(lines))
    if len(paragraphs) < 5 or sum(map(len, paragraphs)) < 1000:
        raise ValueError('BBC Transcript 正文不完整，未导入此期')
    return dict(episode, title=heading.get_text(' ', strip=True), episodeNumber=int(match[1]),
        publishedAt=published, paragraphs=paragraphs, chapters=[],
        transcriptNote='BBC: This is not a word-for-word transcript.')
