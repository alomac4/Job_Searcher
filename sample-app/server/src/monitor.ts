// Collect once across due searches, then shortlist against the shared snapshot.
import { randomUUID } from "node:crypto";
import { ADAPTERS, setWantedTitles, type RawJob } from "./adapters.ts";
import { BlockedError } from "./http.ts";
import type { HhAuth } from "./russia.ts";
import { boardEmployer } from "./boards.ts";
import { isRemote, placeMatches } from "./places.ts";
import { location, namesNonUS, role } from "./classify.ts";
import { extractKeywords, suggestions } from "./keywords.ts";
import { matchStart } from "./start-window.ts";
import { interpretPrompt, jobMatches, titleMatches } from "./prompt.ts";

import type { Store } from "./store.ts";
import type { Employer, Job, Report, ReportJob, Run, Search, Settings, Source, SourceState } from "./types.ts";

/** Title test for wordings of the current searches (set at the start of each run). */
let accept: (j:Job)=>boolean = () => false;

const CONCURRENCY = 6;
const BLOCK_HOURS = 6;
const STILL_OPEN_MS = 3 * 864e5; // a job not seen for 3 days of crawling is treated as closed
const sourceKey = (s: Source) => `${s.kind}:${s.token}`;

export interface PlannedSource { employer: Employer; source: Source; key: string; state: SourceState | undefined }

export async function plan(store: Store, settings: Settings, searches?:Search[]): Promise<PlannedSource[]> {
  const tiers = new Set(settings.tiers);
  const states = await store.sourceStates();
  const out: PlannedSource[] = [];
  const active=searches??(await store.searches()).filter(s=>s.enabled);
  for(const kind of ["hh","trudvsem"] as const) {
    if(!active.some(s=>s.market===kind||s.market==="both")) continue;
    const source={kind,token:"ru"}, key=sourceKey(source);
    const employer:Employer={id:key,name:kind==="hh"?"hh.ru":"Работа России",domain:"",tier:"A",score:0,
      dfwEmployees:null,techHub:null,why:[],sources:[source]};
    out.push({employer,source,key,state:states.get(key)});
  }
  if(active.length && active.every(s=>s.market && s.market!=="boards")) return out;
  for (const employer of (settings.boardUrls??[]).map(boardEmployer)) {
    const source=employer.sources[0]!, key=sourceKey(source);
    out.push({employer,source,key,state:states.get(key)});
  }
  for (const e of await store.listEmployers()) {
    if (!tiers.has(e.tier)) continue;
    for (const s of e.sources) { const key = sourceKey(s); out.push({ employer: e, source: s, key, state: states.get(key) }); }
  }
  // Age priorities by a bounded amount so a short run still reaches secondary sources.
  const due = (p: PlannedSource) => {
    const secondary = p.employer.startup || ["feed", "vcboard", "yc"].includes(p.source.kind);
    return (p.state?.lastPolledAt ? Date.parse(p.state.lastPolledAt) : 0) + (secondary ? 3600000 : 0);
  };
  return [...new Map(out.map(p => [p.key, p])).values()].sort((a, b) =>
    Number(a.source.kind === "workday") - Number(b.source.kind === "workday") || due(a) - due(b));
}

/** Expected run length from earlier reads; null before the first run. */
export function estimate(planned: PlannedSource[], budgetMinutes: number): { minutes: number; basis: number; fullPassMinutes: number } | null {
  const known = planned.filter(p => p.state?.durationMs != null);
  if (!known.length) return null;
  const avg = known.reduce((s, p) => s + p.state!.durationMs!, 0) / known.length;
  const full = Math.ceil(planned.reduce((s, p) => s + (p.state?.durationMs ?? avg), 0) / CONCURRENCY / 60000);
  return { minutes: Math.min(budgetMinutes, full), basis: known.length, fullPassMinutes: full };
}

