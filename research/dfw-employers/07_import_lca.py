"""Import DOL OFLC LCA (H-1B/E-3) and PERM disclosure .xlsx files placed in .local/dfw-research/raw/dol/.
dol.gov blocks automated downloads, so download them in a browser from
https://www.dol.gov/agencies/eta/foreign-labor/performance  (Disclosure Data -> LCA Programs / PERM Program).

Keeps filings whose WORKSITE is in the DFW scope counties and whose SOC code is tech / PM, aggregated per
employer with Level I (entry) counts. Streaming XML parse, no extra dependencies."""
import json, re, sys, zipfile
from collections import defaultdict
from pathlib import Path
import xml.etree.ElementTree as ET

D = Path(__file__).resolve().parents[2] / ".local" / "dfw-research"
SRC = D / "raw" / "dol"
scope = json.loads((D / "scope.json").read_text())
COUNTIES = {c["name"].upper(): c for c in scope["counties"]}
CITIES = {p["name"].upper(): p for p in scope["places"]}
# Software/IT (15-1xxx), data science/OR/stats (15-2xxx), IT managers (11-3021), project mgmt (13-1082), mgmt analysts (13-1111)
SOC_OK = re.compile(r"^(15-1\d{3}|15-2\d{3}|11-3021|13-1082|13-1111|17-2061|17-2072)")
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"

def col_index(ref):
    n = 0
    for ch in re.match(r"[A-Z]+", ref).group(0):
        n = n * 26 + ord(ch) - 64
    return n - 1

def rows(path):
    z = zipfile.ZipFile(path)
    strings = []
    if "xl/sharedStrings.xml" in z.namelist():
        for ev, el in ET.iterparse(z.open("xl/sharedStrings.xml")):
            if el.tag == NS + "si":
                strings.append("".join(t.text or "" for t in el.iter(NS + "t"))); el.clear()
    sheet = sorted(n for n in z.namelist() if re.match(r"xl/worksheets/sheet\d+\.xml", n))[0]
    for ev, el in ET.iterparse(z.open(sheet)):
        if el.tag != NS + "row":
            continue
        out = {}
        for c in el.iter(NS + "c"):
            v = c.find(NS + "v"); t = c.get("t")
            if t == "inlineStr":
                val = "".join(x.text or "" for x in c.iter(NS + "t"))
            elif v is None:
                continue
            else:
                val = strings[int(v.text)] if t == "s" else v.text
            out[col_index(c.get("r"))] = val
        el.clear()
        if out:
            yield [out.get(i, "") for i in range(max(out) + 1)]

def pick(header, *names):
    for n in names:
        if n in header:
            return header.index(n)
    return None

agg = defaultdict(lambda: {"filings": 0, "levelI": 0, "levelII": 0, "certified": 0, "titles": defaultdict(int), "cities": set(), "counties": set(), "years": set(), "kinds": set()})
files = sorted(SRC.glob("*.xlsx")) if SRC.exists() else []
if not files:
    print(f"No .xlsx files in {SRC}. Download LCA/PERM disclosure files in a browser and place them there."); sys.exit(0)
for f in files:
    kind = "perm" if "PERM" in f.name.upper() else "lca"
    it = rows(f); header = [h.strip().upper() for h in next(it)]
    ix = {k: pick(header, *v) for k, v in {
        "emp": ("EMPLOYER_NAME", "EMP_BUSINESS_NAME"), "status": ("CASE_STATUS",), "soc": ("SOC_CODE", "PWD_SOC_CODE", "PW_SOC_CODE"),
        "title": ("JOB_TITLE", "JOB_TITLE_TEXT", "PW_JOB_TITLE"), "level": ("PW_WAGE_LEVEL", "PW_LEVEL", "PWD_WAGE_LEVEL"),
        "city": ("WORKSITE_CITY", "PRIMARY_WORKSITE_CITY", "WORKSITE_CITY_1"), "county": ("WORKSITE_COUNTY", "PRIMARY_WORKSITE_COUNTY", "WORKSITE_COUNTY_1"),
        "state": ("WORKSITE_STATE", "PRIMARY_WORKSITE_STATE", "WORKSITE_STATE_1"), "date": ("RECEIVED_DATE", "CASE_RECEIVED_DATE", "DECISION_DATE")}.items()}
    missing = [k for k in ("emp", "soc", "state") if ix[k] is None]
    if missing:
        print(f"{f.name}: unrecognised columns {missing}; skipped"); continue
    g = lambda r, k: (r[ix[k]] if ix[k] is not None and ix[k] < len(r) else "").strip()
    kept = 0
    for r in it:
        st = g(r, "state").upper()
        if st not in ("TX", "TEXAS") or not SOC_OK.match(g(r, "soc")):
            continue
        county = g(r, "county").upper().replace(" COUNTY", ""); city = g(r, "city").upper()
        if county not in COUNTIES and city not in CITIES:
            continue
        a = agg[g(r, "emp").upper()]
        a["filings"] += 1; kept += 1; a["kinds"].add(kind)
        lvl = g(r, "level").upper()
        if lvl in ("I", "LEVEL I", "1"): a["levelI"] += 1
        elif lvl in ("II", "LEVEL II", "2"): a["levelII"] += 1
        if "CERTIFIED" in g(r, "status").upper(): a["certified"] += 1
        a["titles"][g(r, "title")[:80]] += 1
        if city: a["cities"].add(city.title())
        a["counties"].add((COUNTIES.get(county) or {}).get("name") or (CITIES.get(city) or {}).get("county"))
        y = re.search(r"(20\d\d)", g(r, "date"));  y and a["years"].add(y.group(1))
    print(f"{f.name}: kept {kept} DFW tech/PM filings")
out = [{"employer": k, **{x: v for x, v in a.items() if x not in ("titles", "cities", "counties", "years", "kinds")},
        "topTitles": sorted(a["titles"], key=a["titles"].get, reverse=True)[:6], "cities": sorted(a["cities"])[:8],
        "counties": sorted(c for c in a["counties"] if c), "years": sorted(a["years"]), "kinds": sorted(a["kinds"])} for k, a in agg.items()]
out.sort(key=lambda x: -x["levelI"])
(D / "dol-lca-dfw.json").write_text(json.dumps(out, indent=1))
print({"employers": len(out), "withLevelI": sum(1 for x in out if x["levelI"]), "filings": sum(x["filings"] for x in out)})
