// Startup sources: jobs at startups in DFW or hiring remote in the US, and the job boards behind them.
//   1. Y Combinator: companies marked hiring in the open yc-oss dataset; their public jobs pages on ycombinator.com
//      (robots.txt allows /companies/<slug>/jobs) carry the postings as JSON, including the minimum experience.
//   2. VC portfolio job boards on Getro (Techstars, Khosla, Menlo, General Catalyst, Accel): job sitemaps + schema.org
//      JobPosting on each job page. One page per portfolio company first, because it links the company's own job
//      board (Greenhouse, Lever, Ashby...), which 05_poll_ats.mjs then reads completely.
//   3. Hacker News "Who is hiring?" threads (official Algolia HN API): posts that name DFW or remote US, and the job
//      boards they link.
//   4. Remote job feeds with public APIs: Remotive, Remote OK, Himalayas, Jobicy. Their terms ask for attribution and a
//      link back, so jobs keep the feed's listing URL and a "via" field, and each feed is read at most every 6 hours.
// Writes ats-boards-startups.json / ats-jobs-startups.json (merged by 06), startup-tokens.json (polled by 05),
// hn-hiring.json, and appends to history/ats-jobs-seen.jsonl.
// Env: ONLY=yc,vc,hn,feeds  YC_MAX=800  VC_PAGES=200 (per board per run)  GAP=1500
import { readFile, writeFile, appendFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { location, role } from "./lib/classify.mjs";
import { atsTokens } from "./lib/ats-links.mjs";

const D = new URL("../../.local/dfw-research/", import.meta.url);
const UA = "job-monitor-research/0.1 (personal job search)";
const GAP = Number(process.env.GAP ?? 1500);
const PARTS = new Set((process.env.ONLY ?? "yc,vc,hn,feeds").split(","));
const read = async (f, d) => existsSync(new URL(f, D)) ? JSON.parse(await readFile(new URL(f, D), "utf8")) : d;
await mkdir(new URL("raw/yc/", D), { recursive: true }); await mkdir(new URL("raw/startup-cache/", D), { recursive: true });
await mkdir(new URL("history/", D), { recursive: true });
const at = new Date().toISOString();
const ENTRY = new Set(["entry", "intern", "entry-by-description"]);

// ---------- polite fetching: one request per host every GAP ms (or the site's Crawl-delay), robots.txt respected
const nextAt = new Map(), robotsCache = new Map();
const hostOf = u => { try { return new URL(u).host; } catch { return null; } };
async function gate(host, gap) {
  for (;;) { const t = nextAt.get(host) ?? 0, now = Date.now(); if (now >= t) { nextAt.set(host, now + gap); return; } await sleep(t - now); }
}
async function rawGet(url, accept, gap = GAP) {
  await gate(hostOf(url), gap);
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: accept }, redirect: "follow", signal: AbortSignal.timeout(30000) });
    const text = r.ok ? await r.text() : (await r.body?.cancel().catch(() => {}), null);
    return { status: r.status, text };
  } catch { return { status: 0, text: null }; }
}
async function robots(host) {
  if (robotsCache.has(host)) return robotsCache.get(host);
  const r = await rawGet(`https://${host}/robots.txt`, "text/plain");
  const rules = { dis: [], allow: [], delay: 0, sitemaps: [] };
  let applies = false, lastAgent = false;
  for (const raw of (r.status < 400 ? r.text ?? "" : "").split(/\r?\n/)) {
    const l = raw.replace(/#.*/, "").trim(), i = l.indexOf(":"); if (!l || i < 0) continue;
    const k = l.slice(0, i).trim().toLowerCase(), v = l.slice(i + 1).trim();
    if (k === "sitemap") { rules.sitemaps.push(v); continue; }
    if (k === "user-agent") { const hit = v === "*" || /job-monitor/i.test(v); applies = lastAgent ? applies || hit : hit; lastAgent = true; continue; }
    lastAgent = false; if (!applies) continue;
    if (k === "disallow" && v) rules.dis.push(v); else if (k === "allow" && v) rules.allow.push(v);
    else if (k === "crawl-delay") rules.delay = Math.min(10, Number(v) || 0);
  }
  robotsCache.set(host, rules); return rules;
}
function allowed(rules, url) {
  const u = new URL(url), path = u.pathname + u.search;
  const rx = p => { try { return new RegExp("^" + p.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$|\$$/, "$")).test(path); } catch { return false; } };
  const d = rules.dis.filter(rx).sort((a, b) => b.length - a.length)[0], a = rules.allow.filter(rx).sort((a, b) => b.length - a.length)[0];
  return !d || (!!a && a.length >= d.length);
}
// ycombinator.com answers 429 after ~90 pages at 1.5 s: one page every 5 s there.
const HOST_GAP = { "www.ycombinator.com": Number(process.env.YC_GAP ?? 5000) };
async function crawl(url, accept = "text/html") {
  const host = hostOf(url), rules = await robots(host);
  if (!allowed(rules, url)) return { status: -1, text: null };
  return rawGet(url, accept, Math.max(GAP, HOST_GAP[host] ?? 0, rules.delay * 1000));
}
const getJson = async (url, gap) => { const r = await rawGet(url, "application/json", gap); try { return r.text ? JSON.parse(r.text) : null; } catch { return null; } };
const strip = s => String(s ?? "").replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#x2F;/g, "/").replace(/\s+/g, " ").trim();
const domainOf = u => { const h = hostOf(/^https?:/.test(u ?? "") ? u : `https://${u}`); return h ? h.replace(/^www\./, "").toLowerCase() : null; };

