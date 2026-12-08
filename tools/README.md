# Fishing data build

`data/lakes.json` and `data/stocking.json` are built from New York State open data and shipped with the app
(so the lake finder works offline). Rebuild about once a year, after DEC posts the previous year's stocking.

```sh
C=/tmp/fishbuild; mkdir -p $C
# 1. DEC sitemap -> list of page URLs
for i in $(seq 1 30); do curl -s "https://dec.ny.gov/sitemap.xml?page=$i"; done | grep -o "<loc>[^<]*</loc>" | sed 's/<[^>]*>//g' | sort -u > $C/urls.txt
# 2. DEC lake pages and county "places to fish" pages (takes ~15 min)
python3 tools/fetch_dec_pages.py $C
# 3. Stocking (actual since 2011, and this spring's plan)
curl -s 'https://data.ny.gov/resource/e52k-ymww.json?$limit=100000' -o $C/stock.json
curl -s 'https://data.ny.gov/resource/d9y2-n436.json?$limit=50000' -o $C/plan.json
# 4. Names & places: USGS GNIS (NY) and DEC Waterbody Inventory -> gnis_full.json, pwl_lakes.json, pwl_streams.json
python3 tools/fetch_names.py $C
python3 tools/build_fish_data.py $C data
```
