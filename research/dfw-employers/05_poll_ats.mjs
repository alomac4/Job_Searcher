// Poll public ATS job-board APIs and keep postings located in the DFW scope or remote-US.
//   node 05_poll_ats.mjs                 -> Greenhouse, Lever, Ashby (fast). Writes ats-boards.json / ats-jobs.json
//   ATS=workday node 05_poll_ats.mjs     -> Workday, slowly, within a time budget. Cumulative ats-boards-workday.json / ats-jobs-workday.json;
//                                           each run continues with the sites polled longest ago (DFW-linked employers first).
// Every run appends what it saw to history/ats-jobs-seen.jsonl.
import { readFile, writeFile, appendFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { location, role } from "./lib/classify.mjs";
const D = new URL("../../.local/dfw-research/", import.meta.url);
const UA = { "User-Agent": "job-monitor-research/0.1 (personal job search)", Accept: "application/json" };
const read = async (f, dflt) => existsSync(new URL(f, D)) ? JSON.parse(await readFile(new URL(f, D), "utf8")) : dflt;

const WORKDAY = (process.env.ATS ?? "") === "workday";
const ATS = WORKDAY ? ["workday"] : (process.env.ATS ? process.env.ATS.split(",")
  : ["greenhouse", "lever", "ashby", "smartrecruiters", "workable", "bamboohr", "paylocity", "recruitee", "rippling", "jobvite", "amazon"]);
const TEST = !!process.env.ONLY;
const tokens = TEST ? Object.fromEntries(process.env.ONLY.split(",").map(x => x.split(":")).map(([a, t]) => [a, [t]])) : await read(process.env.TOKENS_FILE ?? "ats-tokens.json", {});
// Boards found by 14_startups.mjs (YC companies, VC portfolio boards, HN "Who is hiring", remote-job feeds) and the
// hand-checked sources of big DFW employers (data/career-sources.json).
if (!TEST) {
  const extra = [await read("startup-tokens.json", {}), JSON.parse(await readFile(new URL("data/career-sources.json", import.meta.url), "utf8")).tokens ?? {}];
  for (const src of extra) for (const [ats, list] of Object.entries(src)) if (!ats.startsWith("__")) for (const t of list) (tokens[ats] ??= []).includes(t) || tokens[ats].push(t);
  (tokens.amazon ??= []).includes("amazon") || tokens.amazon.push("amazon");
}
// Boards found on employer websites (08_detect_careers) are polled too, and go first for Workday.
const linked = new Set();
if (!TEST) for (const v of Object.values(await read("employer-careers.json", {})))
  for (const x of v.ats) { const [ats, ...rest] = x.split(":"); const t = rest.join(":"); if (!ATS.includes(ats)) continue; linked.add(`${ats}:${t}`); (tokens[ats] ??= []).includes(t) || tokens[ats].push(t); }
const DOMAIN_OF = TEST ? {} : { ...(await read("startup-tokens.json", {})).__domains,
  ...JSON.parse(await readFile(new URL("data/career-sources.json", import.meta.url), "utf8")).domains };
const CONC = Number(process.env.CONC ?? 8);
const WD_GAP = Number(process.env.WD_GAP ?? 15000);              // ms between ANY two Workday requests
const WD_COOLDOWN = Number(process.env.WD_COOLDOWN ?? 300000);   // pause all Workday traffic after a 429
const WD_BUDGET = Number(process.env.WD_BUDGET_MIN ?? 120) * 60000;
const REFRESH_H = Number(process.env.REFRESH_HOURS ?? 20);
const SUFFIX = TEST ? "-test" : WORKDAY ? "-workday" : "";

async function getJson(url) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) }).catch(() => ({ ok: false, status: 0 }));
    if (r.ok) { try { return JSON.parse(await r.text()); } catch { return null; } }
    if (process.env.DEBUG) console.log("HTTP", r.status, url.slice(0, 120));
    try { await r.body?.cancel(); } catch {}
    if ([400, 401, 403, 404, 410].includes(r.status)) return null;
    await sleep(r.status === 429 ? 15000 * (i + 1) : 2000 * (i + 1));
  }
  return { __error: true };
}

