// Read job postings from employer career sites that are not on Greenhouse/Lever/Ashby/Workday APIs.
//  1. Sitemap + JSON-LD reader (Phenom, Radancy/TalentBrew, Avature, iCIMS, SuccessFactors RMK, Eightfold, any site
//     that lists jobs in its sitemap and marks job pages up with schema.org JobPosting, as Google for Jobs requires).
//     Only job URLs whose title slug looks like tech/PM are fetched; Radancy/RMK URLs that name a non-DFW city are skipped.
//  2. Oracle Recruiting Cloud (Oracle HCM) public candidate-experience REST API.
// Polite by design: robots.txt + Crawl-delay respected, one request per host every GAP ms, a per-host page budget,
// one honest User-Agent, and a cache so later runs fetch only new or changed postings.
// Env: ONLY=host[,host]  LIMIT=n  CONC=6  GAP=1500  MAX_PAGES=250  REFRESH_DAYS=7
import { readFile, writeFile, appendFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { setTimeout as sleep } from "node:timers/promises";
import { location, role } from "./lib/classify.mjs";

process.on("uncaughtException", e => { if (e?.code === "ERR_ASSERTION" || /undici/i.test(String(e?.stack))) return; throw e; });
const D = new URL("../../.local/dfw-research/", import.meta.url);
const UA = "job-monitor-research/0.1 (personal job search)";
const CONC = Number(process.env.CONC ?? 6), GAP = Number(process.env.GAP ?? 1500);
const MAX_PAGES = Number(process.env.MAX_PAGES ?? 250), REFRESH_MS = Number(process.env.REFRESH_DAYS ?? 7) * 864e5;
const MAX_SITEMAPS = 40, MAX_ORACLE_PAGES = 40, MAX_ORACLE_DETAILS = 80;
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
const j = async f => JSON.parse(await readFile(new URL(f, D), "utf8"));
await mkdir(new URL("raw/site-cache/", D), { recursive: true });
await mkdir(new URL("history/", D), { recursive: true });

// ---------- targets
const careers = existsSync(new URL("employer-careers.json", D)) ? await j("employer-careers.json") : {};
const { employers } = await j("employers.json");
const empByDomain = new Map(employers.filter(e => e.domain).map(e => [e.domain, e]));
const SITE_PLATFORMS = /^(phenom|radancy|avature|icims|successfactors|eightfold|taleo|jobvite|smartrecruiters)/;
const BAD_HOST = /(^|[.-])(sit\d*|dev\d*|test|stage|staging|sandbox|uat|qa|internal|employees?|onboarding|login|cookie-policy-scripts|images?\d*|cdn\d*|static\w*|i)\./i;
const hostOf = u => { try { return new URL(u).host.toLowerCase(); } catch { return null; } };
const isMain = (h, dom) => h === dom || h === "www." + dom;

// Major DFW employers and staffing firms whose career hosts were not detected from their homepages.
// A wrong or changed host only costs a robots.txt + sitemap request and is logged as "no job sitemap".
const SEEDS = [
  ["fidelity.com", "Fidelity Investments", "jobs.fidelity.com"],
  ["att.com", "AT&T", "www.att.jobs"],
  ["toyota.com", "Toyota", "careers.toyota.com"],
  ["usaa.com", "USAA", "www.usaajobs.com"],
  ["deloitte.com", "Deloitte", "apply.deloitte.com"],
  ["libertymutual.com", "Liberty Mutual", "jobs.libertymutualgroup.com"],
  ["wellsfargo.com", "Wells Fargo", "www.wellsfargojobs.com"],
  ["verizon.com", "Verizon", "mycareer.verizon.com"],
  ["lockheedmartin.com", "Lockheed Martin", "www.lockheedmartinjobs.com"],
  ["aa.com", "American Airlines", "jobs.aa.com"],
  ["tenethealth.com", "Tenet Healthcare", "jobs.tenethealth.com"],
  ["dell.com", "Dell Technologies", "jobs.dell.com"],
  ["ibm.com", "IBM", "careers.ibm.com"],
  ["mckesson.com", "McKesson", "careers.mckesson.com"],
  ["comerica.com", "Comerica", "www.comerica.com"],
  ["ey.com", "EY", "careers.ey.com"],
  ["kpmg.com", "KPMG", "www.kpmguscareers.com"],
  ["pwc.com", "PwC", "jobs.us.pwc.com"],
  ["infosys.com", "Infosys", "career.infosys.com"],
  ["cognizant.com", "Cognizant", "careers.cognizant.com"],
  ["tcs.com", "Tata Consultancy Services", "ibegin.tcs.com"],
  ["teksystems.com", "TEKsystems", "careers.teksystems.com"],
  ["aerotek.com", "Aerotek", "jobs.aerotek.com"],
  ["insightglobal.com", "Insight Global", "jobs.insightglobal.com"],
  ["roberthalf.com", "Robert Half", "www.roberthalf.com"],
  ["randstadusa.com", "Randstad", "www.randstadusa.com"],
  ["kforce.com", "Kforce", "www.kforce.com"],
  ["apexsystems.com", "Apex Systems", "www.apexsystems.com"],
  ["revature.com", "Revature", "revature.com"],
  ["experis.com", "Experis", "www.experis.com"],
  ["modis.com", "Akkodis", "www.akkodis.com"],
  ["jpmorganchase.com", "JPMorgan Chase", "oracle:jpmc.fa.oraclecloud.com|CX_1001"],
  ["statefarm.com", "State Farm", "jobs.statefarm.com"],
  ["schwab.com", "Charles Schwab", "www.schwabjobs.com"],
  ["capitalone.com", "Capital One", "www.capitalonecareers.com"],
  ["goldmansachs.com", "Goldman Sachs", "higher.gs.com"],
  ["bankofamerica.com", "Bank of America", "careers.bankofamerica.com"],
  ["ti.com", "Texas Instruments", "careers.ti.com"],
];

const targets = new Map(); // host -> {kind, host, domain, name, site?}
const add = (t) => { if (!t.host || BAD_HOST.test(t.host + ".") || targets.has(t.host)) return; targets.set(t.host, t); };
for (const [dom, v] of Object.entries(careers)) {
  const name = empByDomain.get(dom)?.name ?? dom;
  for (const a of v.ats ?? []) {
    const [plat, tok] = [a.split(":")[0], a.slice(a.indexOf(":") + 1)];
    if (plat === "oracle-hcm") add({ kind: "oracle", host: tok, domain: dom, name, careersUrl: v.careersUrl });
    if (plat === "icims") add({ kind: "sitemap", host: `${tok}.icims.com`, domain: dom, name });
    if (plat === "avature") add({ kind: "sitemap", host: `${tok}.avature.net`, domain: dom, name });
    if (plat === "eightfold" && !/sandbox|^app$|errors/.test(tok)) add({ kind: "sitemap", host: `${tok}.eightfold.ai`, domain: dom, name });
  }
  const h = hostOf(v.careersUrl);
  if (h && (v.ats ?? []).some(a => SITE_PLATFORMS.test(a)) && (!isMain(h, dom) || /\/(careers?|jobs)/i.test(v.careersUrl)))
    add({ kind: "sitemap", host: h, domain: dom, name, careersUrl: v.careersUrl });
}
// Hand-checked career hosts of big DFW employers (data/career-sources.json).
SEEDS.push(...JSON.parse(await readFile(new URL("data/career-sources.json", import.meta.url), "utf8")).sites);
// Double-check big employers whose jobs we cannot read yet (13_major_employers gaps): try their own careers./jobs.
// subdomains. Only subdomains of the employer's own domain, so a hit is the employer's site and not a namesake.
if (existsSync(new URL("major-employers-gaps.json", D)) && process.env.GUESS !== "0")
  for (const dom of JSON.parse(await readFile(new URL("major-employers-gaps.json", D), "utf8")))
    for (const sub of ["careers", "jobs"]) SEEDS.push([dom, empByDomain.get(dom)?.name ?? dom, `${sub}.${dom}`]);
for (const [dom, name, h] of SEEDS) {
  if (h.startsWith("oracle:")) { const [host, site] = h.slice(7).split("|"); add({ kind: "oracle", host, domain: dom, name, site }); }
  else add({ kind: "sitemap", host: h, domain: dom, name });
}
let work = [...targets.values()];
if (ONLY) work = work.filter(t => ONLY.has(t.host) || ONLY.has(t.domain));
work = work.slice(0, Number(process.env.LIMIT ?? Infinity));
console.log(`targets: ${work.length} (${work.filter(t => t.kind === "oracle").length} oracle, ${work.filter(t => t.kind === "sitemap").length} sitemap)`);

// ---------- polite per-host fetching
const nextAt = new Map();
async function gate(host, delay) {
  for (;;) { const t = nextAt.get(host) ?? 0, now = Date.now(); if (now >= t) { nextAt.set(host, now + delay); return; } await sleep(t - now); }
}
async function get(url, { delay = GAP, accept = "text/html,application/xml,text/xml,application/json;q=0.9,*/*;q=0.8", max = 30e6, bin = false } = {}) {
  const host = hostOf(url); await gate(host, delay);
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: accept }, redirect: "follow", signal: AbortSignal.timeout(30000) });
    if (!r.ok) { try { await r.body?.cancel(); } catch {} return { status: r.status }; }
    const reader = r.body.getReader(); let size = 0; const chunks = [];
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; chunks.push(value); if (size > max) { await reader.cancel(); break; } }
    let buf = Buffer.concat(chunks);
    if (buf[0] === 0x1f && buf[1] === 0x8b) { try { buf = gunzipSync(buf); } catch {} }
    return { status: r.status, url: r.url, text: bin ? null : buf.toString("utf8") };
  } catch (e) { return { status: 0, error: String(e?.name ?? e) }; }
}
function robotsRules(robots) {
  const out = { dis: [], allow: [], delay: 0, sitemaps: [] };
  if (!robots) return out;
  let applies = false, lastWasAgent = false;
  for (const raw of robots.split(/\r?\n/)) {
    const l = raw.replace(/#.*/, "").trim(); if (!l) continue;
    const i = l.indexOf(":"); if (i < 0) continue; const k = l.slice(0, i).trim(), val = l.slice(i + 1).trim();
    if (/^sitemap$/i.test(k)) { out.sitemaps.push(val); continue; }
    if (/^user-agent$/i.test(k)) { const hit = val === "*" || /job-monitor/i.test(val); applies = lastWasAgent ? applies || hit : hit; lastWasAgent = true; continue; }
    lastWasAgent = false;
    if (!applies) continue;
    if (/^disallow$/i.test(k) && val) out.dis.push(val);
    else if (/^allow$/i.test(k) && val) out.allow.push(val);
    else if (/^crawl-delay$/i.test(k)) out.delay = Math.max(out.delay, Math.min(10, Number(val) || 0));
  }
  return out;
}
function allowed(rules, url) {
  let path; try { const u = new URL(url); path = u.pathname + u.search; } catch { return false; }
  const rx = p => new RegExp("^" + p.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$|\$$/, "$"));
  const m = p => { try { return rx(p).test(path); } catch { return false; } };
  const d = rules.dis.filter(m).sort((a, b) => b.length - a.length)[0], a = rules.allow.filter(m).sort((a, b) => b.length - a.length)[0];
  return !d || (a && a.length >= d.length);
}

