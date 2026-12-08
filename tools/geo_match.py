"""Match DEC water names to map locations using the GNIS place-name list (by county)."""
import re
def norm(n):
    n = n.lower().replace('&', 'and').replace("'", '').replace('\u2019', '')
    n = re.sub(r'\(.*?\)', ' ', n)
    n = re.sub(r'\b(the|upper|lower|east|west|north|south|branch of|br\.?)\b', lambda m: m.group(0), n)
    n = re.sub(r"[^a-z0-9 ]", ' ', n)
    n = re.sub(r'\bst\b', 'saint', n); n = re.sub(r'\bmt\b', 'mount', n)
    n = re.sub(r'\bpd\b', 'pond', n); n = re.sub(r'\bcr\b|\bck\b', 'creek', n); n = re.sub(r'\bbk\b', 'brook', n); n = re.sub(r'\blk\b', 'lake', n)
    n = re.sub(r'\bres\b', 'reservoir', n)
    return re.sub(r'\s+', ' ', n).strip()
WATER = {'Lake', 'Reservoir', 'Stream', 'Swamp', 'Bay', 'Canal'}
class Gazetteer:
    def __init__(self, rows):
        self.water, self.places = {}, {}
        for a in rows:
            k = (norm(a['NAME']), (a['COUNTY'] or '').lower())
            d = self.water if a['FEATURE_CL'] in WATER else self.places
            d.setdefault(k, []).append(a)
    def find(self, name, county, town=None, kind=None):
        c = (county or '').lower().replace(' county', '').strip()
        n = norm(name)
        cands = [n, re.sub(r'\b(ny|state|public|fishing)\b', '', n).strip()]
        # "Lake X" <-> "X Lake", "X Pond" <-> "X Lake"
        if n.startswith('lake '): cands.append(n[5:] + ' lake')
        if n.endswith(' lake'): cands += ['lake ' + n[:-5], n[:-5] + ' pond']
        if n.endswith(' pond'): cands.append(n[:-5] + ' lake')
        cands.append(re.sub(r'\b(east|west|north|south|middle)\s+branch\s+(of\s+)?(the\s+)?', '', n))
        for k in cands:
            hits = self.water.get((k, c))
            if hits:
                pref = [h for h in hits if (kind == 'lake') == (h['FEATURE_CL'] in ('Lake', 'Reservoir'))] or hits
                return {'lat': pref[0]['LATDD'], 'lng': pref[0]['LONGDD'], 'q': 'gnis'}
        if town:
            for t in re.split(r'[/,]| and ', town):
                hits = self.places.get((norm(t), c))
                if hits: return {'lat': hits[0]['LATDD'], 'lng': hits[0]['LONGDD'], 'q': 'town'}
        return None
