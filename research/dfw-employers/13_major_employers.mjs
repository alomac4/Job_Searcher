// Top-down check of DFW's largest employers: does each one run a tech hub / hire tech/PM in DFW, and do we read its jobs?
// Order: Dallas Regional Chamber top employers by DFW headcount band, then other 1,000+ employee companies with DFW sites,
// then 500+. Writes major-employers-check.json / .csv and prints the gaps (employers whose jobs we cannot read yet).
import { readFile, writeFile } from "node:fs/promises";
const D = new URL("../../.local/dfw-research/", import.meta.url);
const major = JSON.parse(await readFile(new URL("data/dfw-major-employers.json", import.meta.url), "utf8"));
const { employers } = JSON.parse(await readFile(new URL("employers.json", D), "utf8"));
const byDomain = new Map(employers.filter(e => e.domain).map(e => [e.domain, e]));
// Domains whose job listings were read by any poller, even when none were DFW tech/PM.
const readDomains = new Set();
try { for (const h of JSON.parse(await readFile(new URL("ats-boards-sites.json", D), "utf8")).hosts) if (h.status === "ok") readDomains.add(h.domain); } catch {}

const READABLE = /^(greenhouse|lever|ashby|site|usajobs)/; // job sources we actually poll (Workday is rate-limited)
function check(e, band, ring) {
  const readers = [...new Set((e.ats ?? []).map(a => a.split(":")[0]))];
  const jobsRead = readers.some(r => READABLE.test(r)) || (e.dfwTechPmJobs ?? 0) > 0 || readDomains.has(e.domain);
  const lca = e.lcaFilings ?? 0;
  const hub = e.techHub || (e.dfwTechPmJobs ?? 0) >= 10 || lca >= 5;
  const verdict = hub ? "tech hub in DFW"
    : (e.dfwTechPmJobs || lca || e.earlyCareer) ? "hires tech/PM in DFW"
    : jobsRead ? "no DFW tech/PM jobs seen"
    : "unknown: jobs not read";
  const platforms = e.platforms ?? [];
  const next = jobsRead ? (e.dfwEntryJobs ? "" : e.earlyCareer ? "watch program page" : "")
    : !e.careersUrl ? "careers page not found yet (08)"
    : platforms.includes("workday") ? "Workday (rate-limited)"
    : platforms.length ? `site not readable (${platforms.join("/")})` : "careers page has no known platform";
  return { ring, band, name: e.name, domain: e.domain, tier: e.tier, verdict, techHub: e.techHub ?? null, dfwTechPmJobs: e.dfwTechPmJobs ?? 0,
           dfwEntryJobs: e.dfwEntryJobs ?? 0, lcaFilings: lca, earlyCareer: e.earlyCareer?.url ?? null, careersUrl: e.careersUrl ?? null,
           platforms, jobsRead, next, sampleJobs: (e.sampleJobs ?? []).slice(0, 3).map(j => j.title) };
}
const rows = [], used = new Set();
for (const [name, band, , dom, aka = []] of major.employers) {
  const e = [dom, ...aka].map(d => byDomain.get(d)).find(Boolean) ?? employers.find(x => x.name === name);
  if (!e) { rows.push({ ring: "chamber", band, name, domain: dom, tier: null, verdict: "not in data", next: "check merge" }); continue; }
  if (used.has(e)) continue; used.add(e);
  rows.push(check(e, band, "chamber"));
}
// Move down: other large companies with a DFW presence, by global headcount.
const rest = employers.filter(e => !used.has(e) && e.domain && (e.employees ?? 0) >= 500 && (e.locations >= 1 || e.dfwTechPmJobs || e.sources.includes("wikidata-hq")))
  .sort((a, b) => b.employees - a.employees);
for (const e of rest) rows.push(check(e, e.employees >= 1000 ? 1000 : 500, e.employees >= 1000 ? "1k+ (global headcount)" : "500+ (global headcount)"));

await writeFile(new URL("major-employers-gaps.json", D), JSON.stringify([...new Set(rows.filter(r => r.domain && /not found yet|no known platform/.test(r.next ?? "")).map(r => r.domain))]));
await writeFile(new URL("major-employers-check.json", D), JSON.stringify(rows, null, 1));
const cols = ["ring", "band", "name", "domain", "tier", "verdict", "dfwTechPmJobs", "dfwEntryJobs", "lcaFilings", "techHub", "earlyCareer", "careersUrl", "platforms", "next"];
await writeFile(new URL("major-employers-check.csv", D), [cols.join(","), ...rows.map(r => cols.map(c => `"${String(Array.isArray(r[c]) ? r[c].join("/") : r[c] ?? "").replace(/"/g, '""')}"`).join(","))].join("\n"));

const count = (rs, k) => Object.entries(rs.reduce((m, r) => (m[r[k]] = (m[r[k]] ?? 0) + 1, m), {})).map(([a, b]) => `${a}: ${b}`).join(", ");
for (const ring of [...new Set(rows.map(r => r.ring))]) {
  const rs = rows.filter(r => r.ring === ring);
  console.log(`\n== ${ring} (${rs.length}) -> ${count(rs, "verdict")}`);
  console.log("   gaps: " + count(rs.filter(r => r.next), "next"));
}
console.log("\nChamber employers whose DFW tech hiring is still unknown:");
for (const r of rows.filter(r => r.ring === "chamber" && /unknown|not in data/.test(r.verdict))) console.log(`  ${r.band}+ ${r.name} (${r.domain}) -> ${r.next}`);
