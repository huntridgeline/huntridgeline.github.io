"""Build the app's fishing data files from New York State open data.

Inputs (in <cache_dir>, made by the steps in tools/README.md):
  stock.json       NY fish stocking, actual, 2011 on   (data.ny.gov e52k-ymww)
  plan.json        this season's planned spring trout stocking (data.ny.gov d9y2-n436)
  gnis_full.json   USGS place names for NY (lakes, streams, towns)
  pwl_lakes.json, pwl_streams.json   DEC Waterbody Inventory lakes and streams (names + shapes)
  pages/           DEC 'places' and 'places to fish' pages (fetch_dec_pages.py)
Outputs (in <out_dir>): stocking.json, lakes.json
"""
import json, os, re, sys, html, math, hashlib
from collections import defaultdict
sys.path.insert(0, os.path.dirname(__file__))
from geo_match import norm

cache, outdir = sys.argv[1], sys.argv[2]
L = lambda f: json.load(open(os.path.join(cache, f)))

# ---------- gazetteer: every named water we know, with a point and a county ----------
gnis = L('gnis_full.json')
towns = [g for g in gnis if g['FEATURE_CL'] in ('Populated Place', 'Civil')]
def nearest_county(lat, lng):
    best, bd = None, 1e9
    for t in towns:
        d = (t['LATDD'] - lat) ** 2 + ((t['LONGDD'] - lng) * 0.73) ** 2
        if d < bd: bd, best = d, t['COUNTY']
    return best
def centroid(geom):
    pts = []
    def walk(c):
        if isinstance(c[0], (int, float)): pts.append(c)
        else: [walk(x) for x in c]
    walk(geom['coordinates'])
    if geom['type'].endswith('LineString'):  # middle vertex lies on the stream
        return pts[len(pts) // 2][1], pts[len(pts) // 2][0]
    return sum(p[1] for p in pts) / len(pts), sum(p[0] for p in pts) / len(pts)

water = defaultdict(list)   # norm name -> [{lat,lng,county,kind,src}]
for g in gnis:
    if g['FEATURE_CL'] in ('Lake', 'Reservoir', 'Stream', 'Swamp', 'Bay', 'Canal'):
        water[norm(g['NAME'])].append({'lat': g['LATDD'], 'lng': g['LONGDD'], 'county': g['COUNTY'], 'kind': 'lake' if g['FEATURE_CL'] in ('Lake', 'Reservoir') else 'stream', 'src': 'gnis'})
def clean_pwl(n):
    n = re.sub(r',?\s*(and|w/)\s*(minor |selected )?tribs?.*$', '', n, flags=re.I)
    n = re.sub(r',\s*(upper|lower|middle|main stem|mainstem|east|west|north|south)\b.*$', '', n, flags=re.I)
    n = re.sub(r'\s*\(.*?\)', '', n)
    return n.strip(' ,')
for f, kind in ((L('pwl_lakes.json'), 'lake'), (L('pwl_streams.json'), 'stream')):
    for ft in f:
        if not ft.get('geometry'): continue
        lat, lng = centroid(ft['geometry'])
        water[norm(clean_pwl(ft['properties']['WATERBODY']))].append({'lat': lat, 'lng': lng, 'county': nearest_county(lat, lng), 'kind': kind, 'src': 'pwl'})
missing_names = set()
county_names = defaultdict(dict)   # county -> {norm name: entry}
for n, xs in water.items():
    for x in xs: county_names[(x['county'] or '').lower()].setdefault(n, x)
place = defaultdict(list)
for t in towns: place[(norm(t['NAME']), t['COUNTY'].lower())].append(t)
county_pts = defaultdict(list)
for t in towns: county_pts[t['COUNTY'].lower()].append((t['LATDD'], t['LONGDD']))
county_center = {c: (sum(p[0] for p in v) / len(v), sum(p[1] for p in v) / len(v)) for c, v in county_pts.items()}

def km(a, b): return math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 111 * 0.73)
def ccanon(c): return re.sub(r'\s+county$', '', (c or '').strip(), flags=re.I).replace('St ', 'St. ').replace('Saint ', 'St. ').lower()
def town_pt(town, county):
    for t in re.split(r'[/,;]| and ', town or ''):
        hits = place.get((norm(t), county))
        if hits: return hits[0]['LATDD'], hits[0]['LONGDD']
