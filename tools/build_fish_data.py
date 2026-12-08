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

# ---------- ice fishing: waters open to ice fishing, and the public parking at each ----------
def rows_of(h):
    for tb in re.findall(r'<table.*?</table>', h, re.S):
        head = html.unescape(re.sub(r'<[^>]+>', ' ', (re.search(r'<thead>(.*?)</thead>', tb, re.S) or re.search(r'<caption>(.*?)</caption>', tb, re.S) or [None, ''])[1]))
        if not re.search(r'ice fishing', head, re.I): continue
        cm = re.search(r'in ([\w. ]+?) County', head)
        for row in re.findall(r'<tr>(.*?)</tr>', tb, re.S):
            raw = re.findall(r'<td[^>]*>(.*?)</td>', row, re.S)
            cells = [re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', c))).strip() for c in raw]
            if len(cells) >= 4 and cells[0]:
                pdf = re.search(r'href="([^"]+)"', raw[4]) if len(raw) > 4 else None
                yield {'n': cells[0], 'c': cm.group(1).strip() if cm else '', 't': cells[1], 'spt': cells[2], 'acc': cells[3], 'map': html.unescape(pdf.group(1)) if pdf else None}
ice_rows = []
for u in urls:
    if 'places-to-fish/' in u and 'ice-fishing' in u:
        h = page(u)
        if h: ice_rows += list(rows_of(h))
# local metres around a latitude
def to_m(lat0):
    k = math.cos(math.radians(lat0))
    return lambda p: ((p[0]) * 111320 * k, p[1] * 110540)   # p = (lng, lat)
def seg_dist(p, a, b):
    ax, ay = a; bx, by = b; px, py = p
    dx, dy = bx - ax, by - ay
    t = 0 if dx == dy == 0 else max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - ax - t * dx, py - ay - t * dy)
def inside(p, ring):
    x, y, c = p[0], p[1], False
    for i in range(len(ring)):
        (x1, y1), (x2, y2) = ring[i], ring[i - 1]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1: c = not c
    return c
def rings_of(g):
    return g['coordinates'] if g['type'] == 'Polygon' else [r for poly in g['coordinates'] for r in poly]
pwl_lakes = [f for f in L('pwl_lakes.json') if f.get('geometry')]
def lake_poly(name, lat, lng):
    nn = norm(clean_pwl(name)); best = None
    for f in pwl_lakes:
        rs = rings_of(f['geometry']); r0 = rs[0]
        if abs(r0[0][1] - lat) > 0.6 or abs(r0[0][0] - lng) > 0.8: continue
        if inside((lng, lat), r0) or (norm(clean_pwl(f['properties']['WATERBODY'])) == nn and min(km((lat, lng), (q[1], q[0])) for q in r0[::5]) < 4):
            return rs
    return best
def edge_m(rs, lat, lng):
    m = to_m(lat); p = m((lng, lat))
    d = min(seg_dist(p, m(r[i]), m(r[i - 1])) for r in rs for i in range(len(r)))
    return 0 if any(inside((lng, lat), r) for r in rs[:1]) else d
launch_pts = [(f['geometry']['coordinates'][1], f['geometry']['coordinates'][0], f['properties']) for f in L('launches.json') if f['geometry'].get('coordinates')]
park_pts = [(f['geometry']['coordinates'][1], f['geometry']['coordinates'][0], f['properties']) for f in L('decparking.json') if f['geometry'].get('coordinates')]
ice_waters = {}
for r in ice_rows:
    ice_waters[(norm(r['n']), r['c'].lower())] = r
for lk in lakes:   # lakes whose DEC page says ice fishing is permitted
    if lk.get('ice') == 'yes': ice_waters.setdefault((norm(lk['n']), (lk.get('c') or '').lower()), {'n': lk['n'], 'c': lk.get('c', ''), 't': lk.get('t', ''), 'acc': lk.get('acc', ''), 'map': lk.get('map')})
ice_out, no_park = [], 0
for (nn, c), r in ice_waters.items():
    loc = locate(r['n'], r['c'], r['t'], 'lake')
    if not loc: continue
    rs = lake_poly(r['n'], loc['lat'], loc['lng'])
    pts = []
    for lat, lng, p in launch_pts:
        if abs(lat - loc['lat']) > 0.3 or abs(lng - loc['lng']) > 0.4: continue
        named = norm(p.get('WATERBODY') or '') == nn
        d = edge_m(rs, lat, lng) if rs else (0 if named and km((lat, lng), (loc['lat'], loc['lng'])) < 6 else 1e9)
        if d < 250 or (named and d < 1500):
            pts.append({'lat': round(lat, 5), 'lng': round(lng, 5), 'k': 'launch', 'nm': (p.get('ACCESS_TYP') or 'Boat launch'), 'by': p.get('AGENCY') or '', 'sp': p.get('PARK') or '', 'note': (p.get('COMMENTS') or '')[:200]})
    if rs:
        for lat, lng, p in park_pts:
            if abs(lat - loc['lat']) > 0.3 or abs(lng - loc['lng']) > 0.4: continue
            other = re.search(r"([\w.' ]+?)\s+(pond|lake)\b", p.get('NAME') or '', re.I)   # a lot named for a different pond
            if other and norm(other.group(0)) not in (nn, norm(r['n'])): continue
            if edge_m(rs, lat, lng) < 150:
                pts.append({'lat': round(lat, 5), 'lng': round(lng, 5), 'k': 'parking', 'nm': (p.get('NAME') or 'Parking').strip().title().replace("'S", "'s"), 'by': 'NYS DEC · ' + (p.get('FACILITY') or '').strip(), 'sp': '', 'note': (p.get('NOTES') or '').strip()[:200]})
    if not pts: no_park += 1
    ice_out.append({k: v for k, v in {'n': r['n'], 'c': r['c'], 't': r['t'], 'acc': r.get('acc'), 'spt': r.get('spt'), 'map': r.get('map'), 'lat': loc['lat'], 'lng': loc['lng'], 'pts': pts}.items() if v not in (None, '', [])})
# one entry per lake (big lakes are listed under each county they touch)
merged = []
for w in ice_out:
    same = next((m for m in merged if norm(m['n']) == norm(w['n']) and km((m['lat'], m['lng']), (w['lat'], w['lng'])) < 40), None)
    if not same: merged.append(w); continue
    if w.get('acc') and w['acc'] not in same.get('acc', ''): same['acc'] = (same.get('acc', '') + ' · ' if same.get('acc') else '') + w['acc']
    seen = {(p['lat'], p['lng']) for p in same.get('pts', [])}
    same.setdefault('pts', []).extend(p for p in w.get('pts', []) if (p['lat'], p['lng']) not in seen)
    for k in ('map', 'spt'): same.setdefault(k, w.get(k)) if w.get(k) else None
ice_out = merged
json.dump({'built': __import__('datetime').date.today().isoformat(), 'src': 'NYS DEC ice fishing pages, boat launches, DEC parking', 'w': ice_out}, open(os.path.join(outdir, 'ice.json'), 'w'), separators=(',', ':'))
print(f'ice: {len(ice_out)} waters open to ice fishing, {sum(len(w.get("pts", [])) for w in ice_out)} parking/launch spots, {no_park} with no mapped parking (DEC access note only)', file=sys.stderr)

json.dump(sorted(missing_names), open(os.path.join(cache, 'missing_names.json'), 'w'))
print(f'{len(missing_names)} names could not be matched exactly (see missing_names.json)', file=sys.stderr)