function toJob(raw: RawJob, p: PlannedSource, company: string, prev: Job | undefined, at: string, baseline: boolean): Job | null {
  const loc = location(raw.locs);
  if (!loc.dfw && namesNonUS(raw.title ?? "")) loc.remoteUS = false; // "Python Developer (Chile)", "Backend Engineer, Berlin"
  const description = raw.description ?? prev?.description ?? "";
  const r = role(raw.title ?? "", description);
  const job:Job = {
    key: `${p.key}:${raw.id}`, sourceKey: p.key, employerId: p.employer.id, company: raw.company?.trim() || company, title: raw.title.trim(), url: raw.url,
    location: loc.raw, dfw: loc.dfw, city: loc.city, county: loc.county, remoteUS: loc.remoteUS,
    family: r.family ?? "other", level: r.level, minYears: r.minYears, citizenOrClearance: r.citizenOrClearance, description: description.slice(0, 20000),
    postedAt: raw.postedAt ?? prev?.postedAt ?? null, postedPrecision: raw.postedAt ? raw.postedPrecision : prev?.postedPrecision ?? "unknown",
    postedText: raw.postedText, firstSeenAt: prev?.firstSeenAt ?? at, lastSeenAt: at, baseline: prev?.baseline ?? baseline,
    keywords: description ? extractKeywords(description) : prev?.keywords ?? [],
    via: raw.via ?? prev?.via ?? null,
    startup: p.employer.startup || ["yc", "vcboard"].includes(p.source.kind),
    previousCheckAt: prev ? prev.previousCheckAt : p.state?.lastOkAt ?? null,
  };
  return accept(job) ? job : null;
}

export type RunEvents = (e: { type: string; [k: string]: unknown }) => void;
type Coverage = Report["coverage"];

export async function runMonitor(store: Store, opts: {
  hh?: HhAuth; trigger: Run["trigger"]; searches: Search[]; cacheDir: string; emit: RunEvents;
  initial?: { since: number; through: number; timezone: string };
}): Promise<Run> {
  const settings = await store.getSettings();
  const planned = (await plan(store, settings, opts.searches)).filter(p => !opts.initial || p.source.kind==="hh" || p.source.kind==="trudvsem" ||
    !p.state?.lastOkAt || !["ok", "empty"].includes(p.state.status));
  const est = estimate(planned, settings.runBudgetMinutes);
  const run: Run = { id: randomUUID(), trigger: opts.trigger, searchIds: opts.searches.map(s => s.id), startedAt: new Date().toISOString(), finishedAt: null,
                     status: "running", sourcesPlanned: planned.length, sourcesPolled: 0, sourcesFailed: 0, newJobs: 0, reportIds: [], estimateMinutes: est?.minutes ?? null, error: null };
  await store.saveRun(run);
  opts.emit({ type: "run-started", run });
  const coverage: Coverage = { sourcesPlanned: planned.length, sourcesPolled: 0, sourcesFailed: 0, sourcesBlocked: 0, sourcesDeferred: 0 };

  const check = async () => {
    const inventory = await store.jobs();
    for (const s of opts.searches) {
      const r = await evaluateSearch(store, s, run, coverage, opts.trigger === "manual", inventory.values(), opts.initial);
      if (!r) continue;
      run.reportIds.push(r.id);
      opts.emit({ type: "report", report: { id: r.id, searchId: s.id, searchName: s.name, summary: r.summary, jobs: r.jobs.length } });
    }
  };

  try {

    // Collect jobs worded the way any enabled search asks for, not only titles on the built-in tech list.
    const scopes=[...(await store.searches()).filter(s=>s.enabled && !opts.searches.some(x=>x.id===s.id)), ...opts.searches]
      .map(s=>({location:s.location,it:interpretPrompt(s.prompt,s.expansion)}));
    accept=j=>scopes.some(s=>placeMatches(j,s.location) && (titleMatches(j.title,s.it,j.family) || (!s.location.mode && j.family!=="other")));
    setWantedTitles(
      t=>{ const family=role(t).family; return scopes.some(s=>titleMatches(t,s.it,family??"other") || (!s.location.mode && !!family)); },
      loc=>scopes.some(s=>s.location.mode ? placeMatches({...loc,location:loc.raw},{...s.location,mode:"any"}) : loc.dfw||loc.remoteUS),
      scopes.some(s=>!!s.location.mode)
    );
    await crawl(store, planned, opts.initial ? Infinity : Date.now() + settings.runBudgetMinutes * 60000, run, coverage, opts, !!opts.initial);
    await check();
    const at = new Date().toISOString();
    for (const s of opts.searches) { const cur = (await store.searches()).find(x => x.id === s.id); if (cur) await store.saveSearch({ ...cur, lastRunAt: at }); }
    run.status = "done";
  } catch (e) {
    run.status = "failed"; run.error = String((e as Error).message ?? e);
  }
  run.finishedAt = new Date().toISOString();
  await store.saveRun(run);
  opts.emit({ type: "run-finished", run });
  return run;
}

