"""Filter Overture places to the 15-county scope and to employer-like categories relevant to
entry-level tech / PM / SWE hiring. Assign county + city by point-in-polygon."""
import json, re
from pathlib import Path
import pyarrow.parquet as pq
from shapely import wkb
from shapely.geometry import shape
from shapely.strtree import STRtree

D = Path(__file__).resolve().parents[2] / ".local" / "dfw-research"
counties = json.loads((D / "counties.geojson").read_text())["features"]
places = json.loads((D / "places.geojson").read_text())["features"]
cg = [shape(f["geometry"]) for f in counties]; ct = STRtree(cg)
pg = [shape(f["geometry"]) for f in places]; pt_ = STRtree(pg)

TECH = re.compile(r"software|information_technology|it_service|it_consult|computer_hardware|telecommunications|internet_service|web_hosting|"
                  r"engineering_service|aircraft|aerospace|defense|semiconductor|electronic_equipment|electronic_parts|biotechnology|research_institute|"
                  r"b2b_science_and_technology|data|cyber|cloud")
LARGE = re.compile(r"corporate_or_business_office|bank_or_credit_union|^bank$|credit_union|insurance_agency$|health_insurance|life_insurance|"
                   r"hospital$|airline|college_university|manufacturer$|industrial_equipment_manufacturer|auto_manufacturer|logistics|"
                   r"business_consulting|financial_service|marketing_agency|advertising_agency|employment_agency|energy|utility|government")
# Large companies (>=1000 employees, 03c) are kept whatever their map category: e.g. Fidelity's Westlake campus is "investing".
def dom(u):
    m = re.match(r"^(?:https?://)?(?:www\d?\.)?([^/:?#]+)", (u or "").lower())
    if not m: return None
    p = m.group(1).split(".")
    return ".".join(p[-3:]) if len(p) > 2 and p[-2] in ("co", "com", "org", "net", "gov", "ac") else ".".join(p[-2:])
LARGE_DOMAINS = set()
lp = D / "wikidata-large-companies.json"
if lp.exists():
    for c in json.loads(lp.read_text(encoding="utf8")):
        for w in c["websites"]:
            d = dom(w)
            if d: LARGE_DOMAINS.add(d)
CORP = re.compile(r"corporate office|headquarters|hq|campus|regional office|technology center|tech hub|innovation center", re.I)
t = pq.read_table(D / "raw/overture/places.parquet", columns=["id", "names", "addresses", "taxonomy", "basic_category", "websites", "confidence", "operating_status", "brand", "geometry"])
rows = t.to_pylist()
out, stats = [], {"total_bbox": len(rows)}
for r in rows:
    if r.get("operating_status") not in (None, "open"):
        continue
    tax = (r.get("taxonomy") or {}).get("primary") or ""
    alts = (r.get("taxonomy") or {}).get("alternates") or []
    cats = " ".join([tax, *(alts or [])])
    name = (r.get("names") or {}).get("primary") or ""
    big = any(dom(w) in LARGE_DOMAINS for w in (r.get("websites") or []))
    tier = "tech" if TECH.search(cats) else "large-employer-type" if (LARGE.search(cats) or big or CORP.search(name)) else None
    if not tier:
        continue
    g = wkb.loads(r["geometry"])
    hit = [i for i in ct.query(g) if cg[i].contains(g)]
    if not hit:
        continue
    c = counties[hit[0]]["properties"]
    city = next((places[i]["properties"]["name"] for i in pt_.query(g) if pg[i].contains(g)), None) or next((a.get("locality") for a in (r.get("addresses") or []) if a.get("locality")), None)
    brand = (r.get("brand") or {}) or {}
    out.append({"id": r["id"], "name": (r.get("names") or {}).get("primary"), "category": tax, "tier": tier,
                "websites": r.get("websites") or [], "brand": ((brand.get("names") or {}) or {}).get("primary"), "brandWikidata": brand.get("wikidata"),
                "confidence": r.get("confidence"), "county": c["name"], "ring": c["ring"], "city": city, "lon": g.x, "lat": g.y})
stats["kept"] = len(out); stats["tech"] = sum(o["tier"] == "tech" for o in out)
stats["with_website"] = sum(bool(o["websites"]) for o in out)
(D / "overture-employers.json").write_text(json.dumps(out))
print(stats)
