// Enrich brands seen on the map (Overture brand.wikidata + OSM brand:wikidata) with Wikidata
// employee counts, industry, official website and parent organization.
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
const D = new URL("../../.local/dfw-research/", import.meta.url);
const UA = { "User-Agent": "job-monitor-research/0.1 (personal job search tool)", Accept: "application/sparql-results+json", "Content-Type": "application/x-www-form-urlencoded" };
const ov = JSON.parse(await readFile(new URL("overture-employers.json", D), "utf8"));
const osm = JSON.parse(await readFile(new URL("osm-offices.json", D), "utf8"));
const qids = [...new Set([...ov.map(p => p.brandWikidata), ...osm.map(o => o.brandWikidata)].filter(q => /^Q\d+$/.test(q ?? "")))];
const out = {};
for (let i = 0; i < qids.length; i += 200) {
  const values = qids.slice(i, i + 200).map(q => "wd:" + q).join(" ");
  const query = `SELECT ?b ?bLabel ?website ?employees ?industryLabel ?parent ?parentLabel ?parentEmployees WHERE {
    VALUES ?b { ${values} }
    OPTIONAL { ?b wdt:P856 ?website } OPTIONAL { ?b wdt:P1128 ?employees } OPTIONAL { ?b wdt:P452 ?industry }
    OPTIONAL { ?b wdt:P749 ?parent . OPTIONAL { ?parent wdt:P1128 ?parentEmployees } }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } }`;
  const r = await fetch("https://query.wikidata.org/sparql", { method: "POST", headers: UA, body: new URLSearchParams({ query }) });
  if (!r.ok) { console.log("batch failed", i, r.status); await r.body?.cancel(); continue; }
  for (const b of (await r.json()).results.bindings) {
    const q = b.b.value.split("/").pop();
    const e = out[q] ??= { qid: q, name: b.bLabel?.value, websites: [], employees: null, industries: [], parent: null, parentName: null };
    if (b.website && !e.websites.includes(b.website.value)) e.websites.push(b.website.value);
    if (b.employees) e.employees = Math.max(e.employees ?? 0, Number(b.employees.value));
    if (b.parentEmployees) e.employees = Math.max(e.employees ?? 0, Number(b.parentEmployees.value));
    if (b.industryLabel && !e.industries.includes(b.industryLabel.value)) e.industries.push(b.industryLabel.value);
    if (b.parent) { e.parent = b.parent.value.split("/").pop(); e.parentName = b.parentLabel?.value; }
  }
  await sleep(1000);
}
await writeFile(new URL("wikidata-brands.json", D), JSON.stringify(out, null, 1));
const vals = Object.values(out);
console.log({ brandQids: qids.length, resolved: vals.length, withEmployees: vals.filter(v => v.employees).length, over5000: vals.filter(v => v.employees >= 5000).length });
