// Federal tech jobs in DFW and remote from the official USAJOBS Search API (https://developer.usajobs.gov).
// Needs a free API key: request one at https://developer.usajobs.gov/apirequest/ and add to .env:
//   USAJOBS_API_KEY=...      USAJOBS_EMAIL=the email you registered with (USAJOBS requires it as the User-Agent)
// Without a key the step is skipped. Entry level = GS grade 9 or lower, or a Recent Graduates / Student (Pathways) hiring path.
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { location, role } from "./lib/classify.mjs";

const D = new URL("../../.local/dfw-research/", import.meta.url);
const envPath = new URL("../../.env", import.meta.url);
const env = Object.fromEntries((existsSync(envPath) ? await readFile(envPath, "utf8") : "").split(/\r?\n/)
  .map(l => l.match(/^\s*(USAJOBS_[A-Z_]+)\s*=\s*"?([^"\r\n]*)"?\s*$/)).filter(Boolean).map(m => [m[1], m[2]]));
const KEY = process.env.USAJOBS_API_KEY ?? env.USAJOBS_API_KEY, EMAIL = process.env.USAJOBS_EMAIL ?? env.USAJOBS_EMAIL;
if (!KEY || !EMAIL) { console.log("USAJOBS_API_KEY / USAJOBS_EMAIL not set in .env: skipping federal jobs"); process.exit(0); }

// OPM series: 2210 IT management, 1550 computer science, 0854 computer engineering, 1560 data science,
// 1515 operations research, 0343 management & program analysis, 1529 mathematical statistics
const SERIES = "2210;1550;0854;1560;1515;0343;1529";
const queries = [
  { LocationName: "Dallas, Texas", Radius: "60" },
  { LocationName: "Fort Worth, Texas", Radius: "40" },
  { RemoteIndicator: "True" },
];
const items = new Map();
for (const q of queries) for (let page = 1; page <= 10; page++) {
  const u = new URL("https://data.usajobs.gov/api/search");
  for (const [k, v] of Object.entries({ ...q, JobCategoryCode: SERIES, ResultsPerPage: "500", Page: String(page) })) u.searchParams.set(k, v);
  const r = await fetch(u, { headers: { Host: "data.usajobs.gov", "User-Agent": EMAIL, "Authorization-Key": KEY }, signal: AbortSignal.timeout(30000) }).catch(() => null);
  if (!r?.ok) { console.log("USAJOBS HTTP", r?.status ?? "error"); try { await r?.body?.cancel(); } catch {} break; }
  const d = await r.json(); const list = d.SearchResult?.SearchResultItems ?? [];
  for (const it of list) items.set(it.MatchedObjectId, it.MatchedObjectDescriptor);
  if (page >= Number(d.SearchResult?.UserArea?.NumberOfPages ?? 1)) break;
  await sleep(1000);
}
const at = new Date().toISOString(); const jobs = [];
for (const [id, m] of items) {
  const locs = (m.PositionLocation ?? []).map(l => l.LocationName);
  const remote = String(m.UserArea?.Details?.RemoteIndicator) === "true";
  if (remote) locs.push("Remote United States");
  const L = location(locs);
  if (!L.dfw && !L.remoteUS) continue;
  const desc = [m.QualificationSummary, m.UserArea?.Details?.JobSummary, m.UserArea?.Details?.MajorDuties?.join?.(" ")].filter(Boolean).join(" ");
  const R = role(m.PositionTitle, desc);
  const low = Number(m.UserArea?.Details?.LowGrade), paths = (m.UserArea?.Details?.HiringPath ?? []).join(",");
  const pathways = /graduates|student/i.test(paths);
  const level = pathways && /student/i.test(paths) ? "intern" : (low && low <= 9) || pathways ? "entry" : low >= 11 ? "mid-senior" : R.level;
  jobs.push({ ats: "usajobs", token: m.OrganizationName, company: `${m.OrganizationName} (${m.DepartmentName})`, id: String(m.PositionID ?? id), title: m.PositionTitle,
              url: m.PositionURI, published: m.PublicationStartDate, postedOn: null, updated: null, ...L, location: locs.join(" ; ").slice(0, 300),
              family: R.family ?? "tech", level, minYears: R.minYears, citizenOrClearance: true, grade: low ? `GS-${low}` : null, hiringPath: paths, seenAt: at });
}
const entry = x => ["entry", "intern", "entry-by-description"].includes(x.level);
const boards = [...Map.groupBy(jobs, x => x.token)].map(([tok, js]) => ({ ats: "usajobs", token: tok, name: js[0].company, totalJobs: js.length,
  dfwJobs: js.filter(x => x.dfw).length, remoteUSJobs: js.filter(x => x.remoteUS).length, relevantDfw: js.filter(x => x.dfw).length, relevantRemote: js.filter(x => !x.dfw && x.remoteUS).length,
  entryDfw: js.filter(x => x.dfw && entry(x)).length, entryRemote: js.filter(x => !x.dfw && x.remoteUS && entry(x)).length, citizenDfw: js.filter(x => x.dfw).length, at }));
await writeFile(new URL("ats-jobs-usajobs.json", D), JSON.stringify(jobs));
await writeFile(new URL("ats-boards-usajobs.json", D), JSON.stringify({ at, polled: queries.length, rateLimited: [], boards }, null, 1));
console.log(`USAJOBS: ${items.size} postings, ${jobs.length} DFW/remote; DFW entry (GS<=9 or Pathways) ${jobs.filter(x => x.dfw && entry(x)).length}`);