// ---------- outputs
const boards = new Map(), jobs = [], tokens = {}, tokenDomains = {};
const prevTokens = await read("startup-tokens.json", {});
for (const [k, v] of Object.entries(prevTokens)) if (!k.startsWith("__")) tokens[k] = new Set(v);
Object.assign(tokenDomains, prevTokens.__domains ?? {});
function addTokens(list, domain) {
  for (const x of list) {
    const i = x.indexOf(":"), ats = x.slice(0, i), t = x.slice(i + 1);
    (tokens[ats] ??= new Set()).add(t);
    if (domain && !tokenDomains[x]) tokenDomains[x] = domain;
  }
}
function addJob(ats, token, company, domain, j, via) {
  const loc = location(j.locs);
  const key = `${ats}:${token}`;
  const b = boards.get(key) ?? { ats, token, ...(domain ? { domain } : {}), name: company, totalJobs: 0, dfwJobs: 0, remoteUSJobs: 0, relevantDfw: 0, relevantRemote: 0, entryDfw: 0, entryRemote: 0, citizenDfw: 0, at, via };
  boards.set(key, b); b.totalJobs++;
  if (!loc.dfw && !loc.remoteUS) return;
  const r = role(j.title ?? "", j.description ?? "");
  loc.dfw ? b.dfwJobs++ : b.remoteUSJobs++;
  if (!r.family) return;
  const entry = ENTRY.has(r.level);
  if (loc.dfw) { b.relevantDfw++; if (entry) b.entryDfw++; if (r.citizenOrClearance) b.citizenDfw++; } else { b.relevantRemote++; if (entry) b.entryRemote++; }
  jobs.push({ ats, token, company, id: String(j.id), title: j.title, url: j.url, published: j.published ?? null, postedOn: j.postedOn ?? null, updated: null,
    dfw: loc.dfw, city: loc.city, county: loc.county, ring: loc.ring, remoteUS: loc.remoteUS && !loc.dfw, remoteUnspecified: loc.remoteUnspecified,
    location: loc.raw, ...r, via, description: String(j.description ?? "").slice(0, 20000), seenAt: at });
}
const stats = {};

