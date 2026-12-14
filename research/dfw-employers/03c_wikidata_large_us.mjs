// Large companies (>=1000 employees) operating in the US per Wikidata, with official websites.
// Joined to map places by website domain in 06_merge to recognise big employers with DFW sites.
import { writeFile } from "node:fs/promises";
const D = new URL("../../.local/dfw-research/", import.meta.url);
const UA = { "User-Agent": "job-monitor-research/0.1 (personal job search tool)", Accept: "application/sparql-results+json", "Content-Type": "application/x-www-form-urlencoded" };
const query = `SELECT ?co ?coLabel ?website ?employees ?industryLabel WHERE {
  ?co wdt:P1128 ?employees . FILTER(?employees >= 1000)
  ?co wdt:P856 ?website .
  { ?co wdt:P17 wd:Q30 } UNION { ?co wdt:P159/wdt:P17 wd:Q30 } UNION { ?co wdt:P414 ?exchange }
  FILTER NOT EXISTS { ?co wdt:P576 ?dissolved }
  OPTIONAL { ?co wdt:P452 ?industry }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } }`;
const r = await fetch("https://query.wikidata.org/sparql", { method: "POST", headers: UA, body: new URLSearchParams({ query }) });
if (!r.ok) throw new Error("wikidata " + r.status + " " + (await r.text()).slice(0, 300));
const by = {};
for (const b of (await r.json()).results.bindings) {
  const q = b.co.value.split("/").pop();
  const e = by[q] ??= { qid: q, name: b.coLabel?.value, websites: [], employees: 0, industries: [] };
  if (!e.websites.includes(b.website.value)) e.websites.push(b.website.value);
  e.employees = Math.max(e.employees, Number(b.employees.value));
  if (b.industryLabel && !e.industries.includes(b.industryLabel.value)) e.industries.push(b.industryLabel.value);
}
const list = Object.values(by).filter(e => e.name && !/^Q\d+$/.test(e.name));
await writeFile(new URL("wikidata-large-companies.json", D), JSON.stringify(list));
console.log({ largeCompanies: list.length, over10k: list.filter(e => e.employees >= 10000).length });