def name_variants(name):
    n = norm(re.sub(r',.*$', '', name))
    n = re.sub(r'\b(t\d+|\d+)\b', '', n)          # "Trout Brook 1", "T32 of"
    n = re.sub(r'\s+', ' ', n).strip()
    v = [n, re.sub(r'\b(river|creek)\b$', '', n).strip(), n.replace(' river', '')]
    if n.startswith('lake '): v.append(n[5:] + ' lake')
    if n.endswith(' lake'): v += ['lake ' + n[:-5], n[:-5] + ' pond']
    if n.endswith(' pond'): v.append(n[:-5] + ' lake')
    v.append(re.sub(r'\b(east|west|north|south|middle)\s+branch\s*(of\s*)?(the\s*)?', '', n).strip())
    v.append(re.sub(r'\s+(east|west|north|south|middle)\s+branch$', '', n).strip())
    v.append(re.sub(r'^(upper|lower|little|big)\s+', '', n))
    return [x for i, x in enumerate(v) if x and x not in v[:i]]
def locate(name, county, town=None, kind=None):
    c = ccanon(county); c = {'st. lawrence': 'st. lawrence'}.get(c, c)
    ref = town_pt(town, c) or county_center.get(c)
    for i, k in enumerate(name_variants(name)):
        cands = water.get(k, [])
        if not cands: continue
        # same county, or close to the town (county lines in the stocking list are sometimes off)
        if not c:   # no county given: only trust a name that is in one place in the whole state
            if len(cands) and max(km((x['lat'], x['lng']), (cands[0]['lat'], cands[0]['lng'])) for x in cands) < 12:
                return {'lat': round(cands[0]['lat'], 5), 'lng': round(cands[0]['lng'], 5), 'q': 2}
            continue
        if ref: cands = [x for x in cands if (x['county'] or '').lower() == c or km((x['lat'], x['lng']), ref) < (25 if town_pt(town, c) else 60)]
        else: cands = [x for x in cands if (x['county'] or '').lower() == c]
        if not cands: continue
        if kind: cands = sorted(cands, key=lambda x: x['kind'] != kind)
        best = min(cands, key=lambda x: (x['kind'] != kind if kind else 0, km((x['lat'], x['lng']), ref) if ref else 0))
        return {'lat': round(best['lat'], 5), 'lng': round(best['lng'], 5), 'q': 1 if i == 0 else 2}
    # close spelling in the same county ("Delta Lake" / "Delta Reservoir", "Mc Donald" / "McDonald")
    if c:
        import difflib
        base = name_variants(name)[0]
        stem = re.sub(r'\b(lake|pond|reservoir|creek|brook|river|kill)\b', '', base).strip()
        pool = county_names.get(c, {})
        for cand in [m for m in difflib.get_close_matches(base, list(pool), n=3, cutoff=0.9) if m[:4] == base[:4]] + [k for k in pool if stem and len(stem) > 3 and re.sub(r'\b(lake|pond|reservoir|creek|brook|river|kill)\b', '', k).strip() == stem]:
            x = pool[cand]
            if kind is None or x['kind'] == kind:
                return {'lat': round(x['lat'], 5), 'lng': round(x['lng'], 5), 'q': 2}
    missing_names.add(re.sub(r'\s*\(.*?\)|,.*$', '', name).strip())
    if ref and town_pt(town, c): return {'lat': round(ref[0], 5), 'lng': round(ref[1], 5), 'q': 3}   # town only: approximate
    return None

# ---------- species names: one spelling for the app's filter ----------
SPECIES = [
    ('Largemouth bass', r'largemouth'), ('Smallmouth bass', r'smallmouth'), ('Walleye', r'walleye'), ('Northern pike', r'northern pike|\bpike\b(?! perch)'),
    ('Chain pickerel', r'pickerel'), ('Tiger muskellunge', r'tiger musk'), ('Muskellunge', r'(?<!tiger )musk(ellunge|ie|y)'),
    ('Yellow perch', r'yellow perch|\bperch\b'), ('Black crappie', r'crappie'), ('Sunfish & bluegill', r'bluegill|sunfish|pumpkinseed'),
    ('Rock bass', r'rock bass'), ('Bullhead', r'bullhead'), ('Channel catfish', r'catfish'), ('Carp', r'\bcarp\b'),
    ('Brook trout', r'brook trout|\bbrookies?\b'), ('Brown trout', r'brown trout'), ('Rainbow trout', r'rainbow trout|steelhead'),
    ('Lake trout', r'lake trout'), ('Splake', r'splake'), ('Landlocked salmon', r'atlantic salmon|landlocked salmon|landlocked'),
    ('Kokanee', r'kokanee'), ('Lake whitefish', r'whitefish'), ('Cisco', r'cisco|lake herring'), ('Rainbow smelt', r'smelt'),
]
def species_in(text):
    t = (text or '').lower()
    return [s for s, rx in SPECIES if re.search(rx, t)]

