// Descriptive statistics for one search across all of its runs (Plan.md: "summary of most in-demand skills for a role
// search and descriptive statistics from all reports done for this role"). Pure function of stored data.
import { isRemote } from "./places.ts";
import { location } from "./classify.ts";
import { jobMatches } from "./prompt.ts";
import type { Job, Report, Search } from "./types.ts";

const STILL_OPEN_MS = 3 * 864e5;
const count = <T>(xs: T[], key: (x: T) => string | null | undefined) => {
  const m = new Map<string, number>(); for (const x of xs) { const k = key(x); if (k) m.set(k, (m.get(k) ?? 0) + 1); }
  return [...m].sort((a, b) => b[1] - a[1]);
};
const weekOf = (iso: string) => { const d = new Date(iso); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };

export function searchStats(search: Search | null, reports: Report[], jobs: Map<string, Job>, resumeSkills: string[], now = Date.now()) {
  const reported = reports.flatMap(r => r.jobs);
  const have = new Set(resumeSkills.map(s => s.toLowerCase()));
  const n = reported.length;
  const stored = reported.map(j => jobs.get(j.key)).filter((j): j is Job => !!j);
  const years = stored.map(j => j.minYears).filter((y): y is number => y != null);

  // Skills: share of reported jobs that name each one.
  const skills = count(reported.flatMap(j => [...new Set(j.keywords)]), k => k).slice(0, 30)
    .map(([skill, jobs]) => ({ skill, jobs, share: n ? Math.round((jobs / n) * 100) : 0, onResume: have.has(skill.toLowerCase()) }));

  // Weekly volume, last 12 weeks (weeks without jobs included so the trend is honest).
  const byWeek = new Map(count(reported, j => weekOf(j.firstSeenAt)));
  const weekly: { week: string; jobs: number }[] = [];
  for (let i = 11; i >= 0; i--) { const w = weekOf(new Date(now - i * 7 * 864e5).toISOString()); weekly.push({ week: w, jobs: byWeek.get(w) ?? 0 }); }

  // Open right now and matching this search, at any posting time (what the market looks like today).
  const open = search ? [...jobs.values()].filter(j => now - Date.parse(j.lastSeenAt) <= STILL_OPEN_MS && jobMatches(j, search)) : [];

  return {
    searchName: search?.name ?? reports[0]?.searchName ?? "",
    runs: reports.length, runsWithJobs: reports.filter(r => r.jobs.length).length,
    firstRun: reports.at(-1)?.createdAt ?? null, lastRun: reports[0]?.createdAt ?? null,
    jobsReported: n, companies: new Set(reported.map(j => j.company)).size,
    location: { dfw: reported.filter(j => location([j.location]).dfw).length, remote: reported.filter(j => isRemote(j.location)).length },
    byCity: count(reported.filter(j => !isRemote(j.location)), j => j.location).slice(0, 8),
    byLevel: count(reported, j => j.level), byFamily: count(reported, j => j.family),
    topCompanies: count(reported, j => j.company).slice(0, 12),
    skills,
    missing: skills.filter(s => !s.onResume).slice(0, 12),
    experience: { stated: years.length, median: median(years), upTo2: years.filter(y => y <= 2).length, threePlus: years.filter(y => y >= 3).length },
    citizenship: reported.filter(j => j.citizenOrClearance).length,
    postingTime: { exact: reported.filter(j => j.postedPrecision === "exact").length, dateOnly: reported.filter(j => j.postedPrecision === "date").length,
                   unknown: reported.filter(j => j.postedPrecision !== "exact" && j.postedPrecision !== "date").length },
    fit: (() => { const f = reported.map(j => j.fit?.score).filter((x): x is number => x != null); return { scored: f.length, median: median(f), strong: f.filter(x => x >= 70).length }; })(),
    weekly,
    openNow: { total: open.length, entry: open.filter(j => ["entry", "intern", "entry-by-description"].includes(j.level)).length,
               dfw: open.filter(j => j.dfw).length, companies: new Set(open.map(j => j.company)).size },
  };
}
