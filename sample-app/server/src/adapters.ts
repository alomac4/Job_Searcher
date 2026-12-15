// Source adapters: read an employer's public job listings directly from where the employer publishes them.
//   greenhouse / lever / ashby  public job-board APIs (startups and many mid-size companies)
//   workday                     public candidate API, one global 15 s gate (Workday rate-limits across all tenants)
//   oracle                      Oracle Recruiting Cloud candidate REST API (JPMorgan, TI, Nokia...)
//   sitemap                     any career site that lists jobs in its sitemap and marks pages up with schema.org
//                               JobPosting (Phenom, Radancy, Avature, iCIMS, SuccessFactors RMK...): Capital One, Citi,
//                               Schwab, Toyota, State Farm, McKesson...
// Adapters fetch details only for jobs they have not stored before (`known`), so repeat runs stay cheap.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { get, getJson, robots, allowed, hostOf } from "./http.ts";
import { location, role, stripHtml } from "./classify.ts";
import { russianJobs, type HhAuth } from "./russia.ts";
import type { Search, Source, PostedPrecision } from "./types.ts";

export interface RawJob {
  id: string; title: string; url: string; locs: (string | null | undefined)[]; description: string | null; // null = not fetched (known job)
  postedAt: string | null; postedPrecision: PostedPrecision; postedText: string | null;
  company?: string;  // aggregators (VC boards, feeds): the hiring company of this posting
  via?: string;      // aggregator to credit
}
export interface PollContext { searches?: Search[]; hh?: HhAuth; known: Set<string>; cacheDir: string; deadline: number; initial?: boolean }
export interface PollResult { name?: string; jobs: RawJob[]; total: number; note?: string }

export function precisionOf(s: string | number | null | undefined): { postedAt: string | null; postedPrecision: PostedPrecision } {
  if (s == null || s === "") return { postedAt: null, postedPrecision: "unknown" };
  if (typeof s === "number") return { postedAt: new Date(s).toISOString(), postedPrecision: "exact" };
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { postedAt: s, postedPrecision: "date" };
  if (/T\d{2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/.test(s) && !Number.isNaN(Date.parse(s))) return { postedAt: new Date(s).toISOString(), postedPrecision: "exact" };
  const d = s.match(/^\d{4}-\d{2}-\d{2}/)?.[0]; // a time without a zone is not exact
  return d ? { postedAt: d, postedPrecision: "date" } : { postedAt: null, postedPrecision: "unknown" };
}
/** Extra titles worth reading: the wordings of the user's searches ("Reporting Specialist"), set before each crawl. */
let relevantTitle = (t:string) => !!role(t).family;
let wantedPlace = (l: ReturnType<typeof location>) => l.dfw || l.remoteUS;
let general = false;
export function setWantedTitles(fn:(title:string)=>boolean,places?:typeof wantedPlace,allRegions=false) {
  relevantTitle=places ? fn : t=>!!role(t).family || fn(t);
  wantedPlace=places ?? (l=>l.dfw||l.remoteUS);
  general=allRegions;
}
const relevantPlace = (locs:(string|null|undefined)[]) => wantedPlace(location(locs));

// ---------------------------------------------------------------- Greenhouse / Lever / Ashby
async function greenhouse(s: Source, ctx: PollContext): Promise<PollResult> {
  const base = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(s.token)}`;
  const lite = await getJson(`${base}/jobs`, { gapMs: 300 });
  if (!lite?.jobs) return { jobs: [], total: 0, note: "board not found" };
  const needContent = lite.jobs.some((j: any) => !ctx.known.has(String(j.id)) && relevantTitle(j.title ?? "") && relevantPlace([j.location?.name]));
  const full = needContent ? await getJson(`${base}/jobs?content=true`, { gapMs: 300 }) : null;
  const meta = await getJson(base, { gapMs: 300 });
  return { name: meta?.name, total: lite.jobs.length, jobs: (full?.jobs ?? lite.jobs).map((j: any) => ({
    id: String(j.id), title: j.title, url: j.absolute_url, locs: [j.location?.name, ...(j.offices ?? []).map((o: any) => o.location ?? o.name)],
    description: full ? stripHtml(j.content) : null, ...precisionOf(j.first_published), postedText: null })) };
}

async function lever(s: Source): Promise<PollResult> {
  let d = await getJson(`https://api.lever.co/v0/postings/${encodeURIComponent(s.token)}?mode=json`, { gapMs: 300 });
  if (!Array.isArray(d)) d = await getJson(`https://api.eu.lever.co/v0/postings/${encodeURIComponent(s.token)}?mode=json`, { gapMs: 300 });
  if (!Array.isArray(d)) return { jobs: [], total: 0, note: "board not found" };
  return { total: d.length, jobs: d.map((j: any) => ({ id: j.id, title: j.text, url: j.hostedUrl, description: j.descriptionPlain ?? "",
    locs: [j.categories?.location, ...(j.categories?.allLocations ?? []), j.workplaceType === "remote" ? "Remote " + (j.country ?? "") : j.workplaceType === "hybrid" ? "Hybrid" : j.country],
    ...precisionOf(j.createdAt ?? null), postedText: null })) };
}

