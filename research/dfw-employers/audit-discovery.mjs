// Run from the repository root. Read-only comparison of two local snapshots.
import { readFileSync } from "node:fs";
const read = path => JSON.parse(readFileSync(path, "utf8"));
const { employers } = read(".local/dfw-research/employers.json");
const app = Object.values(read("sample-app/.data/employers.json"));
const domains = new Set(app.map(e => e.domain).filter(Boolean));
const boards = new Set(app.flatMap(e => e.sources.map(s => s.kind + ":" + s.token)));
const match = e => domains.has(e.domain) ? "domain" :
  (e.ats ?? []).some(a => boards.has(a)) ? "boardOnly" : "unresolved";
console.log({ researchRows: employers.length, appRows: app.length });
for (const key of ["dfwEntryJobs","remoteEntryJobs","histEntryJobs"]) {
  const rows = employers.filter(e => e[key] > 0);
  const groups = Object.groupBy(rows, match);
  console.log(key, rows.length, Object.fromEntries(Object.entries(groups).map(([k,v]) => [k,v.length])));
  if (process.argv.includes("--list")) for (const e of groups.unresolved ?? [])
    console.log(JSON.stringify({ key, name:e.name, domain:e.domain, boards:e.ats, count:e[key] }));
}