// ---------- 1. Y Combinator
if (PARTS.has("yc")) {
  const path = new URL("raw/yc/hiring.json", D), cachePath = new URL("raw/startup-cache/yc.json", D);
  let hiring = existsSync(path) ? JSON.parse(await readFile(path, "utf8")) : null;
  const fresh = hiring && Date.now() - (await import("node:fs")).statSync(path).mtimeMs < 20 * 3600e3;
  if (!fresh) { const d = await getJson("https://yc-oss.github.io/api/companies/hiring.json", 0); if (Array.isArray(d)) { hiring = d; await writeFile(path, JSON.stringify(d)); } }
  const cache = existsSync(cachePath) ? JSON.parse(await readFile(cachePath, "utf8")) : {};
  // DFW (or anywhere in Texas: they often hire remote in-state) and US/remote-hiring companies; DFW first.
  const cands = (hiring ?? []).filter(c => c.status !== "Inactive" && (location([c.all_locations]).dfw || /\b(TX|Texas)\b/.test(c.all_locations ?? "")
      || (c.regions ?? []).some(r => /^(Remote|United States of America|America \/ Canada)$/.test(r))))
    .sort((a, b) => Number(location([b.all_locations]).dfw) - Number(location([a.all_locations]).dfw));
  let fetched = 0;
  for (const c of cands.slice(0, Number(process.env.YC_MAX ?? 800))) {
    let entry = cache[c.slug];
    if (!entry || Date.now() - Date.parse(entry.at) > 20 * 3600e3) {
      const r = await crawl(`https://www.ycombinator.com/companies/${c.slug}/jobs`);
      fetched++;
      if (r.status === 403 || r.status === 429) { console.log(`ycombinator.com answered ${r.status}; stopping YC for this run`); break; }
      const m = r.text?.match(/data-page="([^"]+)"/);
      let posts = [];
      if (m) try { posts = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")).props?.jobPostings ?? []; } catch {}
      entry = cache[c.slug] = { at: new Date().toISOString(), posts: posts.map(p => ({ id: p.id, title: p.title, url: p.url, location: p.location, minExperience: p.minExperience,
        type: p.type, role: p.prettyRole, sub: p.roleSpecificType, visa: p.visa, skills: p.skills, createdAt: p.createdAt, salary: p.salaryRange })) };
      if (fetched % 100 === 0) { console.log(`yc: ${fetched} company pages read`); await writeFile(cachePath, JSON.stringify(cache)); }
    }
    const domain = domainOf(c.website);
    for (const p of entry.posts) {
      if (/intern/i.test(p.type ?? "") === false && /contract/i.test(p.type ?? "")) continue;
      // YC writes "Remote (US)", "Remote (GE)", "Dallas, TX, US", "GE": keep only US remote and named places.
      const locs = String(p.location ?? "").split(/\s*[\/;]\s*/).map(x => x.trim())
        .filter(x => x && !/^[A-Z]{2}$/.test(x) && !/^Remote \((?!US\))[A-Z]{2}\)$/.test(x))
        .map(x => x.replace(/^Remote \(US\)$/, "Remote United States").replace(/,\s*US$/, ", USA"));
      addJob("yc", c.slug, c.name, domain, { id: p.id, title: p.title, url: `https://www.ycombinator.com${p.url}`, locs,
        description: [p.minExperience ? `${p.minExperience.replace(/years?/, "years of")} experience` : "", p.role, p.sub, (p.skills ?? []).join(", "),
          p.visa ? `Visa: ${p.visa}` : "", p.salary].filter(Boolean).join(". "), postedOn: p.createdAt ? `${p.createdAt} ago` : null }, "Y Combinator");
    }
  }
  await writeFile(cachePath, JSON.stringify(cache));
  stats.yc = { candidates: cands.length, pagesRead: fetched };
  console.log("yc:", stats.yc);
}

