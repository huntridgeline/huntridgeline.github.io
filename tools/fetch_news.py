#!/usr/bin/env python3
"""Save DEC freshwater / ice fishing news to data/news.json (run daily by .github/workflows/news.yml).
Standard library only. Items from Region 4 (Capital Region) or Region 5 (Eastern Adirondacks) are marked local."""
import html, json, re, sys, time, urllib.request
from datetime import datetime, timezone

BASE = 'https://dec.ny.gov'
LIST = BASE + '/news/press-releases?'
TOPICS = {'field_outdoor_activity%5B5966%5D=5966': 'Fishing', 'field_outdoor_activity%5B5986%5D=5986': 'Ice fishing'}
REGIONS = ['field_ny_locations%5B5536%5D=5536', 'field_ny_locations%5B5486%5D=5486']   # Region 5, Region 4

def get(url):
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (compatible; RidgelineNews/1.0)'})
            return urllib.request.urlopen(req, timeout=40).read().decode('utf-8', 'replace')
        except Exception as e:
            if i == 2: raise
            time.sleep(5)

def cards(page):
    out = []
    for m in re.finditer(r'<h3 class="c-card__title">\s*<a href="(/news/press-releases/[^"]+)">\s*<span>(.*?)</span>.*?<span class="c-card__date">([^<]*)</span>', page, re.S):
        out.append((m.group(1), html.unescape(re.sub(r'<[^>]+>', '', m.group(2))).strip(), m.group(3).strip()))
    return out

def summary(url):
    try: page = get(BASE + url)
    except Exception: return ''
    i = page.find('c-field--name-field-body')
    body = page[i:] if i >= 0 else page[page.find('<main'):]
    for p in re.findall(r'<p(?:\s[^>]*)?>(.*?)</p>', body, re.S):
        t = re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', p))).strip()
        if len(t) > 80 and not t.lower().startswith(('for release', 'contact', 'skip')):
            return t[:420] + ('…' if len(t) > 420 else '')
    return ''

items = {}
for q, topic in TOPICS.items():
    for u, title, date in cards(get(LIST + q)):
        items.setdefault(u, {'title': title, 'url': BASE + u, 'date': date, 'topics': [], 'local': False})['topics'].append(topic)
    for r in REGIONS:
        for u, title, date in cards(get(LIST + q + '&' + r)):
            items.setdefault(u, {'title': title, 'url': BASE + u, 'date': date, 'topics': [topic], 'local': False})['local'] = True

def when(d):
    try: return datetime.strptime(d, '%b %d, %Y')
    except ValueError: return datetime(1970, 1, 1)
news = sorted(items.values(), key=lambda x: when(x['date']), reverse=True)[:16]
if not news: sys.exit('no news found; page layout may have changed')
for n in news:
    n['topics'] = sorted(set(n['topics']))
    n['iso'] = when(n['date']).strftime('%Y-%m-%d')
    n['summary'] = summary(n['url'][len(BASE):])
out = {'updated': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%MZ'), 'source': BASE + '/news/press-releases', 'news': news}
path = sys.argv[1] if len(sys.argv) > 1 else 'data/news.json'
try: same = json.load(open(path)).get('news') == news
except Exception: same = False
if not same: json.dump(out, open(path, 'w'), indent=1)   # only rewrite when the news changed
print(len(news), 'items;', sum(n['local'] for n in news), 'local')