async function ashby(s: Source): Promise<PollResult> {
  const d = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(s.token)}`, { gapMs: 300 });
  if (!d?.jobs) return { jobs: [], total: 0, note: "board not found" };
  const jobs = d.jobs.filter((j: any) => j.isListed !== false);
  return { name: d.organizationName, total: jobs.length, jobs: jobs.map((j: any) => {
    const pa = j.address?.postalAddress;
    return { id: j.id, title: j.title, url: j.jobUrl, description: j.descriptionPlain ?? "", ...precisionOf(j.publishedAt), postedText: null,
      locs: [j.location, ...(j.secondaryLocations ?? []).map((x: any) => x.location), j.isRemote ? "Remote " + (pa?.addressCountry ?? "") : j.workplaceType === "Hybrid" ? "Hybrid" : pa?.addressCountry,
             pa ? `${pa.addressLocality ?? ""}, ${pa.addressRegion ?? ""}` : null] };
  }) };
}

// ---------------------------------------------------------------- Workday
function facetValues(facets: any[], out: any[] = []): any[] {
  for (const f of facets ?? []) for (const v of f.values ?? []) { if (v.facetParameter) facetValues([v], out); else out.push({ param: f.facetParameter, ...v }); }
  return out;
}
async function workday(s: Source, ctx: PollContext): Promise<PollResult> {
  const [tenant, wd, site] = s.token.split("|");
  const base = `https://${tenant}.${wd}.myworkdayjobs.com/wday/cxs/${tenant}/${site}`;
  const first = await getJson(`${base}/jobs`, { body: { appliedFacets: {}, limit: 1, offset: 0, searchText: "" } });
  if (!first) return { jobs: [], total: 0, note: "site not found" };
  // Only use individual facets when the provider supplies a useful location filter.
  const facets = facetValues(first.facets).filter(v => /location/i.test(v.param ?? "") && v.count > 0);
  let wanted = facets.filter(v=>relevantPlace([v.descriptor]));
  if (general && (!wanted.length || wanted.length === facets.length)) wanted=[{}];
  const seen = new Map<string, any>();
  for (const v of wanted) for (let p = 0; p < 10 && Date.now() < ctx.deadline; p++) {
    const d = await getJson(`${base}/jobs`, { body: { appliedFacets: v.param ? { [v.param]: [v.id] } : {}, limit: 20, offset: p * 20, searchText: "" } });
    if (!d?.jobPostings?.length) break;
    for (const j of d.jobPostings) if (!seen.has(j.externalPath)) seen.set(j.externalPath, { ...j, facetLoc: v.descriptor });
    if ((p + 1) * 20 >= (d.total ?? 0)) break;
  }
  const jobs: RawJob[] = [];
  for (const j of seen.values()) {
    const id = j.bulletFields?.[0] ?? j.externalPath;
    let info: any = null;
    if (!ctx.known.has(id) && relevantTitle(j.title ?? "") && Date.now() < ctx.deadline) info = (await getJson(`${base}${j.externalPath}`))?.jobPostingInfo ?? null;
    jobs.push({ id, title: j.title, url: info?.externalUrl ?? `https://${tenant}.${wd}.myworkdayjobs.com/${site}${j.externalPath}`,
      locs: [j.facetLoc, j.locationsText, info?.location, ...(info?.additionalLocations ?? []), info?.remoteType === "Fully Remote" ? "Remote" : null],
      description: info ? stripHtml(info.jobDescription) : null, ...precisionOf(info?.startDate ?? null), postedText: j.postedOn ?? null });
  }
  return { total: first.total ?? jobs.length, jobs };
}