// ---- Workday: one global gate shared by all tenants; a 429 cools everything down and defers the tenant.
let wdNext = 0, wdCooldownUntil = 0, wdRateLimits = 0;
const wdChain = { p: Promise.resolve() };
function wdSlot() {
  const p = wdChain.p.then(async () => { const wait = Math.max(wdNext, wdCooldownUntil) - Date.now(); if (wait > 0) await sleep(wait); wdNext = Date.now() + WD_GAP; });
  wdChain.p = p; return p;
}
async function wdFetch(url, body) {
  for (let i = 0; i < 2; i++) {
    await wdSlot();
    const init = body ? { method: "POST", headers: { ...UA, "Content-Type": "application/json" }, body: JSON.stringify(body) } : { headers: UA };
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(30000) }).catch(() => ({ ok: false, status: 0 }));
    if (r.ok) { try { return JSON.parse(await r.text()); } catch { return null; } }
    if (process.env.DEBUG) console.log("HTTP", r.status, url.slice(0, 120));
    try { await r.body?.cancel(); } catch {}
    if (r.status === 429) { wdRateLimits++; const ra = Number(r.headers?.get?.("retry-after")); wdCooldownUntil = Date.now() + Math.max(WD_COOLDOWN, (ra || 0) * 1000); return { __error: true, rateLimited: true }; }
    if ([400, 401, 403, 404, 410, 422, 500].includes(r.status)) return null;
    await sleep(3000);
  }
  return { __error: true };
}
function facetValues(facets, out = []) {
  for (const f of facets ?? []) for (const v of f.values ?? []) { if (v.facetParameter) facetValues([v], out); else out.push({ param: f.facetParameter, ...v }); }
  return out;
}
const MAX_WD_PAGES = 25, MAX_WD_DETAILS = 60;
const ADAPTERS = {
  async workday(tok) {
    const [tenant, wd, site] = tok.split("|");
    const base = `https://${tenant}.${wd}.myworkdayjobs.com/wday/cxs/${tenant}/${site}`;
    const first = await wdFetch(`${base}/jobs`, { appliedFacets: {}, limit: 1, offset: 0, searchText: "" });
    if (!first || first.__error) return first;
    // The site's own location facets give exactly the DFW / remote-US postings.
    const wanted = facetValues(first.facets).filter(v => /location/i.test(v.param ?? "") && v.count > 0)
      .map(v => ({ ...v, loc: location([v.descriptor]) })).filter(v => v.loc.dfw || (v.loc.remoteUS && !v.loc.remoteUnspecified));
    const seen = new Map();
    for (const v of wanted) for (let p = 0; p < MAX_WD_PAGES; p++) {
      const d = await wdFetch(`${base}/jobs`, { appliedFacets: { [v.param]: [v.id] }, limit: 20, offset: p * 20, searchText: "" });
      if (d?.rateLimited) return d;
      if (!d?.jobPostings?.length) break;
      for (const j of d.jobPostings) if (!seen.has(j.externalPath)) seen.set(j.externalPath, { ...j, facetLoc: v.descriptor });
      if ((p + 1) * 20 >= (d.total ?? 0)) break;
    }
    let name = tenant, details = 0; const jobs = [];
    for (const j of seen.values()) {
      let info = null;
      if (role(j.title ?? "").family && details < MAX_WD_DETAILS) {
        details++; const d = await wdFetch(`${base}${j.externalPath}`); if (d?.rateLimited) return d; info = d?.jobPostingInfo ?? null;
        if (d?.hiringOrganization?.name && name === tenant) name = d.hiringOrganization.name;
      }
      jobs.push({ id: j.bulletFields?.[0] ?? j.externalPath, title: j.title, url: info?.externalUrl ?? `https://${tenant}.${wd}.myworkdayjobs.com/${site}${j.externalPath}`,
        locs: [j.facetLoc, j.locationsText, info?.location, ...(info?.additionalLocations ?? []), info?.remoteType === "Fully Remote" ? "Remote" : null],
        published: info?.startDate ?? null, postedOn: j.postedOn ?? null, updated: null, description: info?.jobDescription ?? "" });
    }
    return { name, jobs, totalAll: first.total };
  },
  async greenhouse(t) {
    // Light list first; full descriptions only when the board has DFW / remote-US tech-PM roles.
    const lite = await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(t)}/jobs`);
    if (!lite || lite.__error) return lite;
    if (!lite.jobs?.length) return { name: t, jobs: [] };
    const relevant = lite.jobs.some(j => { const l = location([j.location?.name]); return (l.dfw || l.remoteUS) && role(j.title ?? "").family; });
    const d = relevant ? (await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(t)}/jobs?content=true`)) : lite;
    if (!d || d.__error) return d;
    const meta = await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(t)}`);
    return { name: meta?.name ?? t, jobs: d.jobs.map(j => ({ id: String(j.id), title: j.title, locs: [j.location?.name, ...(j.offices ?? []).map(o => o.location ?? o.name)],
      url: j.absolute_url, published: j.first_published ?? null, updated: j.updated_at ?? null,
      description: (j.content ?? "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&quot;/g, '"') })) };
  },
  async lever(t) {
    let d = await getJson(`https://api.lever.co/v0/postings/${encodeURIComponent(t)}?mode=json`);
    if (!Array.isArray(d)) d = await getJson(`https://api.eu.lever.co/v0/postings/${encodeURIComponent(t)}?mode=json`);
    if (!Array.isArray(d)) return d?.__error ? d : null;
    return { name: t, jobs: d.map(j => ({ id: j.id, title: j.text, locs: [j.categories?.location, ...(j.categories?.allLocations ?? []), j.workplaceType === "remote" ? "Remote " + (j.country ?? "") : null],
      url: j.hostedUrl, published: j.createdAt ? new Date(j.createdAt).toISOString() : null, updated: null, description: j.descriptionPlain ?? "" })) };
  },
  // ---- Other public job-board APIs (mid-size employers and startups). Details only for DFW / remote-US tech-PM roles.
  async smartrecruiters(t) {
    const all = [];
    for (let off = 0; off < 2000; off += 100) {
      const d = await getJson(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(t)}/postings?limit=100&offset=${off}`);
      if (!d || d.__error) return off ? { name: t, jobs: all } : d;
      all.push(...(d.content ?? [])); if (all.length >= (d.totalFound ?? 0) || !d.content?.length) break;
    }
    const jobs = []; let details = 0, name = all[0]?.company?.name ?? t;
    for (const j of all) {
      const l = j.location ?? {}, locs = [l.fullLocation, [l.city, l.region].filter(Boolean).join(", "), l.remote ? `Remote ${l.country === "us" ? "United States" : l.country ?? ""}` : null];
      const loc = location(locs); let description = "";
      if ((loc.dfw || loc.remoteUS) && role(j.name ?? "").family && details++ < 40) {
        const d = await getJson(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(t)}/postings/${j.id}`);
        description = Object.values(d?.jobAd?.sections ?? {}).map(s => s?.text ?? "").join(" ");
      }
      jobs.push({ id: j.id, title: j.name, locs, url: `https://jobs.smartrecruiters.com/${t}/${j.id}`, published: j.releasedDate ?? null, updated: null, description });
    }
    return { name, jobs };
  },
  async workable(t) {
    const d = await getJson(`https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(t)}?details=true`);
    if (!d || d.__error) return d;
    return { name: d.name ?? t, jobs: (d.jobs ?? []).map(j => ({ id: j.shortcode, title: j.title, url: j.url,
      locs: [[j.city, j.state, j.country].filter(Boolean).join(", "), ...(j.locations ?? []).map(l => [l.city, l.region, l.country].filter(Boolean).join(", ")), j.telecommuting ? `Remote ${j.country ?? ""}` : null],
      published: j.published_on ?? j.created_at ?? null, updated: null, description: j.description ?? "" })) };
  },
  async bamboohr(t) {
    const d = await getJson(`https://${encodeURIComponent(t)}.bamboohr.com/careers/list`);
    if (!d || d.__error) return d;
    if (!Array.isArray(d.result)) return null;
    const jobs = []; let details = 0;
    for (const j of d.result) {
      const l = j.location ?? {}, a = j.atsLocation ?? {};
      const locs = [[l.city, l.state].filter(Boolean).join(", "), [a.city, a.state ?? a.province, a.country].filter(Boolean).join(", "), j.isRemote || j.locationType === "1" ? "Remote United States" : null];
      const loc = location(locs); let description = "", published = null;
      if ((loc.dfw || loc.remoteUS) && role(j.jobOpeningName ?? "").family && details++ < 30) {
        const x = (await getJson(`https://${encodeURIComponent(t)}.bamboohr.com/careers/${j.id}/detail`))?.result?.jobOpening;
        description = x?.description ?? ""; published = x?.datePosted ?? null;
      }
      jobs.push({ id: String(j.id), title: j.jobOpeningName, locs, url: `https://${t}.bamboohr.com/careers/${j.id}`, published, updated: null, description });
    }
    return { name: t, jobs };
  },
  async paylocity(t) {
    const d = await getJson(`https://recruiting.paylocity.com/recruiting/v2/api/feed/jobs/${encodeURIComponent(t)}`);
    if (!d || d.__error) return d;
    return { name: d.displayName && d.displayName !== t ? d.displayName : t, jobs: (d.jobs ?? []).map(j => {
      const l = j.jobLocation ?? j.location ?? {};
      return { id: String(j.jobId ?? j.id), title: j.title, url: j.displayUrl ?? j.applyUrl ?? `https://recruiting.paylocity.com/Recruiting/Jobs/Details/${j.jobId ?? j.id}`,
        locs: [typeof l === "string" ? l : [l.city, l.state, l.country].filter(Boolean).join(", "), j.isRemote || /remote/i.test(j.locationType ?? "") ? "Remote United States" : null],
        published: j.publishedDate ?? null, updated: null, description: j.description ?? "" };
    }) };
  },
  async recruitee(t) {
    const d = await getJson(`https://${encodeURIComponent(t)}.recruitee.com/api/offers/`);
    if (!d || d.__error) return d;
    return { name: d.offers?.[0]?.company_name ?? t, jobs: (d.offers ?? []).map(j => ({ id: String(j.id), title: j.title, url: j.careers_url,
      locs: [j.location, [j.city, j.state_code, j.country].filter(Boolean).join(", "), ...(j.locations ?? []).map(l => [l.city, l.state, l.country].filter(Boolean).join(", ")), j.remote ? `Remote ${j.country ?? ""}` : null],
      published: j.published_at ? j.published_at.replace(" ", "T").replace(" UTC", "Z") : null, updated: null, description: `${j.description ?? ""} ${j.requirements ?? ""}` })) };
  },
  async rippling(t) {
    const all = [];
    for (let p = 0; p < 50; p++) {
      const d = await getJson(`https://ats.rippling.com/api/v2/board/${encodeURIComponent(t)}/jobs?page=${p}`);
      if (!d || d.__error) return p ? { name: t, jobs: all } : d;
      all.push(...(d.items ?? [])); if (p + 1 >= (d.totalPages ?? 1)) break;
    }
    return { name: t, jobs: all.map(j => ({ id: j.id, title: j.name, url: j.url, published: null, updated: null, description: "",
      locs: (j.locations ?? []).map(l => l.workplaceType === "REMOTE" ? `Remote ${l.country ?? ""}` : [l.city, l.stateCode, l.country].filter(Boolean).join(", ")) })) };
  },
  async jobvite(t) {
    // Public HTML job list (robots.txt checked); titles + locations are in the table rows.
    const robots = await fetch("https://jobs.jobvite.com/robots.txt", { headers: UA }).then(r => r.ok ? r.text() : "").catch(() => "");
    if (/^\s*disallow:\s*\/\s*$/im.test(robots)) return null;
    const r = await fetch(`https://jobs.jobvite.com/${encodeURIComponent(t)}/jobs`, { headers: { ...UA, Accept: "text/html" }, signal: AbortSignal.timeout(30000) }).catch(() => null);
    if (!r?.ok) return r && [404, 410].includes(r.status) ? null : { __error: true };
    const html = await r.text(), strip = s => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
    const jobs = [...html.matchAll(/<td class="jv-job-list-name">\s*<a href="(\/[^"]+\/job\/([A-Za-z0-9]+))"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<td class="jv-job-list-location">([\s\S]*?)<\/td>/g)]
      .map(m => ({ id: m[2], title: strip(m[3]), url: `https://jobs.jobvite.com${m[1]}`, locs: [strip(m[4])], published: null, updated: null, description: "" }));
    return { name: strip(html.match(/<title>([^<]*)/)?.[1] ?? t).replace(/\s*Careers?$/i, "") || t, jobs };
  },
  // Amazon publishes its own job search JSON (amazon.jobs). Texas postings, newest first; DFW is picked out by location().
  async amazon() {
    const jobs = [];
    for (let off = 0; off < 3000; off += 100) {
      const d = await getJson(`https://www.amazon.jobs/en/search.json?normalized_state_name[]=Texas&result_limit=100&offset=${off}&sort=recent`);
      if (!d || d.__error) return off ? { name: "Amazon", jobs } : d;
      for (const j of d.jobs ?? []) jobs.push({ id: j.id_icims ?? j.id, title: j.title, url: `https://www.amazon.jobs${j.job_path}`, locs: [j.normalized_location, j.location],
        published: j.posted_date ? new Date(j.posted_date + " UTC").toISOString().slice(0, 10) : null, updated: null,
        description: [j.description, j.basic_qualifications, j.preferred_qualifications].filter(Boolean).join(" ") });
      if (!d.jobs?.length || off + 100 >= d.hits) break;
      await sleep(1500);
    }
    return { name: "Amazon", jobs };
  },
  async ashby(t) {
    const d = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(t)}`);
    if (!d || d.__error) return d;
    return { name: d.organizationName ?? t, jobs: (d.jobs ?? []).filter(j => j.isListed !== false).map(j => {
      const pa = j.address?.postalAddress;
      return { id: j.id, title: j.title, url: j.jobUrl, published: j.publishedAt ?? null, updated: null, description: j.descriptionPlain ?? "",
        locs: [j.location, ...(j.secondaryLocations ?? []).map(s => s.location), j.isRemote ? "Remote " + (pa?.addressCountry ?? "") : null, pa ? `${pa.addressLocality ?? ""}, ${pa.addressRegion ?? ""}` : null] };
    }) };
  },
};

// ---- work list. Workday is cumulative: carry over earlier results, poll the stalest sites first.
const at = new Date().toISOString(), started = Date.now();
const prev = WORKDAY ? await read("ats-boards-workday.json", { boards: [], state: {} }) : { boards: [], state: {} };
const prevJobs = WORKDAY ? await read("ats-jobs-workday.json", []) : [];
const state = prev.state ?? {};
let work = ATS.flatMap(ats => (tokens[ats] ?? []).map(t => [ats, t]));
// Workday: only sites of employers in the DFW ranking (careers-page links, or tenant name == employer website name), one site per tenant.
if (WORKDAY && !TEST && (process.env.WD_SCOPE ?? "matched") === "matched") {
  const E = (await read("employers.json", { employers: [] })).employers;
  const stems = new Set(E.filter(e => e.tier !== "D" && e.domain).map(e => e.domain.split(".")[0].replace(/[^a-z0-9]/g, "")).filter(x => x.length >= 3));
  const byTenant = new Map();
  for (const [a, t] of work) {
    const tenant = t.split("|")[0], site = t.split("|")[2] ?? "";
    if (!linked.has(`${a}:${t}`) && !stems.has(tenant.replace(/[^a-z0-9]/g, ""))) continue;
    const rank = (linked.has(`${a}:${t}`) ? 4 : 0) + (/extern|career|jobs|global|us|search/i.test(site) ? 2 : 0) - (/intern(al)?$|employee|alumni|test|sandbox|_?temp/i.test(site) ? 3 : 0);
    const cur = byTenant.get(tenant);
    if (!cur || rank > cur.rank) byTenant.set(tenant, { a, t, rank });
  }
  work = [...byTenant.values()].map(x => [x.a, x.t]);
}
if (WORKDAY) work = work.filter(([a, t]) => !state[`${a}:${t}`]?.at || Date.now() - Date.parse(state[`${a}:${t}`].at) > REFRESH_H * 3600e3)
  .sort(([a1, t1], [a2, t2]) => (linked.has(`${a2}:${t2}`) - linked.has(`${a1}:${t1}`)) || String(state[`${a1}:${t1}`]?.at ?? "").localeCompare(String(state[`${a2}:${t2}`]?.at ?? "")));
work = work.slice(0, Number(process.env.LIMIT ?? Infinity));
const boards = new Map(prev.boards.map(b => [`${b.ats}:${b.token}`, b]));
const jobsByBoard = Map.groupBy(prevJobs, j => `${j.ats}:${j.token}`);
let done = 0, errors = 0, empty = 0; const rateLimited = [], newJobs = [];
await mkdir(new URL("history/", D), { recursive: true });
const ENTRY = new Set(["entry", "intern", "entry-by-description"]);

async function save(final = false) {
  const jobs = [...jobsByBoard.values()].flat();
  await writeFile(new URL(`ats-boards${SUFFIX}.json`, D), JSON.stringify({ at, polled: done, queued: work.length, errors, empty, rateLimited, complete: final, state, boards: [...boards.values()] }, null, 1));
  await writeFile(new URL(`ats-jobs${SUFFIX}.json`, D), JSON.stringify(jobs));
}
async function worker(queue) {
  for (let item; (item = queue.shift());) {
    if (WORKDAY && Date.now() - started > WD_BUDGET) { queue.length = 0; break; }
    // A penalty from Workday shows as 429 on the very first requests: stop instead of retrying through cool-downs.
    if (WORKDAY && done >= 3 && wdRateLimits >= 3 && boards.size === prev.boards.length) { console.log("Workday is rate-limiting this client; stopping. Try again in a few hours."); queue.length = 0; break; }
    const [ats, t] = item, key = `${ats}:${t}`;
    const res = await ADAPTERS[ats](t).catch(() => ({ __error: true }));
    done++;
    if (done % 200 === 0) { console.log(`${done}/${work.length} boards; errors=${errors} empty=${empty} newJobs=${newJobs.length}${WORKDAY ? ` rateLimits=${wdRateLimits}` : ""}`); if (!TEST) await save(); }
    if (res?.__error) { errors++; if (res.rateLimited) rateLimited.push(key); continue; }
    state[key] = { at: new Date().toISOString() };
    if (!res || !res.jobs.length) { empty++; boards.delete(key); jobsByBoard.delete(key); continue; }
    const b = { ats, token: t, ...(DOMAIN_OF[key] ? { domain: DOMAIN_OF[key] } : {}), name: res.name, totalJobs: res.totalAll ?? res.jobs.length, dfwJobs: 0, remoteUSJobs: 0, relevantDfw: 0, relevantRemote: 0, entryDfw: 0, entryRemote: 0, citizenDfw: 0, at: state[key].at };
    const mine = [];
    for (const j of res.jobs) {
      const loc = location(j.locs);
      if (!loc.dfw && !loc.remoteUS) continue;
      const r = role(j.title ?? "", j.description);
      loc.dfw ? b.dfwJobs++ : b.remoteUSJobs++;
      if (!r.family) continue;
      const entry = ENTRY.has(r.level);
      if (loc.dfw) { b.relevantDfw++; if (entry) b.entryDfw++; if (r.citizenOrClearance) b.citizenDfw++; }
      else { b.relevantRemote++; if (entry) b.entryRemote++; }
      mine.push({ ats, token: t, company: res.name, id: j.id, title: j.title, url: j.url, published: j.published, postedOn: j.postedOn ?? null, updated: j.updated,
        dfw: loc.dfw, city: loc.city, county: loc.county, ring: loc.ring, remoteUS: loc.remoteUS && !loc.dfw, remoteUnspecified: loc.remoteUnspecified,
        location: loc.raw, ...r, seenAt: at });
    }
    boards.set(key, b); jobsByBoard.set(key, mine); newJobs.push(...mine);
  }
}
const q = [...work];
await Promise.all(Array.from({ length: WORKDAY ? Number(process.env.CONC_WD ?? 3) : CONC }, () => worker(q)));
if (!TEST) {
  await save(true);
  if (newJobs.length) await appendFile(new URL("history/ats-jobs-seen.jsonl", D), newJobs.map(j => JSON.stringify({ seenAt: at, ats: j.ats, token: j.token, company: j.company, id: j.id, title: j.title, city: j.city, remoteUS: j.remoteUS, family: j.family, level: j.level, published: j.published })).join("\n") + "\n");
} else await save(true);
const all = [...boards.values()];
const remaining = WORKDAY ? ATS.flatMap(a => (tokens[a] ?? []).map(t => `${a}:${t}`)).filter(k => !state[k]).length : 0;
console.log(JSON.stringify({ mode: WORKDAY ? "workday" : ATS.join(","), polledThisRun: done, errors, empty, rateLimitedThisRun: rateLimited.length,
  ...(WORKDAY ? { neverPolledYet: remaining, wdRateLimits } : {}), boardsWithJobs: all.length,
  boardsWithDfwTechPm: all.filter(b => b.relevantDfw).length, boardsWithDfwEntry: all.filter(b => b.entryDfw).length, boardsWithRemoteUSEntry: all.filter(b => b.entryRemote).length }));
