#!/usr/bin/env python3
"""Build data/publand.json: DEC parking areas at state land, sorted by whether hunting is allowed.

Source: NYS DEC "dil_land_assets_parking" (public-use parking at DEC lands), the same layer
tools/fetch_names.py saves as decparking.json.  Usage:
    python3 tools/build_publand.py [decparking.json] [data/publand.json]
With no input file it downloads the layer from DEC.
Each entry: {"n": facility name, "k": "ok" | "check", "c": [lng, lat], "h": 1 if DEC marks it hunter parking}
"""
import json, os, re, sys, urllib.parse, urllib.request

OK = re.compile(r'state\s+forest|\bpbsf\b|wild forest|wilderness|primitive|canoe area|wildlife management|\bwma\b|forest preserve|\bfp\b', re.I)
CHECK = re.compile(r'unique area|\bmua\b|multiple use|memorial forest|woodlands|tidal wetland|hawk watch|demonstration area|preserve', re.I)
SKIP = re.compile(r'boat launch|fishing access|\bfas\b|\bpfa\b|campground|camping area|day use|education center|office|firetower|fire tower|historic|intensive use|rail trail|wag trail|research center', re.I)

def download():
    url = 'https://gisservices.dec.ny.gov/arcgis/rest/services/dil/dil_land_assets_parking/MapServer/0/query'
    out, off = [], 0
    while True:
        q = urllib.parse.urlencode({'where': "PUBLICUSE='Y'", 'outFields': 'FACILITY,NAME,ASSET,NOTES', 'outSR': 4326,
                                    'returnGeometry': 'true', 'f': 'geojson', 'resultOffset': off, 'resultRecordCount': 1000})
        j = json.load(urllib.request.urlopen(f'{url}?{q}', timeout=120))
        fs = j.get('features', [])
        out += fs; off += len(fs)
        if len(fs) < 1000: return out

def main():
    src = sys.argv[1] if len(sys.argv) > 1 else ''
    dst = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), '..', 'data', 'publand.json')
    feats = json.load(open(src)) if src else download()
    if isinstance(feats, dict): feats = feats.get('features', [])
    pts, seen = [], set()
    for f in feats:
        p, g = f.get('properties') or {}, f.get('geometry') or {}
        name = re.sub(r'\s+', ' ', (p.get('FACILITY') or '').strip())
        if not name or g.get('type') != 'Point' or SKIP.search(name) and not OK.search(name): continue
        k = 'ok' if OK.search(name) else 'check' if CHECK.search(name) else None
        if not k: continue
        lng, lat = (round(v, 5) for v in g['coordinates'][:2])
        key = (name, round(lng, 4), round(lat, 4))
        if key in seen: continue
        seen.add(key)
        e = {'n': name, 'k': k, 'c': [lng, lat]}
        if 'HUNTER' in (p.get('ASSET') or '').upper(): e['h'] = 1
        pts.append(e)
    pts.sort(key=lambda e: (e['n'], e['c']))
    json.dump(pts, open(dst, 'w'), separators=(',', ':'))
    ok = sum(e['k'] == 'ok' for e in pts)
    print(f'{len(pts)} parking areas ({ok} hunting allowed, {len(pts) - ok} check rules, {sum("h" in e for e in pts)} hunter parking) -> {dst}')

if __name__ == '__main__':
    main()
