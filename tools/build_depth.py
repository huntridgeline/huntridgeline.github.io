#!/usr/bin/env python3
"""Build lake depth-contour overlays from DEC's Lake Map Series PDFs.

DEC publishes its lake contour maps only as scanned PDFs. For each map this script:
  1. downloads the PDF and reads the lake name / acres from its text layer,
  2. finds the real lake outline (USGS National Hydrography Dataset, matched by name and size),
  3. finds the drawn lake on the page and lines it up with the real outline (best-fit affine),
  4. "rubber-sheets" the drawing so the drawn shoreline lands on the real one (thin-plate spline),
  5. keeps only the contour lines and depth labels inside the real lake, as a transparent WebP.
Output: data/depth/<slug>.webp and data/depth.json (name, bounds, source).

  pip install numpy scipy pillow ; needs pdftoppm/pdftotext (poppler)
  python3 tools/build_depth.py <cache dir> [region numbers, default 4 5]
"""
import html, json, math, os, re, subprocess, sys, time, urllib.parse, urllib.request
from concurrent.futures import ProcessPoolExecutor
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd
from scipy.spatial import cKDTree

UA = {'User-Agent': 'Mozilla/5.0 (compatible; RidgelineBuild/1.0)'}
NHD = 'https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer/12/query?'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REGION_BOX = {'3': (-75.2, 41.1, -73.4, 42.6), '4': (-75.5, 41.9, -73.25, 43.0), '5': (-75.0, 42.95, -73.2, 45.05),
              '6': (-76.3, 43.0, -74.4, 45.05), '7': (-77.0, 42.0, -75.2, 43.75), '8': (-78.1, 41.95, -76.5, 43.4),
              '9': (-79.8, 41.95, -77.7, 43.4), '1': (-74.1, 40.5, -71.8, 41.3), '2': (-74.3, 40.45, -73.6, 40.95)}
# checked by eye and still wrong after fitting (matched the legend box, or the outline doesn't fit the drawing)
BAD_FIT = {'weller-pond-region-5', 'upper-st-regis-lake-region-5', 'oneida-lake-east-region-7', 'oneida-lake-west-region-7',
           'lake-bonaparte-region-6', 'prospect-park-lake-region-2', 'fourth-lake-region-3', 'effley-falls-pond-region-6', 'canada-lake-region-5', 'echo-lake-region-3', 'great-sacandaga-lake-region-5', 'green-lake-region-4', 'honk-lake-region-3', 'keuka-lake-region-8', 'lamoka-lake-region-8', 'putnam-pond-region-5', 'wilber-lake-region-4'}
REGION_BOX = {k: (w - 0.2, s - 0.2, e + 0.2, n + 0.2) for k, (w, s, e, n) in REGION_BOX.items()}   # loose: county lines don't follow boxes

html_unescape = html.unescape
def get(url, binary=False):
    for i in range(4):
        try:
            b = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=90).read()
            return b if binary else b.decode('utf-8', 'replace')
        except Exception:
            if i == 3: raise
            time.sleep(3 * (i + 1))

def merc(lng, lat): return lng * 20037508.34 / 180, math.log(math.tan((90 + lat) * math.pi / 360)) * 6378137
def unmerc(x, y): return x * 180 / 20037508.34, math.degrees(2 * math.atan(math.exp(y / 6378137)) - math.pi / 2)

# ---------- finding the real lake ----------
def nhd_candidates(name, box):
    stem = re.sub(r"[^A-Za-z0-9 ]", '%', name)
    q = urllib.parse.urlencode({'where': f"gnis_name LIKE '{stem}'", 'geometry': ','.join(map(str, box)), 'geometryType': 'esriGeometryEnvelope', 'inSR': 4326,
        'spatialRel': 'esriSpatialRelIntersects', 'outFields': 'gnis_name,areasqkm', 'outSR': 4326, 'geometryPrecision': 6, 'f': 'geojson'})
    return json.loads(get(NHD + q)).get('features', [])

def name_tries(n):
    n = re.sub(r'\s*\((.*?)\)', '', n).strip()
    out = [n]
    m = re.match(r'(.*?)\s+(North|South|East|West|Upper|Lower)$', n)
    if m: out.append(m.group(1))
    if not re.search(r'\b(lake|pond|reservoir)\b', n, re.I): out += [n + ' Lake', n + ' Pond', 'Lake ' + n]
    if n.lower().startswith('lake '): out.append(n[5:] + ' Lake')
    elif n.lower().endswith(' lake'): out.append('Lake ' + n[:-5])
    out.append(n.replace('Saint ', 'St. ').replace('St ', 'St. ')); out.append(n.replace(' Pond', ' Lake')); out.append(n.replace(' Lake', ' Pond'))
    return list(dict.fromkeys(out))