# ---------- stocking: every stocking since 2011, grouped by water ----------
stock = L('stock.json'); plan = L('plan.json')
waters = {}
def wkey(r): return (norm(r['waterbody']), ccanon(r['county']))
for r in stock:
    k = wkey(r)
    w = waters.setdefault(k, {'n': r['waterbody'].strip(), 'c': r['county'].strip(), 't': '' if r.get('town') in (None, 'NULL') else r['town'], 'h': []})
    try: num = int(float(r['number']))
    except Exception: continue
    w['h'].append([int(r['year']), r['species'], num, r.get('size_inches') or '', r.get('month') or ''])
for r in plan:
    k = wkey(r)
    w = waters.setdefault(k, {'n': r['waterbody'].strip(), 'c': r['county'].strip(), 't': r.get('town') or '', 'h': []})
    try: num = int(float(r['number']))
    except Exception: continue
    w.setdefault('p', []).append([int(r['year']), r['species_name'], num, r.get('size_inches') or '', r.get('date') or ''])
out, miss = [], []
for w in waters.values():
    kind = 'lake' if re.search(r'lake|pond|reservoir|pd\b|res\b', w['n'], re.I) else 'stream'
    loc = locate(w['n'], w['c'], w['t'], kind)
    if not loc: miss.append(w['n'] + ' / ' + w['c']); continue
    w.update(loc); w['k'] = kind[0]
    w['h'] = [list(x) for x in sorted({tuple(x) for x in w['h']}, key=lambda x: (-x[0], x[1], -x[2]))]   # drop repeated rows
    out.append(w)
os.makedirs(outdir, exist_ok=True)
json.dump({'built': __import__('datetime').date.today().isoformat(), 'src': 'NYS DEC fish stocking (data.ny.gov)', 'w': out}, open(os.path.join(outdir, 'stocking.json'), 'w'), separators=(',', ':'))
q = [w['q'] for w in out]
print(f'stocking: {len(out)} waters placed (exact {q.count(1)}, name variant {q.count(2)}, town only {q.count(3)}); {len(miss)} not placed', file=sys.stderr)
print('  e.g. missing:', miss[:15], file=sys.stderr)

# ---------- lakes: DEC 'places' pages that list fish species ----------
def page(u):
    fn = os.path.join(cache, 'pages', hashlib.md5(u.encode()).hexdigest() + '.html')
    return open(fn, encoding='utf8', errors='ignore').read() if os.path.exists(fn) else None
def text_of(h):
    h = re.sub(r'<script.*?</script>|<style.*?</style>', '', h, flags=re.S)
    h = re.sub(r'<(br|/p|/li|/h\d|/div|/tr|/dt|/dd)[^>]*>', '\n', h)
    t = html.unescape(re.sub(r'<[^>]+>', ' ', h))
    t = re.sub(r'[ \t\xa0]+', ' ', t)
    return re.sub(r'\n\s*\n+', '\n', t)
HEADS = ['Physical Features', 'Access', 'Fish Species', 'Fishing', 'Ice Fishing', 'Regulations', 'Fisheries Management', 'Important Links', 'Contact for this Page']
def sections(t):
    out, cur = {}, None
    for line in t.split('\n'):
        s = line.strip()
        if s in HEADS: cur = s; out[cur] = []; continue
        if cur and s: out[cur].append(s)
    return {k: ' '.join(v) for k, v in out.items()}
def num(rx, t):
    m = re.search(rx, t, re.I)
    return float(m.group(1).replace(',', '')) if m else None
