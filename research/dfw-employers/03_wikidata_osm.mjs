// Companies headquartered in the DFW scope (Wikidata) + office POIs (OpenStreetMap via Overpass).
import { readFile, writeFile } from "node:fs/promises";
const OUT = new URL("../../.local/dfw-research/", import.meta.url);
const UA = { "User-Agent": "job-monitor-research/0.1 (personal job search tool)" };
const scope = JSON.parse(await readFile(new URL("scope.json", OUT), "utf8"));
const fips = scope.counties.map(c => `"${c.fips}"`).join(" ");

const sparql = `SELECT DISTINCT ?co ?coLabel ?hqLabel ?countyFips ?website ?industryLabel ?employees ?dissolved WHERE {
  VALUES ?countyFips { ${fips} }
  ?county wdt:P882 ?countyFips .
  { ?co wdt:P159 ?county } UNION { ?co wdt:P159 ?hq . ?hq wdt:P131 ?county } UNION { ?co wdt:P159 ?hq . ?hq wdt:P131/wdt:P131 ?county }
  FILTER EXISTS { ?co wdt:P31 ?t }
  OPTIONAL { ?co wdt:P856 ?website }
  OPTIONAL { ?co wdt:P452 ?industry }
  OPTIONAL { ?co wdt:P1128 ?employees }
  OPTIONAL { ?co wdt:P576 ?dissolved }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}`;
const r = await fetch("https://query.wikidata.org/sparql", { method: "POST", headers: { ...UA, Accept: "application/sparql-results+json", "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ query: sparql }) });
if (!r.ok) throw new Error("wikidata " + r.status + " " + (await r.text()).slice(0, 300));
const rows = (await r.json()).results.bindings;
const byCo = new Map();
for (const b of rows) {
  const id = b.co.value.split("/").pop();
  const e = byCo.get(id) ?? { id, name: b.coLabel?.value, hq: b.hqLabel?.value, countyFips: b.countyFips.value, websites: new Set(), industries: new Set(), employees: null, dissolved: !!b.dissolved };
  if (b.website) e.websites.add(b.website.value);
  if (b.industryLabel) e.industries.add(b.industryLabel.value);
  if (b.employees) e.employees = Math.max(e.employees ?? 0, Number(b.employees.value));
  byCo.set(id, e);
}
const wd = [...byCo.values()].filter(e => !e.dissolved && e.name && !/^Q\d+$/.test(e.name)).map(e => ({ ...e, websites: [...e.websites], industries: [...e.industries] }));
await writeFile(new URL("wikidata-companies.json", OUT), JSON.stringify(wd, null, 1));
console.log("wikidata companies", wd.length);

const [w, s, e, n] = scope.bbox;
const offices = "it|company|engineering|research|telecommunication|financial|insurance|consulting|energy_supplier|logistics|software|technology|coworking|government|ngo|newspaper|advertising_agency";
const oq = `[out:json][timeout:180];(nwr["office"~"^(${offices})$"]["name"](${s},${w},${n},${e}););out center tags;`;
const o = await fetch("https://overpass-api.de/api/interpreter", { method: "POST", headers: UA, body: new URLSearchParams({ data: oq }) });
if (!o.ok) throw new Error("overpass " + o.status);
const els = (await o.json()).elements.map(x => ({ id: `${x.type}/${x.id}`, name: x.tags.name, office: x.tags.office, website: x.tags.website ?? x.tags["contact:website"] ?? null,
  brandWikidata: x.tags["brand:wikidata"] ?? x.tags.wikidata ?? null, operator: x.tags.operator ?? null,
  city: x.tags["addr:city"] ?? null, lon: x.lon ?? x.center?.lon, lat: x.lat ?? x.center?.lat }));
await writeFile(new URL("osm-offices.json", OUT), JSON.stringify(els, null, 1));
console.log("osm offices (bbox)", els.length);