def near_place(f, pts, km=3):
    g = f['geometry']; cs = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
    vs = [p for poly in cs for p in poly[0][::5]]
    return any(min((p[0] - x['LONGDD']) ** 2 * 0.53 + (p[1] - x['LATDD']) ** 2 for p in vs) < (km / 111) ** 2 for x in pts)

def find_lake(name, acres, box, county=None, cache=None):
    keys = {gnorm(t) for t in name_tries(name)}
    pts = [g for g in gazetteer(cache) if gnorm(g['NAME']) in keys and county and county.lower().split()[0] in (g.get('COUNTY') or '').lower()] if cache and county else []
    for t in name_tries(name):
        fs = [f for f in nhd_candidates(t, box) if f.get('geometry')]
        if pts: fs = [f for f in fs if near_place(f, pts)]   # same name elsewhere in the region: keep the one in this county
        if not fs: continue
        if acres:
            fs.sort(key=lambda f: abs(math.log(max(1e-6, f['properties']['AREASQKM'] * 247.105) / acres)))
            f = fs[0]; r = f['properties']['AREASQKM'] * 247.105 / acres
            m = merge_pieces(f, fs)   # NHD splits some big lakes (Great Sacandaga) into touching pieces
            if m: rm = m['properties']['AREASQKM'] * 247.105 / acres
            if m and abs(math.log(rm)) < abs(math.log(r)): f, r = m, rm
            if 0.6 < r < 1.6: return f, r
            continue
        if len(fs) == 1: return fs[0], None
    return None, None

def merge_pieces(f, fs):
    from shapely.geometry import shape, mapping
    from shapely.ops import unary_union
    got = [shape(f['geometry'])]; rest = [shape(x['geometry']) for x in fs if x is not f]
    while True:
        u = unary_union(got); add = [g for g in rest if g.distance(u) < 2e-4]
        if not add: break
        got += add; rest = [g for g in rest if not any(g is a for a in add)]
    if len(got) == 1: return None
    u = unary_union(got).buffer(0)
    return {'type': 'Feature', 'geometry': mapping(u), 'merged': len(got),
            'properties': dict(f['properties'], AREASQKM=sum(g.area for g in got) / max(1e-12, got[0].area) * f['properties']['AREASQKM'])}

GAZ = None
def gazetteer(cache):
    global GAZ
    if GAZ is None:
        p = os.path.join(os.path.dirname(cache.rstrip('/')), 'gnis_full.json')
        if not os.path.exists(p): p = os.path.join(cache, 'gnis_full.json')
        GAZ = json.load(open(p)) if os.path.exists(p) else []
    return GAZ
def gnorm(n): return re.sub(r'[^a-z0-9]+', ' ', re.sub(r'\bst\.?\s', 'saint ', n.lower())).strip()
def find_by_place(name, acres, county, box, cache):
    """Fallback: find the lake by its USGS place-name point (GNIS), then take the NHD water body there."""
    keys = {gnorm(t) for t in name_tries(name)}
    pts = [g for g in gazetteer(cache) if gnorm(g['NAME']) in keys and g.get('FEATURE_CL') in ('Lake', 'Reservoir', 'Swamp', None)
           and box[0] <= g['LONGDD'] <= box[2] and box[1] <= g['LATDD'] <= box[3]]
    if county: pts = [g for g in pts if county.lower().split()[0] in (g.get('COUNTY') or '').lower()] or pts
    best = None
    for g in pts[:6]:
        q = urllib.parse.urlencode({'geometry': f"{g['LONGDD']},{g['LATDD']}", 'geometryType': 'esriGeometryPoint', 'inSR': 4326, 'spatialRel': 'esriSpatialRelIntersects',
            'distance': 250, 'units': 'esriSRUnit_Meter', 'outFields': 'gnis_name,areasqkm', 'outSR': 4326, 'geometryPrecision': 6, 'f': 'geojson'})
        for f in json.loads(get(NHD + q)).get('features', []):
            a = (f['properties']['AREASQKM'] or 0) * 247.105
            if a < 2: continue
            r = a / acres if acres else None
            if acres and not (0.6 < r < 1.6): continue
            if not best or (abs(math.log(r)) if acres else -a) < (abs(math.log(best[1])) if acres else -best[2]): best = (f, r, a)
    return (best[0], best[1]) if best else (None, None)

def rings_of(f):
    g = f['geometry']; polys = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
    return [[merc(*p) for p in poly[0]] for poly in polys]