async function crawl(store: Store, planned: PlannedSource[], deadline: number, run: Run, coverage: Coverage, opts: { cacheDir: string; emit: RunEvents; searches:Search[]; hh?:HhAuth }, initial: boolean) {
  const stored = await store.jobs();
  const knownBySource = new Map<string, Set<string>>();
  for (const j of stored.values()) {
    if (!j.description.trim()) continue;
    const ids = knownBySource.get(j.sourceKey) ?? new Set();
    ids.add(j.key.slice(j.sourceKey.length + 1));
    knownBySource.set(j.sourceKey, ids);
  }
  const queue = initial ? planned.filter(p => p.source.kind !== "workday") : [...planned];
  const workday = initial ? planned.filter(p => p.source.kind === "workday") : [];
  const worker = async (queue: PlannedSource[]) => {
    for (let p; (p = queue.shift());) {
      const st: SourceState = p.state ?? { key: p.key, employerId: p.employer.id, lastPolledAt: null, lastOkAt: null, status: "new", durationMs: null, jobsSeen: 0, blockedUntil: null, note: null };
      if (st.blockedUntil && Date.parse(st.blockedUntil) > Date.now()) { coverage.sourcesBlocked++; continue; }
      if (Date.now() > deadline) { coverage.sourcesDeferred++; continue; }
      const t0 = Date.now(), at = new Date().toISOString(), baseline = !st.lastOkAt;
      try {
        const res = await ADAPTERS[p.source.kind](p.source, { searches:opts.searches, hh:p.source.kind==="hh"?opts.hh:undefined, known: knownBySource.get(p.key) ?? new Set(), cacheDir: opts.cacheDir, deadline, initial });
        // Startups known only from their board carry the board token as name ("openai"): prefer the board's own name.
        const tokenName = !p.employer.domain && p.employer.name.toLowerCase() === p.source.token.toLowerCase();
        const company = (tokenName && res.name) || p.employer.name || res.name || p.employer.domain;
        const jobs: Job[] = [];
        for (const raw of res.jobs) {
          const prev = stored.get(`${p.key}:${raw.id}`);
          const j = toJob(raw, p, company, prev, at, baseline); if (!j) continue;
          jobs.push(j); if (!prev) run.newJobs++;
        }
        await store.upsertJobs(jobs);
        for (const j of jobs) stored.set(j.key, j);
        const incomplete = !!res.note && !res.note.startsWith("read less than");
        Object.assign(st, { lastPolledAt: at, lastOkAt: res.note ? st.lastOkAt : at, status: incomplete ? "partial" : res.total ? "ok" : "empty", durationMs: Date.now() - t0, jobsSeen: jobs.length, blockedUntil: null, note: res.note ?? null });
        if (incomplete) coverage.sourcesDeferred++;
        else { run.sourcesPolled++; coverage.sourcesPolled++; }
      } catch (e) {
        const isBlock = e instanceof BlockedError;
        if (isBlock) coverage.sourcesBlocked++; else { run.sourcesFailed++; coverage.sourcesFailed++; }
        Object.assign(st, { lastPolledAt: at, status: isBlock ? "blocked" : "error", durationMs: Date.now() - t0, note: String((e as Error).message ?? e),
                            blockedUntil: isBlock ? new Date(Date.now() + BLOCK_HOURS * 3600e3).toISOString() : null });
      }
      await store.saveSourceState(st);
      opts.emit({ type: "run-progress", runId: run.id, polled: coverage.sourcesPolled + coverage.sourcesFailed + coverage.sourcesBlocked + coverage.sourcesDeferred, planned: planned.length, employer: p.employer.name, newJobs: run.newJobs });
    }
  };
  await Promise.all([...Array.from({ length: CONCURRENCY }, () => worker(queue)), worker(workday)]);
}

