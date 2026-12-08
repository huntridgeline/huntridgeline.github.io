"""Step 4 of tools/README.md: place names for matching water names to map spots.
Usage: python3 fetch_names.py <cache_dir>"""
import csv, io, json, os, sys, urllib.request, urllib.parse, zipfile
cache = sys.argv[1]
z = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen('https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/DomesticNames_NY_Text.zip', timeout=120).read()))
rows = []
for a in csv.DictReader(io.TextIOWrapper(z.open('Text/DomesticNames_NY.txt'), encoding='utf-8-sig'), delimiter='|'):
    cl = a['feature_class']
    if cl in ('Lake', 'Reservoir', 'Stream', 'Swamp', 'Bay', 'Canal', 'Populated Place', 'Civil', 'Gut', 'Channel'):
        try: lat, lng = float(a['prim_lat_dec']), float(a['prim_long_dec'])
        except ValueError: continue
        if lat: rows.append({'NAME': a['feature_name'], 'FEATURE_CL': 'Stream' if cl in ('Gut', 'Channel') else cl, 'COUNTY': a['county_name'], 'LATDD': lat, 'LONGDD': lng})
json.dump(rows, open(os.path.join(cache, 'gnis_full.json'), 'w'))
P = 'https://gisservices.dec.ny.gov/arcgis/rest/services/pwl_layers/MapServer'
for layer, name, off in ((1, 'lakes', '0.0003'), (0, 'streams', '0.002')):
    out, start = [], 0
    while True:
        q = urllib.parse.urlencode({'where': '1=1', 'outFields': 'WATERBODY,DESCRIPT,WATERBODY_SIZE,WIN', 'outSR': 4326, 'geometryPrecision': 5,
            'maxAllowableOffset': off, 'resultOffset': start, 'resultRecordCount': 1000, 'f': 'geojson'})
        fs = json.load(urllib.request.urlopen(f'{P}/{layer}/query?{q}', timeout=120))['features']
        out += fs; start += len(fs)
        if len(fs) < 1000: break
    json.dump(out, open(os.path.join(cache, f'pwl_{name}.json'), 'w'))
print('names saved')