# ---------- finding the drawn lake ----------
def lake_mask(gray, r=7):
    dark = gray < 140
    dl, _ = nd.label(dark)   # drop the page frame and long border lines so they don't enclose everything
    for i, sl in enumerate(nd.find_objects(dl), 1):
        if sl[0].stop - sl[0].start > 0.85 * dark.shape[0] and sl[1].stop - sl[1].start > 0.85 * dark.shape[1]: dark[sl][dl[sl] == i] = False
    fg = nd.binary_erosion(nd.binary_fill_holes(nd.binary_dilation(dark, iterations=r)), iterations=r)
    lab, n = nd.label(fg)
    return lab, n, dark

def raster(rings, A, shape):
    im = Image.new('1', (shape[1], shape[0]), 0); d = ImageDraw.Draw(im)
    for r in rings: d.polygon([(A[0] * x + A[1] * y + A[2], A[3] * x + A[4] * y + A[5]) for x, y in r], fill=1)
    return np.array(im, bool)

def iou(a, b): return (a & b).sum() / max(1, (a | b).sum())

def fit(rings, comp, dist):
    """Best affine (scale, aspect, small rotation and shear, shift) putting the real outline on the drawn lake."""
    shape = comp.shape
    xs = np.array([p[0] for r in rings for p in r]); ys = np.array([p[1] for r in rings for p in r])
    vv, uu = np.nonzero(comp)
    sx = (uu.max() - uu.min() + 1) / max(1, xs.max() - xs.min()); sy = (vv.max() - vv.min() + 1) / max(1, ys.max() - ys.min())
    cx, cy = xs.mean(), ys.mean()
    def A_of(p):
        sc, asp, rot, sh, tu, tv = p
        M = np.array([[math.cos(rot), -math.sin(rot)], [math.sin(rot), math.cos(rot)]]) @ np.array([[sc * asp, sh * sc], [0, -sc / asp]])
        return [M[0, 0], M[0, 1], tu - M[0, 0] * cx - M[0, 1] * cy, M[1, 0], M[1, 1], tv - M[1, 0] * cx - M[1, 1] * cy]
    p = [math.sqrt(sx * sy), math.sqrt(sx / sy), 0.0, 0.0, uu.mean(), vv.mean()]
    best = iou(raster(rings, A_of(p), shape), comp); steps = [p[0] * 0.04, 0.04, 0.03, 0.03, 8, 8]
    for _ in range(60):
        improved = False
        for k in range(6):
            for sgn in (1, -1):
                q = list(p); q[k] += sgn * steps[k]; v = iou(raster(rings, A_of(q), shape), comp)
                if v > best: best, p, improved = v, q, True
        if not improved:
            steps = [x / 2 for x in steps]
            if steps[4] < 0.25: break
    # then pull the outline onto the drawn shoreline itself
    pts = np.array([q for r in rings for q in r[::max(1, len(r) // 600)]])
    def cost(p):
        A = A_of(p); u = A[0] * pts[:, 0] + A[1] * pts[:, 1] + A[2]; v = A[3] * pts[:, 0] + A[4] * pts[:, 1] + A[5]
        ok = (u >= 0) & (v >= 0) & (u < shape[1] - 1) & (v < shape[0] - 1)
        d = np.full(len(u), 40.0); d[ok] = dist[v[ok].astype(int), u[ok].astype(int)]
        return np.mean(np.minimum(d, 40) ** 2)
    bestc = cost(p); steps = [p[0] * 0.02, 0.02, 0.01, 0.01, 3, 3]
    for _ in range(80):
        improved = False
        for k in range(6):
            for sgn in (1, -1):
                q = list(p); q[k] += sgn * steps[k]; v = cost(q)
                if v < bestc: bestc, p, improved = v, q, True
        if not improved:
            steps = [x / 2 for x in steps]
            if steps[4] < 0.1: break
    fit.last = p
    return A_of(p), iou(raster(rings, A_of(p), shape), comp), math.sqrt(bestc)

def scale_bar(pdf, dark):
    """Pixels (at 100 dpi) per meter from the map's printed scale bar, or None."""
    try: xml = subprocess.run(['pdftotext', '-bbox', pdf, '-'], capture_output=True, text=True).stdout
    except Exception: return None
    words = [(float(a), float(b), float(c), float(d), html_unescape(w)) for a, b, c, d, w in re.findall(r'xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<', xml)]
    i = next((k for k, w in enumerate(words) if w[4].lower().startswith('scale')), None)
    if i is None: return None
    num = None
    for w in words[i + 1:i + 5]:
        t = w[4].replace(',', '').replace('O', '0').replace('o', '0').lower()
        m = re.match(r'^(\d{2,6})(ft|feet|mi|miles?)?$', t)
        if m and t != '0': num = (float(m.group(1)), w); break
    if not num: return None
    val, w = num; unit = 1609.34 if any('mi' in x[4].lower() for x in words[i + 1:i + 6]) and val < 20 else 0.3048
    zero = next((x for x in words[i + 1:i + 4] if x[4] in ('0', 'o', 'O')), None)
    k = 100 / 72
    zx = ((zero[0] + zero[2]) / 2 if zero else words[i][2] + 8) * k; nx = (w[0] + w[2]) / 2 * k
    y0, y1 = int(min(words[i][1], w[1]) * k) - 6, int(max(words[i][3], w[3]) * k) + 16
    win = dark[max(0, y0):y1]
    best = 0
    for row in win:
        runs = np.diff(np.r_[0, row.astype(int), 0]); st, en = np.nonzero(runs == 1)[0], np.nonzero(runs == -1)[0]
        for a, b in zip(st, en):   # the bar starts under the "0" and ends near the number
            if abs(a - zx) < 14 and nx - 25 < b < nx + 40: best = max(best, b - a)
    return best / (val * unit) if best > 25 else None

# ---------- rubber-sheeting ----------
def tps_fit(src, dst, lam):
    n = len(src); d = np.linalg.norm(src[:, None] - src[None], axis=2); K = np.where(d > 0, d * d * np.log(d + 1e-12), 0)
    P = np.hstack([np.ones((n, 1)), src]); L = np.zeros((n + 3, n + 3)); L[:n, :n] = K + lam * np.eye(n); L[:n, n:] = P; L[n:, :n] = P.T
    return np.linalg.solve(L, np.vstack([dst, np.zeros((3, 2))]))
def tps_apply(W, src, pts):
    out = np.empty((len(pts), 2))
    for i in range(0, len(pts), 20000):
        p = pts[i:i + 20000]; d = np.linalg.norm(p[:, None] - src[None], axis=2)
        out[i:i + 20000] = np.where(d > 0, d * d * np.log(d + 1e-12), 0) @ W[:-3] + W[-3] + p @ W[-2:]
    return out

def warp(pdf, rings, work):
    subprocess.run(['pdftoppm', '-r', '100', '-gray', '-png', '-singlefile', pdf, work + '_g'], check=True)
    subprocess.run(['pdftoppm', '-r', '200', '-gray', '-png', '-singlefile', pdf, work + '_h'], check=True)
    gray = np.array(Image.open(work + '_g.png').convert('L'), np.int16)
    hi = np.array(Image.open(work + '_h.png').convert('L'), np.float32)
    # the drawn lake: try a few gap-closing sizes (outlets are often drawn open), keep shapes like the real lake
    xs = np.array([p[0] for r in rings for p in r]); ys = np.array([p[1] for r in rings for p in r])
    def moments(u, v):
        c = np.cov(np.vstack([u - u.mean(), v - v.mean()])); ev, evec = np.linalg.eigh(c)
        return math.sqrt(ev[1] / max(ev[0], 1e-9)), math.atan2(evec[1, 1], evec[0, 1]) % math.pi
    rm = raster(rings, [1 / 50, 0, -xs.min() / 50, 0, -1 / 50, ys.max() / 50], (int((ys.max() - ys.min()) / 50) + 2, int((xs.max() - xs.min()) / 50) + 2))
    rv, ru = np.nonzero(rm); real_el, real_ang = moments(ru.astype(float), rv.astype(float))
    cands = []
    for r_ in (4, 7, 11, 16, 24):
        lab, n, dark = lake_mask(gray, r_)
        sizes = nd.sum(np.ones_like(lab), lab, range(1, n + 1))
        for c in np.argsort(sizes)[::-1][:8] + 1:
            if sizes[c - 1] < 1500 or sizes[c - 1] > 0.6 * gray.size: continue
            vv, uu = np.nonzero(lab == c)
            bw, bh = uu.max() - uu.min() + 1, vv.max() - vv.min() + 1
            if sizes[c - 1] / (bw * bh) > 0.88: continue          # a filled rectangle: the legend box
            if (vv.min() + vv.max()) / 2 < 0.17 * gray.shape[0]: continue   # page header / DEC logo
            el, ang = moments(uu.astype(float), vv.astype(float))
            dang = min(abs(ang - real_ang), math.pi - abs(ang - real_ang)) if real_el > 1.3 else 0
            score = abs(math.log(el / real_el)) + dang
            cands.append((score, r_, c, lab == c))
    if not cands: return None, 'no drawn lake found'
    # the lake is drawn big; small shapes are the county locator map, the boat-launch icon and such
    big = [c for c in cands if c[3].sum() >= 0.05 * gray.size]
    if big: cands = big
    cands.sort(key=lambda x: x[0])
    dark4 = lake_mask(gray, 4)[2]; dist = nd.distance_transform_edt(~dark4)
    ppm = scale_bar(pdf, gray < 140)
    res = []
    for score, r_, c, comp in cands[:6]:
        A, sc, rms = fit(rings, comp, dist)
        asp, rot = fit.last[1], fit.last[2]
        if not (0.7 < asp < 1.45 and abs(rot) < 0.35): sc *= 0.5   # drawn maps are north-up and roughly to scale
        res.append([sc, comp, A, rms, bool(ppm and 0.6 < fit.last[0] / ppm < 1.6)])
    if any(r[4] for r in res):   # the printed scale bar was read and agrees with a shape: drop shapes of the wrong size
        for r in res:
            if not r[4]: r[0] *= 0.5
    sc, comp, A, rms, _ = max(res, key=lambda r: r[0])
    if os.environ.get('DEPTH_DEBUG'):
        dbg = np.stack([gray.clip(0, 255).astype(np.uint8)] * 3, -1); dbg[comp & (gray > 140)] = [200, 230, 255]
        R = raster(rings, A, gray.shape); dbg[R ^ nd.binary_erosion(R, iterations=2)] = [255, 0, 0]; Image.fromarray(dbg).save(work + '_fit.png')
    edge = comp ^ nd.binary_erosion(comp); ev, eu = np.nonzero(edge); tree = cKDTree(np.c_[eu, ev])
    src, dst = [], []
    for r in rings:
        r = np.array(r); seg = np.r_[0, np.cumsum(np.linalg.norm(np.diff(r, axis=0), axis=1))]
        if seg[-1] < 150: continue
        s = np.arange(0, seg[-1], max(15, seg[-1] / 400)); x = np.interp(s, seg, r[:, 0]); y = np.interp(s, seg, r[:, 1])
        dd, ii = tree.query(np.c_[A[0] * x + A[1] * y + A[2], A[3] * x + A[4] * y + A[5]]); ok = dd < 20
        src += list(np.c_[x, y][ok]); dst += list(np.c_[eu[ii], ev[ii]][ok].astype(float))
    if len(src) < 12: return None, 'shoreline did not match'
    src, dst = np.array(src), np.array(dst)
    if len(src) > 350: k = np.linspace(0, len(src) - 1, 350).astype(int); src, dst = src[k], dst[k]
    band = comp & ~nd.binary_erosion(comp, iterations=5)   # the drawn shoreline itself: the real one is on the map
    bandh = np.kron(band, np.ones((2, 2), bool))[:hi.shape[0], :hi.shape[1]]
    hi[:bandh.shape[0], :bandh.shape[1]][bandh] = 255
    return render(hi, rings, src, dst, sc, rms)

def render(hi, rings, src, dst, sc, rms, keep=None):
    """Rubber-sheet the page so the drawn shoreline (dst, 100 dpi px) lands on the real one (src, meters); keep the ink inside the lake."""
    cen = src.mean(0); scl = src.std(); W = tps_fit((src - cen) / scl, dst, 0.02)
    xs = np.array([p[0] for r in rings for p in r]); ys = np.array([p[1] for r in rings for p in r])
    x0, x1, y0, y1 = xs.min() - 30, xs.max() + 30, ys.min() - 30, ys.max() + 30
    mpp = max(2.0, max(x1 - x0, y1 - y0) / 2048)
    Wd, Hd = int((x1 - x0) / mpp), int((y1 - y0) / mpp)
    st = 8; gx = x0 + np.arange(0, Wd + st, st) * mpp; gy = y1 - np.arange(0, Hd + st, st) * mpp
    GX, GY = np.meshgrid(gx, gy)
    cuv = tps_apply(W, (src - cen) / scl, (np.c_[GX.ravel(), GY.ravel()] - cen) / scl).reshape(len(gy), len(gx), 2) * 2
    ri, ci = np.meshgrid(np.arange(Hd) / st, np.arange(Wd) / st, indexing='ij')
    U = nd.map_coordinates(cuv[..., 0], [ri, ci], order=1); V = nd.map_coordinates(cuv[..., 1], [ri, ci], order=1)
    samp = nd.map_coordinates(hi, [V, U], order=1, cval=255)
    if keep is not None: samp[nd.map_coordinates(keep.astype(np.uint8), [V, U], order=0, cval=0) == 0] = 255   # only what this page shows
    m = Image.new('L', (Wd, Hd), 0); dr = ImageDraw.Draw(m)
    for r in rings: dr.polygon([((x - x0) / mpp, (y1 - y) / mpp) for x, y in r], fill=255)
    inside = nd.binary_erosion(np.array(m) > 0, iterations=2)
    ink = np.clip((170 - samp) / 80, 0, 1) * inside; ink[ink < 0.15] = 0
    halo = np.clip(nd.maximum_filter(ink, 3) - ink, 0, 1)
    a = np.maximum(ink, halo * 0.55)
    rgba = np.zeros((Hd, Wd, 4), np.uint8)
    rgba[..., :3] = (255 * (ink / np.maximum(a, 1e-6))).clip(0, 255)[..., None].astype(np.uint8); rgba[..., 3] = (a * 235).astype(np.uint8)
    tl, br = unmerc(x0, y1), unmerc(x1, y0)
    return {'img': Image.fromarray(rgba), 'iou': float(sc), 'rms': float(rms), 'b': [round(tl[0], 6), round(br[1], 6), round(br[0], 6), round(tl[1], 6)]}, None


# Lakes DEC splits over several pages: the lake runs off the page, so its outline never closes.
# Fit those by the printed scale (feet on the scale bar, read by eye) and by sliding the real shoreline over the drawing.
# lakes whose DEC drawing includes water NHD files under a river (e.g. Saratoga Lake's north neck is "Fish Creek"):
# add the river-area polygon (NHD layer 9, StreamRiver) next to the lake, out to `reach` degrees from the shore, east of `west`
EXTEND = {'saratoga-lake-region-5': dict(reach=0.012, west=-73.735)}
def extend_lake(f, how):
    from shapely.geometry import shape, mapping, box
    from shapely.ops import unary_union
    lake = shape(f['geometry']); x0, y0, x1, y1 = lake.bounds; r = how['reach']
    q = urllib.parse.urlencode({'geometry': f'{x0 - r},{y0 - r},{x1 + r},{y1 + r}', 'geometryType': 'esriGeometryEnvelope', 'inSR': 4326, 'spatialRel': 'esriSpatialRelIntersects',
        'where': 'ftype=460', 'outFields': 'ftype', 'outSR': 4326, 'geometryPrecision': 6, 'f': 'geojson'})
    clip = lake.buffer(r).intersection(box(how.get('west', -180), -90, 180, 90))
    add = [shape(a['geometry']).intersection(clip) for a in json.loads(get(NHD.replace('/12/', '/9/') + q)).get('features', []) if shape(a['geometry']).distance(lake) < 1e-4]
    u = unary_union([lake] + [a for a in add if not a.is_empty]).buffer(0)
    if u.geom_type == 'MultiPolygon': u = max(u.geoms, key=lambda g: g.area)
    return dict(f, geometry=mapping(u))

PARTIAL = {'lake-george-north-region-5': 9275, 'lake-george-south-region-5': 8800}
def warp_partial(pdf, rings, work, ft):
    subprocess.run(['pdftoppm', '-r', '100', '-gray', '-png', '-singlefile', pdf, work + '_g'], check=True)
    subprocess.run(['pdftoppm', '-r', '200', '-gray', '-png', '-singlefile', pdf, work + '_h'], check=True)
    g = np.array(Image.open(work + '_g.png').convert('L'), np.int16); hi = np.array(Image.open(work + '_h.png').convert('L'), np.float32)
    dark = g < 140; thick = nd.binary_dilation(nd.binary_erosion(dark, iterations=1), iterations=1)
    xml = subprocess.run(['pdftotext', '-bbox', pdf, '-'], capture_output=True, text=True).stdout
    m = re.search(r'xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">Scale:', xml)
    if not m: return None, 'no scale'
    k = 100 / 72; x0, y0, x1, y1 = [float(v) * k for v in m.groups()]; bar = 0
    for y in range(int(y0) - 4, int(y1) + 4):
        row = dark[y, int(x1):int(x1) + 300].astype(int); r = np.diff(np.r_[0, row, 0])
        for a, b in zip(np.nonzero(r == 1)[0], np.nonzero(r == -1)[0]):
            if 8 < a < 70 and b - a < 260: bar = max(bar, b - a)
    if not bar: return None, 'no scale bar'
    ppm = bar / (ft * 0.3048)
    pts = np.array([q for r in rings for q in r[::max(1, len(r) // 1500)]]); cx, cy = pts[:, 0].mean(), pts[:, 1].mean()
    H, Wd = g.shape; dist = nd.distance_transform_edt(~thick)
    def place(p, P):
        sc, asp, rot, tu, tv = p; c, s_ = math.cos(rot), math.sin(rot); X = P[:, 0] - cx; Y = P[:, 1] - cy
        return sc * asp * (c * X + s_ * Y) + tu, -sc / asp * (-s_ * X + c * Y) + tv
    def cost(p):
        u, v = place(p, pts); ok = (u > 30) & (v > 30) & (u < Wd - 30) & (v < H - 30)
        d = np.full(len(u), 40.0); d[ok] = dist[v[ok].astype(int), u[ok].astype(int)]
        return np.where(ok, np.minimum(d, 40) ** 2, 1600 * 0.3).mean()
    best = (1e9, None)
    for fs in (0.75, 0.85, 1.0, 1.1, 1.25):
        for rot in (-0.12, -0.06, 0, 0.06, 0.12):
            for tu in range(-200, Wd + 200, 10):
                for tv in range(-1500, H + 1500, 14):
                    c = cost([ppm * fs, 1, rot, tu, tv])
                    if c < best[0]: best = (c, [ppm * fs, 1.0, rot, tu, tv])
    cb, p = best; steps = [ppm * 0.03, 0.03, 0.02, 4, 4]
    for _ in range(100):
        imp = False
        for i in range(5):
            for sg in (1, -1):
                q = list(p); q[i] += sg * steps[i]; c = cost(q)
                if c < cb: cb, p, imp = c, q, True
        if not imp:
            steps = [x / 2 for x in steps]
            if steps[3] < 0.2: break
    # control points: real shoreline points that land on the page, matched to the nearest drawn line
    ev, eu = np.nonzero(thick); tree = cKDTree(np.c_[eu, ev]); src, dst = [], []
    for r in rings:
        r = np.array(r); seg = np.r_[0, np.cumsum(np.linalg.norm(np.diff(r, axis=0), axis=1))]
        if seg[-1] < 150: continue
        sm = np.arange(0, seg[-1], 40); P = np.c_[np.interp(sm, seg, r[:, 0]), np.interp(sm, seg, r[:, 1])]
        u, v = place(p, P); ok = (u > 35) & (v > 35) & (u < Wd - 35) & (v < H - 35)
        dd, ii = tree.query(np.c_[u, v]); ok &= dd < 8
        src += list(P[ok]); dst += list(np.c_[eu[ii], ev[ii]][ok].astype(float))
    src, dst = np.array(src), np.array(dst)
    if len(src) < 30: return None, 'shoreline did not match'
    if len(src) > 400: kk = np.linspace(0, len(src) - 1, 400).astype(int); src, dst = src[kk], dst[kk]
    # drop the bold shoreline and the filled-in islands (thick ink); keep the thin depth lines and labels
    dh = hi < 140; bold = nd.binary_dilation(nd.binary_opening(dh, structure=np.ones((7, 7))), iterations=2)
    # and the drawn shoreline: medium-thick ink right along where the real shoreline lands on the page
    shore = Image.new('1', (hi.shape[1], hi.shape[0]), 0); sd = ImageDraw.Draw(shore)
    for r in rings:
        u, v = place(p, np.array(r)); sd.line(list(zip(u * 2, v * 2)), fill=1, width=3)
    near = nd.distance_transform_edt(~np.array(shore, bool)) < 22
    med = nd.binary_dilation(nd.binary_opening(dh, structure=np.ones((4, 4))), iterations=2)
    hi[bold | (med & near)] = 255
    # only the part of the lake this page draws: inside the page frame, away from the legend box
    keep = np.zeros(hi.shape, bool); keep[70:hi.shape[0] - 70, 70:hi.shape[1] - 70] = True
    # clip the real outline to the area the page covers, so the image isn't mostly empty
    u, v = place(p, np.array([q for r in rings for q in r])); on = (u > 30) & (v > 30) & (u < Wd - 30) & (v < H - 30)
    allp = np.array([q for r in rings for q in r])[on]
    box = [[allp[:, 0].min(), allp[:, 1].min()], [allp[:, 0].max(), allp[:, 1].max()]]
    clipped = [[q for q in r if box[0][0] - 500 <= q[0] <= box[1][0] + 500 and box[0][1] - 500 <= q[1] <= box[1][1] + 500] for r in rings]
    clipped = [r for r in clipped if len(r) > 3]
    return render(hi, clipped, src, dst, max(0.0, 1 - math.sqrt(cb) / 40), math.sqrt(cb), keep)

def one(args):
    url, cache, outdir = args
    slug = url.rstrip('/').split('/')[-1].replace('-contour-map', '')
    region = (re.search(r'region-(\d+)', url) or [None, None])[1]
    try:
        page = get(url)
        title = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', '', (re.search(r'<h1[^>]*>(.*?)</h1>', page, re.S) or [None, ''])[1])).strip()
        name = re.sub(r'\s*Contour Map.*$', '', title, flags=re.I).strip() or slug
        pl = re.search(r'href="([^"]+\.pdf)"', page)
        if not pl: return {'slug': slug, 'err': 'no pdf'}
        purl = urllib.parse.urljoin(url, pl.group(1)); pdf = os.path.join(cache, slug + '.pdf')
        if not os.path.exists(pdf): open(pdf, 'wb').write(get(purl, True))
        txt = subprocess.run(['pdftotext', pdf, '-'], capture_output=True, text=True).stdout
        acres = re.search(r'(?:Size|Area):\s*([\d,\.]+)\s*Acre', txt); acres = float(acres.group(1).replace(',', '')) if acres else None
        county = (re.search(r'County:\s*([A-Za-z\. ]+?)\s{2,}|County:\s*([A-Za-z\. ]+)\n', txt) or [None, None, None])
        county = (county[1] or county[2] or '').strip() if county[0] else ''
        f, ratio = find_lake(name, acres, REGION_BOX.get(region, (-79.8, 40.5, -71.8, 45.05)), county, cache)
        if not f: f, ratio = find_by_place(name, acres, county, REGION_BOX.get(region, (-79.8, 40.5, -71.8, 45.05)), cache)
        if not f: return {'slug': slug, 'n': name, 'err': 'lake outline not found'}
        if slug in EXTEND: f = extend_lake(f, EXTEND[slug])
        r, err = warp_partial(pdf, rings_of(f), os.path.join(cache, slug), PARTIAL[slug]) if slug in PARTIAL else warp(pdf, rings_of(f), os.path.join(cache, slug))
        if err: return {'slug': slug, 'n': name, 'err': err}
        ok = r['iou'] >= 0.55 and slug not in BAD_FIT
        if ok: r['img'].save(os.path.join(outdir, slug + '.webp'), 'WEBP', quality=80, method=6)
        return {'slug': slug, 'n': name, 'c': county, 'ac': acres, 'b': r['b'], 'src': purl, 'page': url, 'iou': round(r['iou'], 3), 'rms': round(r['rms'], 2), 'area_ratio': round(ratio, 2) if ratio else None, 'ok': ok}
    except Exception as e:
        return {'slug': slug, 'err': f'{type(e).__name__}: {e}'[:200]}

if __name__ == '__main__':
    cache = sys.argv[1]; regions = sys.argv[2:] or ['4', '5']
    os.makedirs(cache, exist_ok=True); outdir = os.path.join(ROOT, 'data', 'depth'); os.makedirs(outdir, exist_ok=True)
    smf = os.path.join(cache, 'contour_urls.txt')
    if not os.path.exists(smf):
        urls = set()
        for p in range(1, 40):
            locs = re.findall(r'<loc>([^<]+)</loc>', get(f'https://dec.ny.gov/sitemap.xml?page={p}'))
            if not locs: break
            urls |= {u for u in locs if 'contour-map' in u}
        open(smf, 'w').write('\n'.join(sorted(urls)))
    urls = [u for u in open(smf).read().split() if (re.search(r'region-(\d+)', u) or [0, None])[1] in regions]
    print(len(urls), 'maps', flush=True)
    with ProcessPoolExecutor(4) as ex:
        res = []
        for i, r in enumerate(ex.map(one, [(u, cache, outdir) for u in urls])):
            res.append(r); print(i + 1, r.get('slug'), r.get('err') or f"iou {r['iou']} rms {r['rms']} area {r.get('area_ratio')}{'' if r['ok'] else ' REJECTED'}", flush=True)
    json.dump(res, open(os.path.join(cache, 'depth_report.json'), 'w'), indent=1)
    keep = [{'n': r['n'], 'c': r['c'], 'f': r['slug'] + '.webp', 'b': r['b'], 'src': r['src'], 'page': r['page'], 'fit': r['iou']} for r in res if r.get('ok')]
    # merge with maps already built for other regions
    idx = os.path.join(ROOT, 'data', 'depth.json')
    done = {r['slug'] for r in res}
    old = [m for m in (json.load(open(idx))['maps'] if os.path.exists(idx) else []) if m['f'][:-5] not in done]
    json.dump({'built': time.strftime('%Y-%m-%d'), 'maps': sorted(old + keep, key=lambda m: m['n'])}, open(idx, 'w'), separators=(',', ':'))
    print('kept', len(keep), 'of', len(urls))
