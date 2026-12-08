"""Download DEC 'places' and 'places to fish' pages into a cache folder (4 at a time, gently).
Usage: python3 fetch_dec_pages.py <cache_dir>   (reads <cache_dir>/urls.txt, the URLs from DEC's sitemap)"""
import os, sys, time, hashlib, urllib.request
from concurrent.futures import ThreadPoolExecutor
cache = sys.argv[1]
import re
WATERY = re.compile(r'/places/.*(lake|pond|reservoir|river|creek|kill|brook|flow|bay|harbor|outlet|inlet|canal|water|sound|fishing)')
urls = [u.strip() for u in open(os.path.join(cache, 'urls.txt')) if WATERY.search(u) or 'places-to-fish/' in u]  # waters only
os.makedirs(os.path.join(cache, 'pages'), exist_ok=True)
def get(u):
    fn = os.path.join(cache, 'pages', hashlib.md5(u.encode()).hexdigest() + '.html')
    if os.path.exists(fn): return
    for tries in range(3):
        try:
            req = urllib.request.Request(u, headers={'User-Agent': 'Mozilla/5.0 (fishing map data build)'})
            data = urllib.request.urlopen(req, timeout=25).read()
            open(fn, 'wb').write(data); break
        except Exception:
            time.sleep(5)
    time.sleep(0.5)
with ThreadPoolExecutor(4) as ex:
    for i, _ in enumerate(ex.map(get, urls)):
        if i % 100 == 0: print(i, len(urls), flush=True)
print('done', len(urls))
