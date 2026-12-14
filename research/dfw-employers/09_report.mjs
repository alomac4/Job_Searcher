// Build the report page (.local/dfw-research/report/index.html) plus its data files.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { role } from "./lib/classify.mjs";
const D = new URL("../../.local/dfw-research/", import.meta.url);
const R = new URL("report/", D);
await mkdir(R, { recursive: true });
const { at, coverage, employers } = JSON.parse(await readFile(new URL("employers.json", D), "utf8"));
const jobs = [];
for (const suf of ["", "-workday", "-sites", "-usajobs"]) if (existsSync(new URL(`ats-jobs${suf}.json`, D))) jobs.push(...JSON.parse(await readFile(new URL(`ats-jobs${suf}.json`, D), "utf8")));
const boards = { boards: [], polled: 0, rateLimited: [] };
for (const suf of ["", "-workday", "-sites", "-usajobs"]) if (existsSync(new URL(`ats-boards${suf}.json`, D))) {
  const b = JSON.parse(await readFile(new URL(`ats-boards${suf}.json`, D), "utf8")); boards.boards.push(...b.boards); boards.polled += b.polled; boards.rateLimited.push(...(b.rateLimited ?? []));
}
const scope = JSON.parse(await readFile(new URL("scope.json", D), "utf8"));
const lines = a => "[\n" + a.map(x => JSON.stringify(x)).join(",\n") + "\n]\n";

const emp = employers.filter(e => e.tier !== "D" && (e.tier !== "C" || e.domain)).map(e => ({
  n: e.name, d: e.domain, t: e.tier, s: e.score, w: e.why.slice(0, 4), c: e.counties.slice(0, 6), ci: e.cities.slice(0, 4), loc: e.locations,
  j: e.dfwEntryJobs, jt: e.dfwTechPmJobs, r: e.remoteEntryJobs, hj: e.histEntryJobs ?? 0, cz: e.citizenOrClearanceJobs, lv: e.lcaLevelI ?? 0, h1: e.h1bApprovals,
  emp: e.employees, cu: e.careersUrl, pl: e.platforms, ec: e.earlyCareer?.url ?? (e.earlyCareer ? e.careersUrl : null), ecp: e.earlyCareer ? 1 : 0, sj: e.sampleJobs.slice(0, 4).map(x => [x.title, x.url, x.city, x.level]) }));
const ENTRY = new Set(["entry", "intern", "entry-by-description"]);
const jb = jobs.filter(x => ENTRY.has(x.level) && role(x.title ?? "").family).map(x => ({ ...x, family: x.family && role(x.title ?? "").family ? x.family : null })).filter(x => x.family).map(x => ({ co: x.company, ti: x.title, u: x.url, city: x.dfw ? x.city : null, cty: x.county, rem: !!x.remoteUS,
  lv: x.level, f: x.family, cz: x.citizenOrClearance, p: x.published ?? null, po: x.postedOn ?? null }))
  .sort((a, b) => (b.city ? 1 : 0) - (a.city ? 1 : 0) || String(b.p ?? "").localeCompare(String(a.p ?? "")));
await writeFile(new URL("employers.json", R), lines(emp));
await writeFile(new URL("jobs.json", R), lines(jb));

const tiers = Object.fromEntries(["A", "B", "C"].map(t => [t, emp.filter(e => e.t === t).length]));
const countyCounts = scope.counties.map(c => ({ name: c.name, ring: c.ring, ab: emp.filter(e => (e.t === "A" || e.t === "B") && e.c.includes(c.name)).length }))
  .sort((a, b) => b.ab - a.ab);
const summary = {
  at, tiers, totalAll: employers.length, tierD: employers.filter(e => e.tier === "D").length, countyCounts, coverage,
  jobs: { entryDfw: jb.filter(x => x.city).length, entryRemote: jb.filter(x => !x.city && x.rem).length, citizen: jb.filter(x => x.cz).length,
    entryDfwWeek: jb.filter(x => x.city && x.p && Date.now() - Date.parse(x.p) <= 7 * 864e5).length },
  boards: { polled: boards.polled, active: boards.boards.length, rateLimited: boards.rateLimited?.length ?? 0 },
  counties: scope.counties.map(c => ({ name: c.name, ring: c.ring })),
};
const tpl = await readFile(new URL("report-template.html", import.meta.url), "utf8");
await writeFile(new URL("index.html", R), tpl.replace("/*SUMMARY*/null", JSON.stringify(summary)));
console.log({ employersInReport: emp.length, entryJobs: jb.length, ...tiers });