// ---------- 2. VC portfolio boards (Getro)
const VC_BOARDS = ["jobs.techstars.com", "jobs.khoslaventures.com", "jobs.menlovc.com", "jobs.generalcatalyst.com", "jobs.accel.com"];
function jobPosting(html) {
  for (const m of html.matchAll(/<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    let d; try { d = JSON.parse(m[1]); } catch { continue; }
    for (const x of [].concat(d, d?.["@graph"] ?? [])) if ([].concat(x?.["@type"] ?? []).includes("JobPosting")) return x;
  }
  return null;
}
function postingLocs(p) {
  const out = [];
  for (const l of [].concat(p.jobLocation ?? [])) { const a = l?.address ?? l; for (const x of [].concat(a ?? [])) { const y = x?.address ?? x; out.push([y?.addressLocality, y?.addressRegion, y?.addressCountry?.name ?? y?.addressCountry].filter(v => typeof v === "string").join(", ")); } }
  if (/telecommute/i.test(JSON.stringify(p.jobLocationType ?? ""))) out.push("Remote " + ([].concat(p.applicantLocationRequirements ?? []).map(x => x?.name ?? x).join(" ") || "United States"));
  return out.filter(Boolean);
}
if (PARTS.has("vc")) for (const host of VC_BOARDS) {
  const rules = await robots(host);
  const cachePath = new URL(`raw/startup-cache/${host}.json`, D);
  const cache = existsSync(cachePath) ? JSON.parse(await readFile(cachePath, "utf8")) : { pages: {}, companies: {} };
  const sitemaps = [], urls = new Map();
  const idx = await crawl(`https://${host}/sitemap.xml`, "application/xml");
  for (const m of (idx.text ?? "").matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) if (/sitemap_jobs/i.test(m[1])) sitemaps.push(m[1]);
  for (const sm of sitemaps.slice(0, 10)) {
    const t = (await crawl(sm, "application/xml")).text ?? "";
    for (const m of t.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
      const u = m[1].match(/<loc>\s*([^<\s]+)/)?.[1]; if (!u) continue;
      const pm = u.match(/\/companies\/([^/]+)\/jobs\/(\d+)-([^/?#]+)/); if (!pm) continue;
      urls.set(u, { co: pm[1], id: pm[2], slug: pm[3].replace(/-/g, " "), lastmod: m[1].match(/<lastmod>\s*([^<\s]+)/)?.[1] ?? "" });
    }
  }
  // Pick pages to read: first one tech-titled job per company we have not resolved, then other tech jobs of companies
  // whose own job board is unknown (those jobs can only be read here).
  const todo = [], byCo = Map.groupBy([...urls].filter(([u, x]) => !cache.pages[u] && role(x.slug).family), ([, x]) => x.co);
  for (const [co, list] of byCo) if (!cache.companies[co]) todo.push(list.sort((a, b) => b[1].lastmod.localeCompare(a[1].lastmod))[0]);
  for (const [co, list] of byCo) if (cache.companies[co] && !cache.companies[co].tokens?.length) todo.push(...list.filter(([u]) => !todo.some(t => t[0] === u)));
  let read = 0;
  for (const [u, x] of todo.slice(0, Number(process.env.VC_PAGES ?? 200))) {
    const r = await crawl(u); read++;
    if (r.status === 403 || r.status === 429) { console.log(`${host} answered ${r.status}; stopping this board`); break; }
    if (!r.text) { cache.pages[u] = { at, gone: true }; continue; }
    const p = jobPosting(r.text);
    // The page's own data names the original posting (the company's job board) and the company website.
    let orig = null, site = null;
    const nd = r.text.match(/__NEXT_DATA__[^>]*>([\s\S]*?)<\/script>/);
    if (nd) try { const cj = JSON.parse(nd[1]).props?.pageProps?.initialState?.jobs?.currentJob; orig = cj?.url ?? null; site = cj?.organization?.domain ?? cj?.organization?.websiteUrl ?? null; } catch {}
    const found = atsTokens(orig ?? "");
    const co = cache.companies[x.co] ??= { name: p?.hiringOrganization?.name ?? x.co, tokens: [], domain: null };
    co.domain ??= domainOf(site ?? p?.hiringOrganization?.sameAs ?? p?.hiringOrganization?.url ?? "") ?? null;
    for (const t of found) if (!co.tokens.includes(t)) co.tokens.push(t);
    cache.pages[u] = p ? { at, job: { id: x.id, title: strip(p.title), url: orig && !found.length ? orig : u, locs: postingLocs(p), published: p.datePosted ?? null, description: strip(p.description).slice(0, 20000) } } : { at, noLd: true };
  }
  // Pages not in the sitemap any more are closed postings.
  for (const u of Object.keys(cache.pages)) if (!urls.has(u)) delete cache.pages[u];
  await writeFile(cachePath, JSON.stringify(cache));
  let viaBoard = 0;
  for (const [co, c] of Object.entries(cache.companies)) addTokens(c.tokens, c.domain);
  for (const [u, e] of Object.entries(cache.pages)) {
    if (!e.job) continue; const co = cache.companies[urls.get(u)?.co]; if (!co || co.tokens.length) continue; // the company's own board is polled by 05
    addJob("vc", `${host}|${urls.get(u).co}`, co.name, co.domain, e.job, host.replace(/^jobs\./, "")); viaBoard++;
  }
  stats[host] = { jobUrls: urls.size, pagesRead: read, companies: Object.keys(cache.companies).length, withOwnBoard: Object.values(cache.companies).filter(c => c.tokens.length).length, jobsOnlyHere: viaBoard };
  console.log(host, stats[host]);
}

// ---------- 3. Hacker News "Who is hiring?"
if (PARTS.has("hn")) {
  const s = await getJson("https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=12", 1000);
  const threads = (s?.hits ?? []).filter(h => /who is hiring/i.test(h.title)).slice(0, 3);
  const posts = [];
  for (const th of threads) {
    const item = await getJson(`https://hn.algolia.com/api/v1/items/${th.objectID}`, 1000);
    for (const c of item?.children ?? []) {
      if (!c.text) continue;
      const header = strip(c.text.split(/<p>/i)[0]);
      const loc = location([header.replace(/\bONSITE\b/gi, "")]);
      const remoteUS = loc.remoteUS && !/\b(EU|Europe|UK|Canada only|India)\b/i.test(header);
      if (!loc.dfw && !remoteUS) continue;
      const company = header.split("|")[0].trim().slice(0, 80);
      const links = [...c.text.matchAll(/href="([^"]+)"/g)].map(m => m[1].replace(/&#x2F;/g, "/").replace(/&amp;/g, "&"));
      const found = atsTokens(links.join(" "));
      const site = links.map(domainOf).find(d => d && !/ycombinator|greenhouse|lever|ashbyhq|workable|smartrecruiters|bamboohr|recruitee|rippling|jobvite|google|notion|github/.test(d)) ?? null;
      addTokens(found, site);
      posts.push({ thread: th.title, id: c.id, company, header: header.slice(0, 300), dfw: loc.dfw, city: loc.city, remoteUS, tokens: found, site,
        url: `https://news.ycombinator.com/item?id=${c.id}`, at: c.created_at,
        techPm: !!role(header).family || /engineer|developer|product|data|devops|sre|analyst/i.test(header) });
    }
  }
  await writeFile(new URL("hn-hiring.json", D), JSON.stringify({ at, threads: threads.map(t => t.title), posts }, null, 1));
  stats.hn = { threads: threads.length, dfwOrRemoteUsPosts: posts.length, dfwPosts: posts.filter(p => p.dfw).length, withJobBoard: posts.filter(p => p.tokens.length).length };
  console.log("hn:", stats.hn);
}

// ---------- 4. Remote job feeds
const FEEDS = {
  async remotive() {
    const d = await getJson("https://remotive.com/api/remote-jobs?category=software-dev", 0);
    const d2 = await getJson("https://remotive.com/api/remote-jobs?category=product", 2000);
    const d3 = await getJson("https://remotive.com/api/remote-jobs?category=data", 2000);
    return [...(d?.jobs ?? []), ...(d2?.jobs ?? []), ...(d3?.jobs ?? [])].map(j => ({ id: j.id, title: j.title, company: j.company_name, url: j.url, apply: null,
      locs: [`Remote ${j.candidate_required_location ?? ""}`], published: j.publication_date ? j.publication_date + "Z" : null, description: strip(j.description) }));
  },
  async remoteok() {
    const d = await getJson("https://remoteok.com/api", 0);
    return (Array.isArray(d) ? d.slice(1) : []).map(j => ({ id: j.id, title: j.position, company: j.company, url: j.url, apply: j.apply_url,
      locs: [`Remote ${j.location || "Worldwide"}`], published: j.date ?? null, description: strip(j.description) }));
  },
  async himalayas() {
    const out = []; let cursor = null;
    for (let p = 0; p < 15; p++) {
      const d = await getJson(`https://himalayas.app/jobs/api?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, 1500);
      for (const j of d?.jobs ?? []) out.push({ id: j.guid ?? j.applicationLink, title: j.title, company: j.companyName, url: j.applicationLink, apply: j.applicationLink,
        locs: [`Remote ${(j.locationRestrictions ?? []).join(", ") || "Worldwide"}`], published: j.pubDate ? new Date(j.pubDate * 1000).toISOString() : null,
        description: `${(j.seniority ?? []).join(" ")} ${strip(j.description)}` });
      cursor = d?.nextCursor; if (!cursor || !d?.jobs?.length) break;
    }
    return out;
  },
  async jobicy() {
    const d = await getJson("https://jobicy.com/api/v2/remote-jobs?count=100&geo=usa", 0);
    return (d?.jobs ?? []).map(j => ({ id: j.id, title: strip(j.jobTitle), company: j.companyName, url: j.url, apply: null,
      locs: [`Remote ${j.jobGeo ?? "USA"}`], published: j.pubDate ? j.pubDate.replace(" ", "T") + "Z" : null, description: `${j.jobLevel ?? ""} ${strip(j.jobDescription ?? j.jobExcerpt)}` }));
  },
};
if (PARTS.has("feeds")) {
  const cachePath = new URL("raw/startup-cache/feeds.json", D);
  const cache = existsSync(cachePath) ? JSON.parse(await readFile(cachePath, "utf8")) : {};
  const NAMES = { remotive: "Remotive", remoteok: "Remote OK", himalayas: "Himalayas", jobicy: "Jobicy" };
  for (const [name, f] of Object.entries(FEEDS)) {
    if (!cache[name] || Date.now() - Date.parse(cache[name].at) > 6 * 3600e3) {
      const list = await f().catch(() => []);
      if (list.length) cache[name] = { at: new Date().toISOString(), jobs: list.filter(j => role(j.title ?? "").family) };
    }
    let n = 0;
    for (const j of cache[name]?.jobs ?? []) {
      const found = atsTokens(j.apply ?? ""); addTokens(found, null);
      const slug = String(j.company ?? "unknown").toLowerCase().replace(/[^a-z0-9]+/g, "-");
      addJob("feed", `${name}|${slug}`, j.company, null, j, NAMES[name]); n++;
    }
    stats[name] = { techJobs: n };
  }
  await writeFile(cachePath, JSON.stringify(cache));
  console.log("feeds:", Object.fromEntries(Object.keys(FEEDS).map(k => [k, stats[k]])));
}

// ---------- write
const tokOut = Object.fromEntries(Object.entries(tokens).map(([k, v]) => [k, [...v].sort()]));
tokOut.__domains = tokenDomains;
await writeFile(new URL("startup-tokens.json", D), JSON.stringify(tokOut, null, 1));
const prevB = await read("ats-boards-startups.json", { boards: [] }), prevJ = await read("ats-jobs-startups.json", []);
// Parts not run this time keep their earlier results.
const partOf = b => b.ats === "yc" ? "yc" : b.ats === "vc" ? "vc" : "feeds";
const keepB = prevB.boards.filter(b => !PARTS.has(partOf(b))), keepJ = prevJ.filter(j => !PARTS.has(partOf(j)));
await writeFile(new URL("ats-boards-startups.json", D), JSON.stringify({ at, stats, boards: [...keepB, ...boards.values()] }, null, 1));
await writeFile(new URL("ats-jobs-startups.json", D), JSON.stringify([...keepJ, ...jobs]));
if (jobs.length) await appendFile(new URL("history/ats-jobs-seen.jsonl", D), jobs.map(j => JSON.stringify({ seenAt: at, ats: j.ats, token: j.token, company: j.company, id: j.id, title: j.title, city: j.city, remoteUS: j.remoteUS, family: j.family, level: j.level, published: j.published })).join("\n") + "\n");
const ntok = Object.entries(tokOut).filter(([k]) => !k.startsWith("__")).reduce((s, [, v]) => s + v.length, 0);
console.log(JSON.stringify({ boards: boards.size, jobs: jobs.length, dfwJobs: jobs.filter(j => j.dfw).length, entryJobs: jobs.filter(j => ENTRY.has(j.level)).length, jobBoardsFound: ntok }));
