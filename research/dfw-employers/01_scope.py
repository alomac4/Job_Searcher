"""Build the DFW research scope: 11 MSA counties + optional outer ring, with every
incorporated city / census-designated place inside them. Source: US Census TIGERweb (current)."""
import json, sys, urllib.parse, urllib.request
from pathlib import Path
from shapely.geometry import shape, mapping
from shapely.ops import unary_union

OUT = Path(__file__).resolve().parents[2] / ".local" / "dfw-research"
OUT.mkdir(parents=True, exist_ok=True)
BASE = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb"

CORE = {"085": "Collin", "113": "Dallas", "121": "Denton", "139": "Ellis", "231": "Hunt",
        "257": "Kaufman", "397": "Rockwall", "251": "Johnson", "367": "Parker", "439": "Tarrant", "497": "Wise"}
OUTER = {"221": "Hood", "181": "Grayson", "425": "Somervell", "349": "Navarro"}

def query(layer_url, params):
    feats, offset = [], 0
    while True:
        p = {"f": "geojson", "outSR": "4326", "outFields": "*", "resultOffset": offset,
             "resultRecordCount": 500, **params}
        req = urllib.request.Request(f"{layer_url}/query?" + urllib.parse.urlencode(p),
                                     headers={"User-Agent": "job-monitor-research/0.1"})
        with urllib.request.urlopen(req, timeout=120) as r:
            d = json.load(r)
        batch = d.get("features", [])
        feats += batch
        if len(batch) < 500:
            return feats
        offset += 500

counties = query(f"{BASE}/State_County/MapServer/1", {
    "where": "STATE='48' AND COUNTY IN (%s)" % ",".join(f"'{c}'" for c in {**CORE, **OUTER}),
    "maxAllowableOffset": "0.0005"})
cty = []
for f in counties:
    code = f["properties"]["COUNTY"]
    cty.append({"fips": "48" + code, "name": f["properties"]["BASENAME"],
                "ring": "core" if code in CORE else "outer", "geom": shape(f["geometry"])})
assert len(cty) == len(CORE) + len(OUTER), [c["name"] for c in cty]
union = unary_union([c["geom"] for c in cty])
minx, miny, maxx, maxy = union.bounds

places = []
for layer, kind in ((4, "city"), (5, "cdp")):
    feats = query(f"{BASE}/Places_CouSub_ConCity_SubMCD/MapServer/{layer}", {
        "where": "STATE='48'", "geometry": f"{minx},{miny},{maxx},{maxy}",
        "geometryType": "esriGeometryEnvelope", "inSR": "4326",
        "spatialRel": "esriSpatialRelIntersects", "maxAllowableOffset": "0.0003"})
    for f in feats:
        g = shape(f["geometry"])
        pt = g.representative_point()
        home = next((c for c in cty if c["geom"].contains(pt)), None)
        if not home:
            continue
        places.append({"name": f["properties"]["BASENAME"], "kind": kind, "geoid": f["properties"]["GEOID"],
                       "county": home["name"], "ring": home["ring"],
                       "lon": round(pt.x, 6), "lat": round(pt.y, 6), "geom": mapping(g)})

geo = {"type": "FeatureCollection", "features":
       [{"type": "Feature", "properties": {k: v for k, v in c.items() if k != "geom"}, "geometry": mapping(c["geom"])} for c in cty]}
(OUT / "counties.geojson").write_text(json.dumps(geo))
(OUT / "places.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": [
    {"type": "Feature", "properties": {k: v for k, v in p.items() if k != "geom"}, "geometry": p["geom"]} for p in places]}))
summary = {"source": "US Census TIGERweb current layers", "counties": [{k: v for k, v in c.items() if k != "geom"} for c in cty],
           "bbox": [minx, miny, maxx, maxy],
           "places": sorted(({k: p[k] for k in ("name", "kind", "county", "ring")} for p in places), key=lambda p: (p["ring"], p["county"], p["name"]))}
(OUT / "scope.json").write_text(json.dumps(summary, indent=1))
core = [p for p in places if p["ring"] == "core"]
print(f"counties={len(cty)} places={len(places)} core_places={len(core)} core_cities={sum(p['kind']=='city' for p in core)} bbox={summary['bbox']}")