/** Jobs matching a search inside its time period (without the repeat rule). Used for reports and the live preview. */
export function freshMatches(jobs: Iterable<Job>, s: Search | (Omit<Search, "id"> & { id?: string }), now = Date.now()) {
  const windowMs = s.postedWithinHours * 3600e3, out: { job: Job; freshness: ReportJob["freshness"] }[] = [];
  const since = s.startDate ? Date.parse(s.startDate) : null;
  const last = s.lastRunAt ? Date.parse(s.lastRunAt) : now;
  for (const j of jobs) {
    if (now - Date.parse(j.lastSeenAt) > STILL_OPEN_MS || !jobMatches(j, s)) continue;
    const seen = Date.parse(j.firstSeenAt);
    // An outage can span multiple successful search runs on other boards.
    const previous = s.lastRunAt && seen >= last && j.previousCheckAt
      ? Math.max(Date.parse(s.createdAt) - windowMs, Date.parse(j.previousCheckAt)) : last;
    const floor = since ?? Math.min(now - windowMs, last, previous);
    if (since === null && j.postedPrecision === "date" && j.postedAt && windowMs >= 864e5) {
      const day = (time: number) => new Date(time).toLocaleDateString("en-CA", {timeZone:/^(hh|trudvsem):/.test(j.sourceKey)?"Europe/Moscow":"America/Chicago"});
      if (j.postedAt > day(floor) && j.postedAt <= day(now)) out.push({ job:j, freshness:"posted-since-date" });
      continue;
    }
    if (j.postedAt && (j.postedPrecision === "exact" || (since !== null && j.postedPrecision === "date"))) {
      const posted = Date.parse(j.postedAt);
      if (posted >= floor && posted <= now) out.push({ job: j, freshness: since !== null ? "posted-since-date" : "posted-within-window" });
      continue;
    }
    if (j.baseline || seen < floor || seen > now) continue;
    if (j.postedAt && Date.parse(j.postedAt) + 864e5 <= floor) continue;
    out.push({ job: j, freshness: "first-seen-within-window" });
  }
  return out;
}

export function toReportJob(j: Job, freshness: ReportJob["freshness"], resumeSkills: string[]): ReportJob {
  const have = new Set(resumeSkills.map(s => s.toLowerCase()));
  return { key: j.key, company: j.company, title: j.title, url: j.url, location: j.location || (j.dfw ? `${j.city ?? "DFW"}, TX` : j.remoteUS ? "Remote (US)" : "Location unspecified"), family: j.family, level: j.level,
    postedAt: j.postedAt, postedPrecision: j.postedPrecision, postedText: j.postedText, firstSeenAt: j.firstSeenAt, freshness, keywords: j.keywords,
    missingKeywords: j.keywords.filter(k => !have.has(k.toLowerCase())), citizenOrClearance: j.citizenOrClearance, via: j.via ?? null, startup:j.startup };
}