// ---------- sitemap + JSON-LD
const JOB_URL = /\/(job|jobs|job-detail|jobdetail|jobdetails|job-description|details|position|positions|vacancy|vacancies|requisition|opening|careers\/job)s?\/[^?#]*[A-Za-z0-9]/i;
const NOT_JOB = /\/(search|category|categories|location|locations|team|teams|events?|blog|news|article|benefits|life|culture|faq|talent-?community|saved|apply|login|join)(\/|$)|search-jobs|job-search|jobs\/?$/i;
const SKIP_CHILD = /(blog|news|article|event|category|categor|location|search_quer|search-quer|page|content|static|image|video|team|benefit)/i;
function slugText(url) {
  let p; try { p = decodeURIComponent(new URL(url).pathname); } catch { return ""; }
  const segs = p.split("/").filter(s => s && !/^(job|jobs|details?|us|en|en-us|en_us|global|careers?|jobdetail|position)$/i.test(s));
  const words = segs.filter(s => /[a-z]{3,}/i.test(s)).sort((a, b) => b.length - a.length)[0] ?? "";
  return words.replace(/[-_+]+/g, " ").replace(/\.html?$/i, "").replace(/\s+/g, " ").trim();
}
// Radancy: /job/{city}/{title}/{org}/{id};  SuccessFactors RMK: /job/{City}-{Title}-{ST}-{zip}/{id}/
function slugLocationOk(url) {
  let segs; try { segs = decodeURIComponent(new URL(url).pathname).split("/").filter(Boolean); } catch { return true; }
  const i = segs.findIndex(s => /^job$/i.test(s));
  if (i >= 0 && segs.length >= i + 5 && /^\d+$/.test(segs.at(-1)) && /^\d+$/.test(segs.at(-2))) {
    const city = segs[i + 1].replace(/-/g, " ");
    if (/remote|virtual|anywhere|united states|multiple|texas|work from home|nationwide|hybrid/i.test(city)) return true;
    return location([city + ", TX"]).dfw;
  }
  const rmk = segs.find(s => /-[A-Z]{2}-\d{5}$/.test(s) || /-[A-Z]{2}$/.test(s) && /^[A-Z]/.test(s));
  if (rmk && /-[A-Z]{2}(-\d{5})?$/.test(rmk) && !/-TX(-\d{5})?$/.test(rmk) && !/remote/i.test(rmk)) return false;
  return true;
}
const unescapeHtml = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
const stripHtml = s => unescapeHtml(unescapeHtml(String(s ?? "")).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
function jobPostings(html) {
  const out = [];
  for (const m of html.matchAll(/<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data; try { data = JSON.parse(m[1].trim().replace(/^<!\[CDATA\[|\]\]>$/g, "")); } catch { try { data = JSON.parse(m[1].replace(/[\u0000-\u001f]+/g, " ")); } catch { continue; } }
    const stack = [data];
    while (stack.length) {
      const x = stack.pop(); if (!x || typeof x !== "object") continue;
      if (Array.isArray(x)) { stack.push(...x); continue; }
      const t = [].concat(x["@type"] ?? []); if (t.some(v => /JobPosting/i.test(v))) out.push(x);
      if (x["@graph"]) stack.push(x["@graph"]);
    }
  }
  return out;
}
const str = v => typeof v === "string" ? v : v?.name ?? v?.["@value"] ?? (v ? String(Object.values(v)[0] ?? "") : "");
function postingLocations(p) {
  const locs = [];
  for (const l of [].concat(p.jobLocation ?? [])) {
    const a = l?.address ?? l; if (!a) continue;
    if (typeof a === "string") { locs.push(a); continue; }
    locs.push([str(a.addressLocality), str(a.addressRegion), str(a.addressCountry)].filter(Boolean).join(", ") || str(l.name));
  }
  if (/telecommute/i.test(JSON.stringify(p.jobLocationType ?? ""))) {
    const req = [].concat(p.applicantLocationRequirements ?? []).map(str).join(" ");
    locs.push("Remote " + (req || "United States"));
  }
  return locs.filter(Boolean);
}
function toJob(t, url, p, htmlFallbackTitle) {
  const title = stripHtml(p.title ?? p.name ?? htmlFallbackTitle ?? "");
  const locs = postingLocations(p);
  const desc = stripHtml(p.description ?? "").slice(0, 30000);
  const L = location(locs), R = role(title, desc);
  const id = str(p.identifier?.value ?? p.identifier) || url;
  return { ats: "site", token: t.domain, company: stripHtml(str(p.hiringOrganization)) || t.name, id: String(id), title, url, published: p.datePosted ?? null,
           postedOn: null, updated: null, ...L, location: locs.join(" ; ").slice(0, 300), ...R, host: t.host };
}

async function readSitemaps(t, rules, base) {
  const queue = [...new Set(rules.sitemaps.filter(s => hostOf(s) && !BAD_HOST.test(hostOf(s) + ".")))];
  if (!queue.length) {
    queue.push(`${base}/sitemap.xml`, `${base}/sitemap_index.xml`);
    const p = t.careersUrl ? new URL(t.careersUrl).pathname.match(/^\/[a-z]{2}\/[a-z]{2}\//i)?.[0] : null; // Phenom locale prefix
    if (p) queue.unshift(`${base}${p}sitemap.xml`);
  }
  const seen = new Set(), urls = new Map(); let fetched = 0;
  while (queue.length && fetched < MAX_SITEMAPS) {
    const sm = queue.shift(); if (seen.has(sm)) continue; seen.add(sm);
    const r = await get(sm, { delay: Math.max(GAP, rules.delay * 1000), accept: "application/xml,text/xml,*/*;q=0.5" }); fetched++;
    if (!r.text || !/<(urlset|sitemapindex)\b/i.test(r.text.slice(0, 5000))) continue;
    if (/<sitemapindex\b/i.test(r.text)) {
      const kids = [...r.text.matchAll(/<sitemap>[\s\S]*?<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map(m => unescapeHtml(m[1]))
        .filter(k => hostOf(k) && !BAD_HOST.test(hostOf(k) + "."));
      const jobKids = kids.filter(k => /job|posting|position|requisition|career/i.test(k));
      queue.push(...(jobKids.length ? jobKids : kids.filter(k => !SKIP_CHILD.test(new URL(k).pathname))));
      continue;
    }
    for (const m of r.text.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
      const loc = m[1].match(/<loc>\s*([^<\s]+)\s*<\/loc>/i)?.[1]; if (!loc) continue;
      const u = unescapeHtml(loc), lm = m[1].match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i)?.[1] ?? null;
      let path; try { path = new URL(u).pathname; } catch { continue; }
      if (JOB_URL.test(path) && !NOT_JOB.test(path)) urls.set(u, lm);
    }
  }
  return urls;
}

async function pollSitemapHost(t) {
  const base = `https://${t.host}`;
  const robots = await get(`${base}/robots.txt`, { accept: "text/plain,*/*;q=0.5", max: 5e5 });
  if (robots.status === 0) return { ...t, status: "unreachable" };
  const rules = robotsRules(robots.text);
  if (!allowed(rules, "/")) { /* root disallowed is fine if job paths are allowed; checked per URL below */ }
  const urls = await readSitemaps(t, rules, base);
  if (!urls.size) return { ...t, status: "no job sitemap" };
  const cachePath = new URL(`raw/site-cache/${t.host.replace(/[^a-z0-9.-]/gi, "_")}.json`, D);
  const cache = existsSync(cachePath) ? JSON.parse(await readFile(cachePath, "utf8")) : {};
  const candidates = [], next = {};
  for (const [u, lm] of urls) {
    const c = cache[u];
    if (c && (c.lastmod === lm && lm || Date.now() - Date.parse(c.at) < REFRESH_MS)) { next[u] = c; continue; }
    if (!slugLocationOk(u)) { next[u] = { lastmod: lm, at: new Date().toISOString(), skip: "location" }; continue; }
    const txt = slugText(u);
    // Phenom/Radancy/iCIMS slugs carry the title; when a slug has no words at all, keep it as a candidate.
    if (txt && !role(txt).family) { next[u] = { lastmod: lm, at: new Date().toISOString(), skip: "title" }; continue; }
    if (!allowed(rules, u)) { next[u] = { lastmod: lm, at: new Date().toISOString(), skip: "robots" }; continue; }
    candidates.push([u, lm]);
  }
  candidates.sort((a, b) => String(b[1] ?? "").localeCompare(String(a[1] ?? "")));
  let pages = 0, noLd = 0;
  for (const [u, lm] of candidates.slice(0, MAX_PAGES)) {
    const r = await get(u, { delay: Math.max(GAP, rules.delay * 1000), max: 3e6 }); pages++;
    if (r.status === 404 || r.status === 410) { next[u] = { lastmod: lm, at: new Date().toISOString(), skip: "gone" }; continue; }
    if (r.status === 429 || r.status === 403) { console.log(`  ${t.host}: HTTP ${r.status}, stopping this host`); break; }
    if (!r.text) continue;
    const ps = jobPostings(r.text);
    if (!ps.length) { noLd++; next[u] = { lastmod: lm, at: new Date().toISOString(), skip: "no-jsonld" }; if (noLd >= 8 && pages === noLd) { console.log(`  ${t.host}: pages carry no JobPosting data, stopping`); break; } continue; }
    const job = toJob(t, u, ps[0], r.text.match(/<title>([^<]*)/i)?.[1]);
    next[u] = { lastmod: lm, at: new Date().toISOString(), job: job.family && (job.dfw || job.remoteUS) ? job : null, family: job.family };
  }
  await writeFile(cachePath, JSON.stringify(next));
  const jobs = Object.values(next).map(c => c.job).filter(Boolean).map(x => ({ ...x, token: t.domain, company: x.company || t.name }));
  return { ...t, status: "ok", jobUrls: urls.size, candidates: candidates.length, fetched: pages, left: Math.max(0, candidates.length - MAX_PAGES), jobs };
}

// ---------- Oracle Recruiting Cloud
async function oracleSite(t) {
  if (t.site) return [t.site];
  const fromUrl = t.careersUrl?.match(/\/sites\/(CX_?\d*)\b/i)?.[1];
  const list = fromUrl ? [fromUrl] : [];
  if (t.careersUrl && !fromUrl) {
    const r = await get(t.careersUrl, { max: 3e6 });
    for (const m of (r.text ?? "").matchAll(/sites\/(CX_?\d*)\b|siteNumber["'=:\s]+["']?(CX_?\d*)/gi)) list.push(m[1] ?? m[2]);
  }
  return [...new Set([...list, "CX_1", "CX"])];
}
async function pollOracle(t) {
  const api = `https://${t.host}/hcmRestApi/resources/latest`;
  const getJ = async u => { const r = await get(u, { delay: Math.max(GAP, 1000), accept: "application/json" }); try { return r.text ? JSON.parse(r.text) : null; } catch { return null; } };
  let site = null, first = null;
  for (const s of await oracleSite(t)) {
    const d = await getJ(`${api}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=${s},limit=100,offset=0,sortBy=POSTING_DATES_DESC`);
    if (d?.items?.[0]?.TotalJobsCount > 0) { site = s; first = d.items[0]; break; }
  }
  if (!site) return { ...t, status: "no oracle site" };
  const total = first.TotalJobsCount, reqs = [...first.requisitionList];
  for (let p = 1; reqs.length < total && p < MAX_ORACLE_PAGES; p++) {
    const d = await getJ(`${api}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=${site},limit=100,offset=${p * 100},sortBy=POSTING_DATES_DESC`);
    const list = d?.items?.[0]?.requisitionList ?? []; if (!list.length) break; reqs.push(...list);
  }
  const jobs = []; let details = 0;
  for (const q of reqs) {
    const locs = [q.PrimaryLocation, ...(q.secondaryLocations ?? []).map(s => s.Name)].filter(Boolean);
    if (/remote/i.test(q.WorkplaceType ?? q.WorkplaceTypeCode ?? "")) locs.push("Remote " + (q.PrimaryLocationCountry === "US" ? "United States" : q.PrimaryLocationCountry ?? ""));
    const L = location(locs);
    if (!role(q.Title).family || !(L.dfw || L.remoteUS)) continue;
    let desc = [q.ShortDescriptionStr, q.ExternalQualificationsStr, q.ExternalResponsibilitiesStr].filter(Boolean).join(" ");
    if (details < MAX_ORACLE_DETAILS) {
      details++;
      const d = await getJ(`${api}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${q.Id}%22,siteNumber=${site}`);
      const it = d?.items?.[0]; if (it) desc = [it.ExternalDescriptionStr, it.ExternalQualificationsStr, it.ExternalResponsibilitiesStr, it.CorporateDescriptionStr].filter(Boolean).join(" ");
    }
    jobs.push({ ats: "site", token: t.domain, company: t.name, id: String(q.Id), title: q.Title, url: `https://${t.host}/hcmUI/CandidateExperience/en/sites/${site}/job/${q.Id}`,
                published: q.PostedDate ?? null, postedOn: null, updated: null, ...L, location: locs.join(" ; ").slice(0, 300), ...role(q.Title, stripHtml(desc)), host: t.host });
  }
  return { ...t, status: "ok", site, jobUrls: total, fetched: reqs.length, jobs };
}

// ---------- run
const results = []; const queue = [...work]; let done = 0;
async function worker() {
  while (queue.length) {
    const t = queue.shift();
    let r; try { r = await (t.kind === "oracle" ? pollOracle(t) : pollSitemapHost(t)); } catch (e) { r = { ...t, status: "error " + (e?.message ?? e) }; }
    results.push(r); done++;
    const n = r.jobs?.length ?? 0;
    console.log(`[${done}/${work.length}] ${t.host} (${t.name}): ${r.status}${r.jobUrls != null ? `, ${r.jobUrls} postings, ${r.fetched} read` : ""}${n ? `, ${n} DFW/remote tech-PM` : ""}${r.left ? `, ${r.left} left for next run` : ""}`);
  }
}
await Promise.all(Array.from({ length: CONC }, worker));

const at = new Date().toISOString();
const SUF = ONLY ? "-sites-test" : "-sites";
const seenKey = new Set(); const allJobs = [];
const SKIP_DOMAINS = new Set(["tcdla.com"]); // careers detection attached another organisation's Oracle site
for (const r of results) for (const x of r.jobs ?? []) {
  if (SKIP_DOMAINS.has(x.token)) continue;
  // Re-apply the current title rules to cached jobs (seniority words, non-tech titles).
  const rt = role(x.title); if (!rt.family) continue; if (rt.level === "mid-senior") x.level = "mid-senior";
  const k = x.token + "|" + x.title + "|" + x.city; if (seenKey.has(k)) continue; seenKey.add(k); allJobs.push({ ...x, seenAt: at }); }
const byDomain = Map.groupBy(results.filter(r => r.status === "ok"), r => r.domain);
const boards = [...byDomain].map(([dom, rs]) => {
  const js = allJobs.filter(x => x.token === dom);
  const entry = x => ["entry", "intern", "entry-by-description"].includes(x.level);
  return { ats: "site", token: dom, domain: dom, name: rs[0].name, hosts: rs.map(r => r.host), totalJobs: rs.reduce((s, r) => s + (r.jobUrls ?? 0), 0),
           dfwJobs: js.filter(x => x.dfw).length, remoteUSJobs: js.filter(x => x.remoteUS).length, relevantDfw: js.filter(x => x.dfw).length, relevantRemote: js.filter(x => !x.dfw && x.remoteUS).length,
           entryDfw: js.filter(x => x.dfw && entry(x)).length, entryRemote: js.filter(x => !x.dfw && x.remoteUS && entry(x)).length, citizenDfw: js.filter(x => x.dfw && x.citizenOrClearance).length, at };
});
await writeFile(new URL(`ats-boards${SUF}.json`, D), JSON.stringify({ at, polled: results.length, rateLimited: [], hosts: results.map(({ jobs, ...r }) => ({ ...r, jobs: jobs?.length ?? 0 })), boards }, null, 1));
await writeFile(new URL(`ats-jobs${SUF}.json`, D), JSON.stringify(allJobs));
if (!ONLY && allJobs.length) {
  const histPath = new URL("history/ats-jobs-seen.jsonl", D);
  const prior = new Set(existsSync(histPath) ? (await readFile(histPath, "utf8")).split(/\r?\n/).filter(Boolean).map(l => { const h = JSON.parse(l); return h.ats + "|" + h.token + "|" + h.id; }) : []);
  const fresh = allJobs.filter(x => !prior.has(x.ats + "|" + x.token + "|" + x.id));
  if (fresh.length) await appendFile(histPath, fresh.map(x => JSON.stringify({ seenAt: at, ats: x.ats, token: x.token, company: x.company, id: x.id, title: x.title, city: x.city, remoteUS: x.remoteUS, family: x.family, level: x.level, published: x.published })).join("\n") + "\n");
}
const ok = results.filter(r => r.status === "ok");
console.log(`\nhosts ok ${ok.length}/${results.length}; jobs: DFW ${allJobs.filter(x => x.dfw).length} (entry ${allJobs.filter(x => x.dfw && x.level !== "mid-senior" && x.level !== "unspecified").length}), remote-US ${allJobs.filter(x => !x.dfw && x.remoteUS).length}`);
