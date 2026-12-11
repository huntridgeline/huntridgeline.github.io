#!/usr/bin/env python3
"""Build data/stateparcels.json: yellow hunting icons on state land found in the county tax-parcel maps.

DEC's own land map isn't reachable from every phone, so for Saratoga and Washington counties the app also
carries icons placed on state-owned parcels from the county parcel layers.  A parcel counts when:
  * its NY property class is state / reforestation forest land (930, 931, 932, 940, 941) -> "ok"
  * or New York State owns it and the tax bill goes to DEC (owner says ENCON/DEC, or the mailing
    address is DEC's: zip 12233/12232, 625 Broadway, 50 Wolf Rd) and it is vacant/forest land -> "ok"
The same rules decide the parcel card's label in app.js (stateLand) - keep the two in step.
Neighbouring parcels are merged, and each merged piece of 5+ acres gets one icon at an interior point.
Each entry: {"n": name, "k": "ok", "c": [lng, lat], "p": 1, "a": acres}
Also writes data/stateland.geojson: the merged outlines, shaded yellow in the app.
Usage: python3 tools/build_stateparcels.py [data/stateparcels.json]
"""
import json, os, re, sys, urllib.parse, urllib.request
from shapely.geometry import shape, mapping
from shapely.ops import unary_union, polylabel

COUNTIES = [
    ('Saratoga', 'https://services8.arcgis.com/L31p4Kvi5t2HjDqc/arcgis/rest/services/Parcels/FeatureServer/57/query', 1000),
    ('Washington', 'https://gis.washingtoncountyny.gov/arcgis/rest/services/Layers2/MapServer/4/query', 1000),
]
STATE = re.compile(r"state of n(ew )?y|new york state|people of (the )?state|\bny state|^n\.? ?y\.? ?s\b|encon|dept of env|environmental cons", re.I)
NOT_STATE = re.compile(r"electric|\bgas\b|thru?way|thurway|\bdot\b|dept of trans|canal|retardation|mental|nysarc|\budc\b|correction|power auth|dormitory|univ|suny", re.I)
DEC = re.compile(r"encon|\bdec\b|dept of env|environmental cons", re.I)
OTHER_GOV = re.compile(r"\b(usa|united states|national park|county of|county)\b", re.I)
WHERE = ("PRP_CLS_CODE IN ('930','931','932','940','941') OR OWNER LIKE '%STATE OF N%' OR OWNER LIKE '%NEW YORK STATE%' "
         "OR OWNER LIKE '%PEOPLE OF%' OR OWNER LIKE 'NYS%' OR OWNER LIKE 'NY STATE%' OR OWNER LIKE '%ENCON%'")


def fetch(url, page):
    out, off = [], 0
    while True:
        q = urllib.parse.urlencode({'where': WHERE, 'outFields': 'OWNER,PRP_CLS_CODE,PROP_CLASS,MUNI,MAIL_1ADDR,MAIL_ZIP',
                                    'outSR': 4326, 'returnGeometry': 'true', 'geometryPrecision': 6, 'maxAllowableOffset': 0.00005,
                                    'f': 'geojson', 'resultOffset': off, 'resultRecordCount': page, 'orderByFields': 'OBJECTID'})
        req = urllib.request.Request(url, data=q.encode(), headers={'Content-Type': 'application/x-www-form-urlencoded'})
        fs = json.load(urllib.request.urlopen(req, timeout=180)).get('features', [])
        out += fs; off += len(fs)
        if len(fs) < page: return out


def classify(p):
    own, code = (p.get('OWNER') or '').strip(), str(p.get('PRP_CLS_CODE') or '')[:3]
    if OTHER_GOV.search(own) and not STATE.search(own): return None
    if code in ('930', '931', '932', '940', '941'): return 'State forest land'
    if not STATE.search(own) or NOT_STATE.search(own): return None
    zip_, mail = str(p.get('MAIL_ZIP') or ''), (p.get('MAIL_1ADDR') or '')
    dec = DEC.search(own) or zip_[:5] in ('12233', '12232') or re.search(r'625\s+broadway|50\s+wolf', mail, re.I)
    if dec and (code[:1] == '3' or code[:1] == '9' or code == '120'): return 'DEC state land'
    return None


def main():
    dst = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..', 'data', 'stateparcels.json')
    pts, polys = [], []
    for county, url, page in COUNTIES:
        feats = fetch(url, page)
        groups = {}
        for f in feats:
            kind = classify(f.get('properties') or {})
            if not kind or not f.get('geometry'): continue
            try: g = shape(f['geometry']).buffer(0)
            except Exception: continue
            groups.setdefault(kind, []).append((g, (f['properties'].get('MUNI') or '').strip()))
        n0 = len(pts)
        for kind, items in groups.items():
            merged = unary_union([g.buffer(0.0002) for g, _ in items]).buffer(-0.0002)
            parts = list(getattr(merged, 'geoms', [merged]))
            for part in parts:
                acres = part.area * (111320 ** 2) * 0.7314 / 4046.86   # deg² -> acres at ~43°N
                if acres < 5 or part.is_empty: continue
                c = polylabel(part, tolerance=0.0002) if part.geom_type == 'Polygon' else part.representative_point()
                if not part.contains(c): c = part.representative_point()
                town = next((m for g, m in items if g.intersects(part)), '')
                name = f'{kind}{", " + town if town else ""}'
                polys.append({'type': 'Feature', 'properties': {'n': name, 'a': round(acres)},
                              'geometry': mapping(part.simplify(0.00004, preserve_topology=True))})
                pts.append({'n': name, 'k': 'ok', 'c': [round(c.x, 5), round(c.y, 5)], 'p': 1, 'a': round(acres)})
                if acres > 1500:   # big tracts also get an icon about every 2.5 miles, so they show wherever you look
                    from shapely.geometry import Point
                    x0, y0, x1, y1 = part.bounds; S = 0.04
                    gx = x0 + S / 2
                    while gx < x1:
                        gy = y0 + S / 2
                        while gy < y1:
                            q = Point(gx, gy)
                            if part.contains(q) and q.distance(c) > S * 0.6 and part.exterior.distance(q) > 0.004:
                                pts.append({'n': name, 'k': 'ok', 'c': [round(gx, 5), round(gy, 5)], 'p': 1, 'a': round(acres)})
                            gy += S
                        gx += S
        print(f'{county}: {len(feats)} parcels read, {len(pts) - n0} icons', file=sys.stderr)
    json.dump(pts, open(dst, 'w'), separators=(',', ':'))
    # the outlines themselves, shaded yellow on the map (coordinates rounded to ~1 m)
    def rnd(o): return [rnd(v) for v in o] if isinstance(o, (list, tuple)) and o and not isinstance(o[0], float) else [round(o[0], 5), round(o[1], 5)] if isinstance(o, (list, tuple)) else o
    for f in polys: f['geometry']['coordinates'] = rnd(f['geometry']['coordinates'])
    json.dump({'type': 'FeatureCollection', 'features': polys}, open(os.path.join(os.path.dirname(dst), 'stateland.geojson'), 'w'), separators=(',', ':'))
    print(f'{len(pts)} icons -> {dst}', file=sys.stderr)


if __name__ == '__main__':
    main()