// ---------------------------------------------------------------- Oracle Recruiting Cloud
async function oracle(s: Source, ctx: PollContext): Promise<PollResult> {
  const api = `https://${s.token}/hcmRestApi/resources/latest`;
  const sites = [...new Set([s.site, s.careersUrl?.match(/\/sites\/(CX_?\d*)\b/i)?.[1], "CX_1", "CX"].filter(Boolean) as string[])];
  const list = (site: string, offset: number) => getJson(`${api}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=${site},limit=100,offset=${offset},sortBy=POSTING_DATES_DESC`, { gapMs: 1000 });
  let site: string | null = null, first: any = null;
  for (const x of sites) { const d = await list(x, 0); if (d?.items?.[0]?.TotalJobsCount > 0) { site = x; first = d.items[0]; break; } }
  if (!site) return { jobs: [], total: 0, note: "no Oracle career site" };
  const total = first.TotalJobsCount, reqs = [...first.requisitionList];
  // Sorted newest first: a monitor only needs the first pages; older postings were read on earlier runs.
  for (let p = 1; reqs.length < total && p < 10 && Date.now() < ctx.deadline; p++) {
    const page = (await list(site, p * 100))?.items?.[0]?.requisitionList ?? [];
    if (!page.length) break; reqs.push(...page);
    if (!ctx.initial && page.every((q: any) => ctx.known.has(String(q.Id)))) break;
  }
  const jobs: RawJob[] = [];
  for (const q of reqs) {
    const locs = [q.PrimaryLocation, ...(q.secondaryLocations ?? []).map((x: any) => x.Name)];
    if (/remote/i.test(q.WorkplaceType ?? q.WorkplaceTypeCode ?? "")) locs.push("Remote " + (q.PrimaryLocationCountry === "US" ? "United States" : q.PrimaryLocationCountry ?? ""));
    if (!relevantTitle(q.Title) || !relevantPlace(locs)) continue;
    let description: string | null = null;
    if (!ctx.known.has(String(q.Id)) && Date.now() < ctx.deadline) {
      const it = (await getJson(`${api}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${q.Id}%22,siteNumber=${site}`, { gapMs: 1000 }))?.items?.[0];
      description = stripHtml([it?.ExternalDescriptionStr, it?.ExternalQualificationsStr, it?.ExternalResponsibilitiesStr].filter(Boolean).join(" ") || q.ShortDescriptionStr);
    }
    jobs.push({ id: String(q.Id), title: q.Title, url: `https://${s.token}/hcmUI/CandidateExperience/en/sites/${site}/job/${q.Id}`, locs, description,
      ...precisionOf(q.PostedDate ?? null), postedText: null });
  }
  return { total, jobs };
}