/** The same posting found on the employer's own board and on an aggregator: keep the first one (own boards sort first). */
type Listing = { company: string; title: string; location: string; key?: string; via?: string | null; url?: string };
export function dedupe<T extends Listing>(jobs: T[], previous: Listing[] = []): T[] {
  const norm = (x: string) => x.toLowerCase().replace(/\b(inc|llc|corp|corporation|ltd)\b\.?/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const signature = (j: Listing) => [j.company, j.title, j.location].map(norm).join("|");
  const urls = new Set(previous.map(j => j.url).filter(Boolean));
  const seen = new Set(previous.map(signature));
  return jobs.filter(j => {
    // Distinct direct requisitions can share all three display fields.
    const k = signature(j);
    if ((j.url && urls.has(j.url)) || ((j.via || !j.key) && seen.has(k))) return false;
    if (j.url) urls.add(j.url);
    seen.add(k);
    return true;
  });
}

async function evaluateSearch(store: Store, s: Search, run: Run, coverage: Coverage, allowEmpty: boolean, inventory: Iterable<Job>,
  initial?: { since: number; through: number; timezone: string }): Promise<Report | null> {
  const previous = (await store.reports()).filter(r => r.searchId === s.id).flatMap(r => r.jobs);
  const reported = new Set(previous.map(j => j.key));
  const skills = (await store.getResume())?.profile.skills ?? [];
  const localDate = (time: number) => new Intl.DateTimeFormat("en-CA", { timeZone: initial?.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(time);
  const fromDate = initial && localDate(initial.since), throughDate = initial && localDate(initial.through);
  const matches = initial ? Array.from(inventory).filter(j => {
    if (!j.postedAt || !jobMatches(j, s)) return false;
    if (j.postedPrecision === "date") return j.postedAt > fromDate! && j.postedAt <= throughDate!;
    const timestamp = Date.parse(j.postedAt);
    return j.postedPrecision === "exact" && timestamp >= initial.since && timestamp <= initial.through;
  }).map(job => ({job, freshness: "posted-since-date" as const})) : freshMatches(inventory, s);
  const priority = (j: ReportJob) => Number(isRemote(j.location)) * 2 + Number(!!j.startup);
  const start=interpretPrompt(s.prompt,s.expansion).start;
  const picked = dedupe(matches.filter(m => !reported.has(m.job.key)).map(m => {
    const result = toReportJob(m.job, m.freshness, skills);
    if (start) result.startEvidence = matchStart(m.job.title,m.job.description,start) ?? undefined;
    return result;
  })
    .sort((a, b) => Number(!!a.via) - Number(!!b.via) || String(b.postedAt ?? b.firstSeenAt).localeCompare(String(a.postedAt ?? a.firstSeenAt))), previous)
    .sort((a, b) => priority(a) - priority(b) || String(b.postedAt ?? b.firstSeenAt).localeCompare(String(a.postedAt ?? a.firstSeenAt)));
  if (!picked.length && !allowEmpty) return null;
  const remote = picked.filter(j => isRemote(j.location)).length;
  const top = [...new Set(picked.map(j => j.company))].slice(0, 3).join(", ");
  const summary = s.market && s.market!=="boards" ? `«${s.name}» · Новых вакансий — ${picked.length}, удалённых — ${remote}. Проверено источников — ${coverage.sourcesPolled}/${coverage.sourcesPlanned}.` : picked.length
    ? `${picked.length} new job${picked.length > 1 ? "s" : ""} for “${s.name}” (${remote} remote)${top ? ` at ${top}${picked.length > 3 ? " and others" : ""}` : ""}.`
    : `No new jobs for “${s.name}”. ${coverage.sourcesPolled}/${coverage.sourcesPlanned} sources checked.`;
  const { id, name, enabled, createdAt, updatedAt, lastRunAt, ...spec } = s;
  const report: Report = { id: randomUUID(), searchId: s.id, searchName: s.name, spec, runId: run.id, createdAt: new Date().toISOString(), summary, jobs: picked,
                           keywordSuggestions: suggestions(picked, skills), coverage: { ...coverage } };
  await store.addReport(report);
  return report;
}