urls = [u.strip() for u in open(os.path.join(cache, 'urls.txt'))]
lakes = []
for u in urls:
    if '/places/' not in u: continue
    h = page(u)
    if not h or 'Fish Species' not in h: continue
    t = text_of(h)
    sec = sections(t)
    if not sec.get('Fish Species'): continue
    m = re.search(r'<h1[^>]*>(.*?)</h1>', h, re.S)
    name = html.unescape(re.sub(r'<[^>]+>', '', m.group(1))).strip() if m else u.rsplit('/', 1)[1].replace('-', ' ').title()
    pf = sec.get('Physical Features', '')
    ct = re.search(r'County and Towns?:\s*([^:]+?)(?:\s+\w[\w ]*:|$)', pf)
    county_town = ct.group(1).strip() if ct else ''
    county = (re.search(r'([A-Z][\w.]*(?: [A-Z][\w.]*)?) County', county_town) or re.search(r'([A-Z][\w.]*(?: [A-Z][\w.]*)?) County', t) or [None, ''])[1]
    town = (re.search(r'Towns? of ([^,;]+)', county_town) or [None, ''])[1]
    contour = None
    for a in re.finditer(r'<a [^>]*href="([^"]+)"[^>]*>(.*?)</a>', h, re.S):
        if re.search(r'contour|depth map|bathymet', a.group(2), re.I) or re.search(r'contour', a.group(1), re.I): contour = html.unescape(a.group(1)); break
    if contour and contour.startswith('/'): contour = 'https://dec.ny.gov' + contour
    ice = sec.get('Ice Fishing', '')
    lk = {'n': name, 'u': u, 'c': county, 't': town,
          'sp': species_in(sec['Fish Species']), 'spt': sec['Fish Species'][:400],
          'ac': num(r'Area:\s*([\d,.]+)\s*acres', pf), 'md': num(r'Mean Depth:\s*([\d,.]+)', pf), 'xd': num(r'Max(?:imum)? Depth:\s*([\d,.]+)', pf),
          'el': num(r'Elevation:\s*([\d,.]+)', pf),
          'tip': sec.get('Fishing', '')[:600], 'ice': ('no' if re.search(r'prohibit|not permitted|closed', ice, re.I) else 'yes' if re.search(r'permit|allow', ice, re.I) else '') if ice else '',
          'reg': bool(re.search(r'special', sec.get('Regulations', ''), re.I)), 'mgmt': sec.get('Fisheries Management', '')[:400],
          'acc': sec.get('Access', '')[:500], 'map': contour}
    loc = locate(name, county, town, 'lake' if re.search(r'lake|pond|reservoir|flow', name, re.I) else None)
    if not loc: print('  lake not placed:', name, county, file=sys.stderr); continue
    lk.update(loc)
    lakes.append({k: v for k, v in lk.items() if v not in (None, '', [], False)})

# ---------- 'Top fishing waters for ...' tables on DEC county pages ----------
top = defaultdict(set)   # (norm name, county) -> species
for u in urls:
    if 'places-to-fish/' not in u: continue
    h = page(u)
    if not h: continue
    cm = re.search(r'Fishing Spots In ([\w. ]+?) County', h)
    county = cm.group(1).strip() if cm else ''
    for tb in re.finditer(r'<table.*?</table>', h, re.S):
        cap = re.search(r'<caption>(.*?)</caption>', tb.group(0), re.S)
        if not cap: continue
        sp = species_in(re.sub(r'<[^>]+>', ' ', cap.group(1)))
        if not sp or not re.search(r'top', cap.group(1), re.I): continue
        for row in re.findall(r'<tr>(.*?)</tr>', tb.group(0), re.S):
            cells = [html.unescape(re.sub(r'<[^>]+>', '', c)).strip() for c in re.findall(r'<td[^>]*>(.*?)</td>', row, re.S)]
            if cells and cells[0]: top[(norm(cells[0]), county.lower())].update(sp)
for lk in lakes:
    t = top.pop((norm(lk['n']), (lk.get('c') or '').lower()), None)
    if t: lk['top'] = sorted(t)
# top waters that have no DEC lake page (often streams) still go in the list
for (n, c), sp in top.items():
    loc = locate(n, c)
    same = [l for l in lakes if norm(l['n']) == n and loc and km((l['lat'], l['lng']), (loc['lat'], loc['lng'])) < 30]
    if same: same[0]['top'] = sorted(set(same[0].get('top', [])) | sp); continue
    if loc: lakes.append({'n': n.title(), 'c': c.title(), 'top': sorted(sp), 'sp': sorted(sp), **loc})
json.dump({'built': __import__('datetime').date.today().isoformat(), 'src': 'NYS DEC places & places-to-fish pages', 'l': lakes}, open(os.path.join(outdir, 'lakes.json'), 'w'), separators=(',', ':'))
print(f'lakes: {len(lakes)} waters, {sum(1 for l in lakes if l.get("top"))} marked as top waters, {sum(1 for l in lakes if l.get("map"))} with depth maps', file=sys.stderr)

json.dump(sorted(missing_names), open(os.path.join(cache, 'missing_names.json'), 'w'))
print(f'{len(missing_names)} names could not be matched exactly (see missing_names.json)', file=sys.stderr)