// ---------------------------------------------------------------- sitemap + schema.org JobPosting
const JOB_URL = /\/(job|jobs|job-detail|jobdetail|jobdetails|job-description|details|position|positions|vacancy|vacancies|requisition|opening|careers\/job)s?\/[^?#]*[A-Za-z0-9]/i;
const NOT_JOB = /\/(search|category|categories|location|locations|team|teams|events?|blog|news|article|benefits|life|culture|faq|talent-?community|saved|apply|login|join)(\/|$)|search-jobs|job-search|jobs\/?$/i;
const SKIP_CHILD = /(blog|news|article|event|category|categor|location|search_quer|search-quer|page|content|static|image|video|team|benefit)/i;
const MAX_SITEMAPS = 40, MAX_PAGES_PER_RUN = 60, REFRESH_MS = 7 * 864e5;

function slugText(url: string): string {
  let p: string; try { p = decodeURIComponent(new URL(url).pathname); } catch { return ""; }
  const segs = p.split("/").filter(x => x && !/^(job|jobs|details?|us|en|en-us|en_us|global|careers?|jobdetail|position)$/i.test(x));
  return (segs.filter(x => /[a-z]{3,}/i.test(x)).sort((a, b) => b.length - a.length)[0] ?? "").replace(/[-_+]+/g, " ").replace(/\.html?$/i, "").trim();
}
// Radancy: /job/{city}/{title}/{org}/{id}; SuccessFactors RMK: /job/{City}-{Title}-{ST}-{zip}/{id}/ - skip other cities before fetching.
function slugLocationOk(url: string): boolean {
  let segs: string[]; try { segs = decodeURIComponent(new URL(url).pathname).split("/").filter(Boolean); } catch { return true; }
  const i = segs.findIndex(x => /^job$/i.test(x));
  if (i >= 0 && segs.length >= i + 5 && /^\d+$/.test(segs.at(-1)!) && /^\d+$/.test(segs.at(-2)!)) {
    const city = segs[i + 1]!.replace(/-/g, " ");
    return /remote|virtual|anywhere|united states|multiple|texas|work from home|nationwide|hybrid/i.test(city) || location([city + ", TX"]).dfw;
  }
  const rmk = segs.find(x => /-[A-Z]{2}(-\d{5})?$/.test(x) && /^[A-Z]/.test(x));
  return !(rmk && !/-TX(-\d{5})?$/.test(rmk) && !/remote/i.test(rmk));
}
function jobPostings(html: string): any[] {
  const out: any[] = [];
  for (const m of html.matchAll(/<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: any; try { data = JSON.parse(m[1]!.trim().replace(/^<!\[CDATA\[|\]\]>$/g, "")); } catch { try { data = JSON.parse(m[1]!.replace(/[\u0000-\u001f]+/g, " ")); } catch { continue; } }
    const stack = [data];
    while (stack.length) {
      const x = stack.pop(); if (!x || typeof x !== "object") continue;
      if (Array.isArray(x)) { stack.push(...x); continue; }
      if ([].concat(x["@type"] ?? []).some((v: string) => /JobPosting/i.test(v))) out.push(x);
      if (x["@graph"]) stack.push(x["@graph"]);
    }
  }
  return out;
}
const str = (v: any): string => typeof v === "string" ? v : v?.name ?? v?.["@value"] ?? (v ? String(Object.values(v)[0] ?? "") : "");
function postingLocations(p: any): string[] {
  const locs: string[] = [];
  for (const l of [].concat(p.jobLocation ?? []) as any[]) {
    const a = l?.address ?? l; if (!a) continue;
    locs.push(typeof a === "string" ? a : [str(a.addressLocality), str(a.addressRegion), str(a.addressCountry)].filter(Boolean).join(", ") || str(l.name));
  }
  if (/telecommute/i.test(JSON.stringify(p.jobLocationType ?? ""))) locs.push("Remote " + ([].concat(p.applicantLocationRequirements ?? []).map(str).join(" ") || ""));
  return locs.filter(Boolean);
}

interface CacheEntry { lastmod: string | null; at: string; skip?: string; job?: RawJob | null }

async function sitemap(s: Source, ctx: PollContext): Promise<PollResult> {
  const host = s.token, rules = await robots(host);
  if (!rules) return { jobs: [], total: 0, note: "unreachable" };
  const gapMs = Math.max(1500, rules.delaySec * 1000);
  // 1. job URLs from the sitemaps
  const queue = rules.sitemaps.filter(x => hostOf(x)).slice(0, MAX_SITEMAPS);
  if (!queue.length) queue.push(`https://${host}/sitemap.xml`, `https://${host}/sitemap_index.xml`);
  const seen = new Set<string>(), urls = new Map<string, string | null>(); let fetched = 0;
  while (queue.length && fetched < MAX_SITEMAPS) {
    const sm = queue.shift()!; if (seen.has(sm)) continue; seen.add(sm); fetched++;
    const r = await get(sm, { gapMs, accept: "application/xml,text/xml,*/*;q=0.5" });
    const t = r.text ?? ""; if (!/<(urlset|sitemapindex)\b/i.test(t.slice(0, 5000))) continue;
    if (/<sitemapindex\b/i.test(t)) {
      const kids = [...t.matchAll(/<sitemap>[\s\S]*?<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map(m => stripHtml(m[1])).filter(k => hostOf(k));
      const jobKids = kids.filter(k => /job|posting|position|requisition|career/i.test(k));
      queue.push(...(jobKids.length ? jobKids : kids.filter(k => !SKIP_CHILD.test(new URL(k).pathname))));
      continue;
    }
    for (const m of t.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
      const loc = m[1]!.match(/<loc>\s*([^<\s]+)\s*<\/loc>/i)?.[1]; if (!loc) continue;
      const u = stripHtml(loc); let path: string; try { path = new URL(u).pathname; } catch { continue; }
      if (JOB_URL.test(path) && !NOT_JOB.test(path)) urls.set(u, m[1]!.match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i)?.[1] ?? null);
    }
  }
  if (!urls.size) return { jobs: [], total: 0, note: "no job sitemap" };
  // 2. fetch only new tech/PM job pages, newest first; everything read before comes from the cache
  await mkdir(ctx.cacheDir, { recursive: true });
  const cachePath = `${ctx.cacheDir}/${host.replace(/[^a-z0-9.-]/gi, "_")}.json`;
  const cache: Record<string, CacheEntry> = existsSync(cachePath) ? JSON.parse(await readFile(cachePath, "utf8")) : {};
  const next: Record<string, CacheEntry> = {}, todo: [string, string | null][] = [];
  const now = () => new Date().toISOString();
  for (const [u, lm] of urls) {
    const c = cache[u];
    if (c && c.skip!=="title" && !(general && (c.skip==="location" || c.job===null)) && ((lm && c.lastmod === lm) || Date.now() - Date.parse(c.at) < REFRESH_MS)) { next[u] = c; continue; }
    const slug = slugText(u);
    if (!general && !slugLocationOk(u)) next[u] = { lastmod: lm, at: now(), skip: "location" };
    else if (slug && !relevantTitle(slug)) next[u] = { lastmod: lm, at: now(), skip: "title" };
    else if (!allowed(rules, u)) next[u] = { lastmod: lm, at: now(), skip: "robots" };
    else todo.push([u, lm]);
  }
  todo.sort((a, b) => String(b[1] ?? "").localeCompare(String(a[1] ?? "")));
  let pages = 0, noLd = 0, note: string | undefined;
  for (const [u, lm] of todo.slice(0, MAX_PAGES_PER_RUN)) {
    if (Date.now() > ctx.deadline) { note = "run budget reached"; break; }
    let r; try { r = await get(u, { gapMs, accept: "text/html,*/*;q=0.8", max: 3e6 }); } catch (e) { note = String((e as Error).message); break; } // 403/429: stop this host
    pages++;
    if (r.status === 404 || r.status === 410) { next[u] = { lastmod: lm, at: now(), skip: "gone" }; continue; }
    if (!r.text) continue;
    const p = jobPostings(r.text)[0];
    if (!p) { noLd++; next[u] = { lastmod: lm, at: now(), skip: "no-jsonld" }; if (noLd >= 8 && noLd === pages) { note = "pages carry no JobPosting data"; break; } continue; }
    const title = stripHtml(p.title ?? p.name ?? r.text.match(/<title>([^<]*)/i)?.[1] ?? "");
    const job: RawJob = { id: String(str(p.identifier?.value ?? p.identifier) || u), title, url: u, locs: postingLocations(p),
      description: stripHtml(p.description).slice(0, 30000), ...precisionOf(p.datePosted ?? null), postedText: null,
      ...(s.kind === "vcboard" ? { company: stripHtml(str(p.hiringOrganization)) || undefined, via: s.name ?? host } : {}) };
    next[u] = { lastmod: lm, at: now(), job };
  }
  await writeFile(cachePath, JSON.stringify(next));
  const left = Math.max(0, todo.length - pages);
  // Cached jobs come back with their stored description; the monitor only updates lastSeenAt for known ids.
  const jobs = Object.values(next).map(c => c.job).filter((j): j is RawJob => !!j);
  return { total: urls.size, jobs, ...(note || left ? { note: [note, left ? `${left} job pages left for later runs` : ""].filter(Boolean).join("; ") } : {}) };
}

// ---------------------------------------------------------------- more public job-board APIs
// Details (descriptions) are fetched only for new DFW / remote-US jobs with a relevant title, so repeat runs stay cheap.
const isNew = (ctx: PollContext, id: string, title: string, locs: (string | null | undefined)[]) =>
  !ctx.known.has(id) && relevantTitle(title) && relevantPlace(locs) && Date.now() < ctx.deadline;

async function smartrecruiters(s: Source, ctx: PollContext): Promise<PollResult> {
  const base = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(s.token)}/postings`;
  const all: any[] = [];
  for (let off = 0; off < 2000; off += 100) {
    const d = await getJson(`${base}?limit=100&offset=${off}`, { gapMs: 500 });
    if (!d?.content) { if (!off) return { jobs: [], total: 0, note: "board not found" }; break; }
    all.push(...d.content); if (all.length >= (d.totalFound ?? 0) || !d.content.length) break;
  }
  const jobs: RawJob[] = [];
  for (const j of all) {
    const l = j.location ?? {};
    const locs = [l.fullLocation, [l.city, l.region].filter(Boolean).join(", "), l.remote ? `Remote ${l.country === "us" ? "United States" : l.country ?? ""}` : null];
    let description: string | null = null;
    if (isNew(ctx, String(j.id), j.name ?? "", locs)) {
      const d = await getJson(`${base}/${j.id}`, { gapMs: 500 });
      description = stripHtml(Object.values<any>(d?.jobAd?.sections ?? {}).map(x => x?.text ?? "").join(" "));
    }
    jobs.push({ id: String(j.id), title: j.name, url: `https://jobs.smartrecruiters.com/${s.token}/${j.id}`, locs, description, ...precisionOf(j.releasedDate ?? null), postedText: null });
  }
  return { name: all[0]?.company?.name, total: all.length, jobs };
}

async function workable(s: Source): Promise<PollResult> {
  const d = await getJson(`https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(s.token)}?details=true`, { gapMs: 500 });
  if (!d?.jobs) return { jobs: [], total: 0, note: "board not found" };
  return { name: d.name, total: d.jobs.length, jobs: d.jobs.map((j: any) => ({ id: String(j.shortcode), title: j.title, url: j.url,
    locs: [[j.city, j.state, j.country].filter(Boolean).join(", "), ...(j.locations ?? []).map((l: any) => [l.city, l.region, l.country].filter(Boolean).join(", ")), j.telecommuting ? `Remote ${j.country ?? ""}` : null],
    description: stripHtml(j.description ?? ""), ...precisionOf(j.published_on ?? j.created_at ?? null), postedText: null })) };
}

async function bamboohr(s: Source, ctx: PollContext): Promise<PollResult> {
  const base = `https://${encodeURIComponent(s.token)}.bamboohr.com/careers`;
  const d = await getJson(`${base}/list`, { gapMs: 800 });
  if (!Array.isArray(d?.result)) return { jobs: [], total: 0, note: "board not found" };
  const jobs: RawJob[] = [];
  for (const j of d.result) {
    const l = j.location ?? {}, a = j.atsLocation ?? {};
    const locs = [[l.city, l.state].filter(Boolean).join(", "), [a.city, a.state ?? a.province, a.country].filter(Boolean).join(", "), j.isRemote || j.locationType === "1" ? "Remote" : null];
    let description: string | null = null, posted: string | null = null;
    if (isNew(ctx, String(j.id), j.jobOpeningName ?? "", locs)) {
      const x = (await getJson(`${base}/${j.id}/detail`, { gapMs: 800 }))?.result?.jobOpening;
      description = stripHtml(x?.description ?? ""); posted = x?.datePosted ?? null;
    }
    jobs.push({ id: String(j.id), title: j.jobOpeningName, url: `${base}/${j.id}`, locs, description, ...precisionOf(posted), postedText: null });
  }
  return { total: d.result.length, jobs };
}

async function paylocity(s: Source): Promise<PollResult> {
  const d = await getJson(`https://recruiting.paylocity.com/recruiting/v2/api/feed/jobs/${encodeURIComponent(s.token)}`, { gapMs: 800 });
  if (!d) return { jobs: [], total: 0, note: "board not found" };
  const jobs = (d.jobs ?? []).map((j: any) => {
    const l = j.jobLocation ?? j.location ?? {};
    return { id: String(j.jobId ?? j.id), title: j.title, url: j.displayUrl ?? j.applyUrl ?? `https://recruiting.paylocity.com/Recruiting/Jobs/Details/${j.jobId ?? j.id}`,
      locs: [typeof l === "string" ? l : [l.city, l.state, l.country].filter(Boolean).join(", "), j.isRemote || /remote/i.test(j.locationType ?? "") ? "Remote" : null],
      description: stripHtml(j.description ?? ""), ...precisionOf(j.publishedDate ?? null), postedText: null };
  });
  return { name: d.displayName !== s.token ? d.displayName : undefined, total: jobs.length, jobs };
}

async function recruitee(s: Source): Promise<PollResult> {
  const d = await getJson(`https://${encodeURIComponent(s.token)}.recruitee.com/api/offers/`, { gapMs: 800 });
  if (!d?.offers) return { jobs: [], total: 0, note: "board not found" };
  return { name: d.offers[0]?.company_name, total: d.offers.length, jobs: d.offers.map((j: any) => ({ id: String(j.id), title: j.title, url: j.careers_url,
    locs: [j.location, [j.city, j.state_code, j.country].filter(Boolean).join(", "), ...(j.locations ?? []).map((l: any) => [l.city, l.state, l.country].filter(Boolean).join(", ")), j.remote ? `Remote ${j.country ?? ""}` : null],
    description: stripHtml(`${j.description ?? ""} ${j.requirements ?? ""}`), ...precisionOf(j.published_at ? j.published_at.replace(" ", "T").replace(" UTC", "Z") : null), postedText: null })) };
}

async function rippling(s: Source): Promise<PollResult> {
  const all: any[] = [];
  for (let p = 0; p < 50; p++) {
    const d = await getJson(`https://ats.rippling.com/api/v2/board/${encodeURIComponent(s.token)}/jobs?page=${p}`, { gapMs: 800 });
    if (!d?.items) { if (!p) return { jobs: [], total: 0, note: "board not found" }; break; }
    all.push(...d.items); if (p + 1 >= (d.totalPages ?? 1)) break;
  }
  return { total: all.length, jobs: all.map(j => ({ id: String(j.id), title: j.name, url: j.url, description: "", postedAt: null, postedPrecision: "unknown" as const, postedText: null,
    locs: (j.locations ?? []).map((l: any) => l.workplaceType === "REMOTE" ? `Remote ${l.country ?? ""}` : [l.city, l.stateCode, l.country].filter(Boolean).join(", ")) })) };
}

async function jobvite(s: Source): Promise<PollResult> {
  const host = "jobs.jobvite.com", rules = await robots(host), url = `https://${host}/${encodeURIComponent(s.token)}/jobs`;
  if (!rules || !allowed(rules, url)) return { jobs: [], total: 0, note: "robots.txt does not allow the job list" };
  const html = (await get(url, { accept: "text/html" })).text ?? "";
  const jobs = [...html.matchAll(/<td class="jv-job-list-name">\s*<a href="(\/[^"]+\/job\/([A-Za-z0-9]+))"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<td class="jv-job-list-location">([\s\S]*?)<\/td>/g)]
    .map(m => ({ id: m[2]!, title: stripHtml(m[3]!), url: `https://${host}${m[1]}`, locs: [stripHtml(m[4]!)], description: null, postedAt: null, postedPrecision: "unknown" as const, postedText: null }));
  return { name: stripHtml(html.match(/<title>([^<]*)/)?.[1] ?? "").replace(/\s*Careers?$/i, "") || undefined, total: jobs.length, jobs };
}

// Amazon's own job search JSON (amazon.jobs; robots.txt only excludes /internal). Texas postings, newest first.
async function amazon(_s: Source, ctx: PollContext): Promise<PollResult> {
  const jobs: RawJob[] = []; let total = 0;
  for (let off = 0; off < 3000 && Date.now() < ctx.deadline; off += 100) {
    const d = await getJson(`https://www.amazon.jobs/en/search.json?${general ? "" : "normalized_state_name[]=Texas&"}result_limit=100&offset=${off}&sort=recent`, { gapMs: 1500 });
    if (!d?.jobs) break; total = d.hits ?? total;
    for (const j of d.jobs) jobs.push({ id: String(j.id_icims ?? j.id), title: j.title, url: `https://www.amazon.jobs${j.job_path}`, locs: [j.normalized_location, j.location],
      description: stripHtml([j.description, j.basic_qualifications, j.preferred_qualifications].filter(Boolean).join(" ")),
      ...precisionOf(j.posted_date ? new Date(j.posted_date + " UTC").toISOString().slice(0, 10) : null), postedText: j.updated_time ? `updated ${j.updated_time} ago` : null });
    // Newest first: once a whole page is already known, the rest was read on earlier runs.
    if (!d.jobs.length || off + 100 >= d.hits || d.jobs.every((j: any) => ctx.known.has(String(j.id_icims ?? j.id)))) break;
  }
  return { name: "Amazon", total, jobs };
}

// ---------------------------------------------------------------- startups
// Y Combinator company jobs page (robots.txt allows /companies/<slug>/jobs): postings are in the page's JSON.
async function yc(s: Source): Promise<PollResult> {
  const url = `https://www.ycombinator.com/companies/${encodeURIComponent(s.token)}/jobs`, rules = await robots("www.ycombinator.com");
  if (!rules || !allowed(rules, url)) return { jobs: [], total: 0, note: "robots.txt does not allow this page" };
  const html = (await get(url, { accept: "text/html", gapMs: 5000 })).text ?? ""; // ycombinator.com rate-limits at 1.5 s
  const m = html.match(/data-page="([^"]+)"/);
  let posts: any[] = [];
  if (m) try { posts = JSON.parse(m[1]!.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")).props?.jobPostings ?? []; } catch { /* page changed */ }
  const jobs = posts.map(p => ({
    id: String(p.id), title: p.title, url: `https://www.ycombinator.com${p.url}`,
    locs: String(p.location ?? "").split(/\s*[\/;]\s*/).filter(Boolean)
      .map(x => x.replace(/^Remote \(US\)$/, "Remote United States").replace(/,\s*US$/, ", USA")),
    description: [p.minExperience ? `${String(p.minExperience).replace(/years?/, "years of")} experience` : "", p.prettyRole, p.roleSpecificType,
      (p.skills ?? []).join(", "), p.visa ? `Visa: ${p.visa}` : "", p.salaryRange].filter(Boolean).join(". "),
    postedAt: null, postedPrecision: "relative" as const, postedText: p.createdAt ? `posted ${p.createdAt} ago` : null, via: "Y Combinator" }));
  return { total: jobs.length, jobs };
}

// Remote-job feeds with public APIs. Their terms ask for a credit and a link back to the listing, and no more than a
// few reads a day, so jobs keep the feed's URL and `via`, and each feed is read at most every 6 hours.
const FEED_MIN_MS = 6 * 3600e3;
const FEEDS: Record<string, { name: string; read: () => Promise<RawJob[]> }> = {
  remotive: { name: "Remotive", async read() {
    const out: RawJob[] = [];
    for (const j of (await getJson("https://remotive.com/api/remote-jobs", { gapMs: 3000 }))?.jobs ?? [])
      out.push({ id: String(j.id), title: j.title, company: j.company_name, url: j.url, locs: [`Remote ${j.candidate_required_location ?? ""}`], description: stripHtml(j.description),
        ...precisionOf(j.publication_date ? j.publication_date + "Z" : null), postedText: null, via: "Remotive" });
    return out;
  } },
  remoteok: { name: "Remote OK", async read() {
    const d = await getJson("https://remoteok.com/api", { gapMs: 3000 });
    return (Array.isArray(d) ? d.slice(1) : []).map((j: any) => ({ id: String(j.id), title: j.position, company: j.company, url: j.url, locs: [`Remote ${j.location || "Worldwide"}`],
      description: stripHtml(j.description), ...precisionOf(j.date ?? null), postedText: null, via: "Remote OK" }));
  } },
  himalayas: { name: "Himalayas", async read() {
    const out: RawJob[] = []; let cursor: string | null = null;
    for (let p = 0; p < 15; p++) {
      const d: any = await getJson(`https://himalayas.app/jobs/api?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { gapMs: 1500 });
      for (const j of d?.jobs ?? []) out.push({ id: String(j.guid ?? j.applicationLink), title: j.title, company: j.companyName, url: j.applicationLink,
        locs: [`Remote ${(j.locationRestrictions ?? []).join(", ") || "Worldwide"}`], description: `${(j.seniority ?? []).join(" ")} ${stripHtml(j.description)}`,
        ...precisionOf(j.pubDate ? j.pubDate * 1000 : null), postedText: null, via: "Himalayas" });
      cursor = d?.nextCursor ?? null; if (!cursor || !d?.jobs?.length) break;
    }
    return out;
  } },
  jobicy: { name: "Jobicy", async read() {
    const d = await getJson("https://jobicy.com/api/v2/remote-jobs?count=100", { gapMs: 3000 });
    return (d?.jobs ?? []).map((j: any) => ({ id: String(j.id), title: stripHtml(j.jobTitle), company: j.companyName, url: j.url, locs: [`Remote ${j.jobGeo ?? ""}`],
      description: `${j.jobLevel ?? ""} ${stripHtml(j.jobDescription ?? j.jobExcerpt)}`, ...precisionOf(j.pubDate ? j.pubDate.replace(" ", "T") + "Z" : null), postedText: null, via: "Jobicy" }));
  } },
};
async function feed(s: Source, ctx: PollContext): Promise<PollResult> {
  const f = FEEDS[s.token]; if (!f) return { jobs: [], total: 0, note: "unknown feed" };
  await mkdir(ctx.cacheDir, { recursive: true });
  const path = `${ctx.cacheDir}/feed-${s.token}.json`;
  const cache: { at: string; jobs: RawJob[] } | null = existsSync(path) ? JSON.parse(await readFile(path, "utf8")) : null;
  if (cache && Date.now() - Date.parse(cache.at) < FEED_MIN_MS) return { name: f.name, total: cache.jobs.length, jobs: cache.jobs, note: "read less than 6 hours ago (feed terms)" };
  const jobs = await f.read();
  if (jobs.length || !cache) await writeFile(path, JSON.stringify({ at: new Date().toISOString(), jobs }));
  return { name: f.name, total: jobs.length, jobs: jobs.length ? jobs : cache?.jobs ?? [] };
}

export const ADAPTERS: Record<Source["kind"], (s: Source, ctx: PollContext) => Promise<PollResult>> = {
  greenhouse, lever, ashby, workday, oracle, sitemap, vcboard: sitemap,
  smartrecruiters, workable, bamboohr, paylocity, recruitee, rippling, jobvite, amazon, yc, feed,
  hh: (_,ctx)=>russianJobs("hh",ctx), trudvsem: (_,ctx)=>russianJobs("trudvsem",ctx),
};
