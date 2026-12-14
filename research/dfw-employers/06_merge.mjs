// Merge every source into one employer list keyed by website domain (else normalized name),
// score likelihood of hiring entry-level tech/PM/SWE in DFW, and estimate coverage.
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
const D = new URL("../../.local/dfw-research/", import.meta.url);
const j = async f => JSON.parse(await readFile(new URL(f, D), "utf8"));
const scope = await j("scope.json");
const counties = (await j("counties.geojson")).features;

// ---------- helpers
const STOP = /\b(inc|incorporated|llc|l\.l\.c|corp|corporation|co|company|ltd|limited|lp|l\.p|llp|plc|group|holdings?|the|usa|us|na|north america|of texas|texas|dallas|international|intl|services?|technologies|technology|solutions|systems|software)\b/g;
export const nameKey = s => (s ?? "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ").replace(STOP, " ").replace(/\s+/g, " ").trim();
const GENERIC_HOSTS = /(facebook|linkedin|instagram|twitter|x\.com|yelp|google|godaddysites|wixsite|square\.site|business\.site|wordpress|blogspot|weebly|squarespace|myshopify|linktr\.ee|indeed|glassdoor|greenhouse|lever\.co|ashbyhq|workday|icims|bit\.ly|tinyurl|yellowpages|bbb\.org|mapquest|nextdoor)/i;
function domain(u) {
  try {
    const h = new URL(/^https?:/i.test(u) ? u : "https://" + u).hostname.toLowerCase().replace(/^www\d?\./, "");
    if (GENERIC_HOSTS.test(h)) return null;
    const p = h.split("."); return p.length > 2 && /^(co|com|org|net|gov|ac)$/.test(p.at(-2)) ? p.slice(-3).join(".") : p.slice(-2).join(".");
  } catch { return null; }
}
function inRing(pt, ring) { let c = false; for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) { const [xi, yi] = ring[i], [xk, yk] = ring[k]; if ((yi > pt[1]) !== (yk > pt[1]) && pt[0] < (xk - xi) * (pt[1] - yi) / (yk - yi) + xi) c = !c; } return c; }
function countyOf(lon, lat) {
  for (const f of counties) {
    const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
    if (polys.some(p => inRing([lon, lat], p[0]) && !p.slice(1).some(h => inRing([lon, lat], h)))) return f.properties;
  }
  return null;
}
const employers = new Map(); const byName = new Map();
const isCaps = s => s && s === s.toUpperCase() && /[A-Z]{3}/.test(s);
const titleCase = s => s.toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase()).replace(/\b(Llc|Inc|Lp|Llp|Usa|Na|It|Ai|Ntt|At&t|Ibm)\b/g, w => w.toUpperCase());
function upsert({ name, website, key, authoritativeSite = false, official = false }) {
  const dom = website ? domain(website) : null;
  const nk = nameKey(name);
  let e = (dom && employers.get("d:" + dom)) || (nk && byName.get(nk)) || (key && employers.get(key));
  if (!e) {
    e = { name, domain: dom, keys: new Set(), sources: new Set(), evidence: [], counties: new Set(), cities: new Set(), locations: 0,
          ats: [], dfwTechPmJobs: 0, dfwEntryJobs: 0, remoteEntryJobs: 0, remoteTechPmJobs: 0, citizenJobs: 0, sampleJobs: [],
          h1bApprovals: 0, lcaFilings: 0, lcaLevelI: 0, lcaTitles: [], histEntryJobs: 0, employees: null, industries: new Set(), categories: new Set(), nameVotes: new Map(), officialName: null };
    employers.set(dom ? "d:" + dom : key ?? "n:" + nk, e);
  }
  if (dom && (!e.domain || (authoritativeSite && !e.siteAuthoritative && e.domain !== dom))) {
    e.domain = dom; employers.set("d:" + dom, e); if (authoritativeSite) e.siteAuthoritative = true;
  }
  if (nk && !byName.has(nk) && nk.length >= 3) byName.set(nk, e);
  if (name && (!e.name || (isCaps(e.name) && !isCaps(name)))) e.name = name;
  if (name && official && !e.officialName) e.officialName = name;
  if (name) e.nameVotes.set(name, (e.nameVotes.get(name) ?? 0) + 1);
  return e;
}

// ---------- 1. ATS boards + jobs (current postings, the strongest signal)
let atsBoards = [], atsJobs = [];
for (const suf of ["", "-workday", "-sites", "-usajobs", "-startups"]) if (existsSync(new URL(`ats-jobs${suf}.json`, D))) {
  atsBoards.push(...(await j(`ats-boards${suf}.json`)).boards); atsJobs.push(...await j(`ats-jobs${suf}.json`));
}
const boardJobs = Map.groupBy(atsJobs, x => x.ats + ":" + x.token);
const careers = existsSync(new URL("employer-careers.json", D)) ? await j("employer-careers.json") : {};
const tokenDomain = new Map();
for (const [dom, v] of Object.entries(careers)) for (const x of v.ats) if (!tokenDomain.has(x)) tokenDomain.set(x, dom);
// Boards with any DFW job count too: a startup with a DFW office hires there even when no tech/PM role is open today.
for (const b of atsBoards.filter(b => b.relevantDfw || b.relevantRemote || b.dfwJobs > 0)) {
  const dom = b.domain ?? tokenDomain.get(`${b.ats}:${b.token}`);
  const e = upsert({ name: b.name, website: dom ? "https://" + dom : null, key: "ats:" + b.ats + ":" + b.token, official: b.name !== b.token && !b.name.includes("|") });
  e.sources.add(b.relevantDfw ? "ats-dfw" : b.relevantRemote ? "ats-remote-us" : "ats-dfw-office");
  if (b.dfwJobs > 0) e.sources.add("dfw-office-on-job-board");
  e.ats.push(`${b.ats}:${b.token}`);
  e.dfwTechPmJobs += b.relevantDfw; e.dfwEntryJobs += b.entryDfw; e.remoteEntryJobs += b.entryRemote; e.remoteTechPmJobs += b.relevantRemote; e.citizenJobs += b.citizenDfw ?? 0;
  for (const x of boardJobs.get(b.ats + ":" + b.token) ?? []) {
    if (x.county) e.counties.add(x.county); if (x.city) e.cities.add(x.city);
    if (e.sampleJobs.length < 6 && (x.dfw || x.level !== "mid-senior")) e.sampleJobs.push({ title: x.title, url: x.url, city: x.city ?? (x.remoteUS ? "Remote US" : null), level: x.level, family: x.family, published: x.published });
  }
}
// ---------- 1b. Job history across all runs (employer "hires entry-level in general", not just today)
const histPath = new URL("history/ats-jobs-seen.jsonl", D);
if (existsSync(histPath)) {
  const seen = new Map();
  for (const l of (await readFile(histPath, "utf8")).split(/\r?\n/)) {
    if (!l) continue; const h = JSON.parse(l);
    if (!["entry", "intern", "entry-by-description"].includes(h.level)) continue;
    const k = h.ats + ":" + h.token; (seen.get(k) ?? seen.set(k, new Set()).get(k)).add(h.id);
  }
  for (const e of new Set(employers.values())) for (const a of e.ats) e.histEntryJobs += seen.get(a)?.size ?? 0;
}
// ---------- 1c. DOL LCA/PERM worksite filings (downloaded manually; see 07_import_lca.py)
if (existsSync(new URL("dol-lca-dfw.json", D))) for (const a of await j("dol-lca-dfw.json")) {
  const e = upsert({ name: a.employer });
  e.sources.add("dol-lca"); e.lcaFilings += a.filings; e.lcaLevelI += a.levelI; e.lcaTitles.push(...a.topTitles.slice(0, 3));
  a.counties.forEach(c => e.counties.add(c)); a.cities.forEach(c => e.cities.add(c));
}
// ---------- 2. USCIS H-1B employer data hub (petitioner HQ city in scope, TX)
const scopeCity = new Map(scope.places.map(p => [p.name.toUpperCase(), p]));
const csvPath = new URL("raw/uscis/h1b_2023.csv", D);
if (existsSync(csvPath)) {
  const rows = (await readFile(csvPath, "utf8")).split(/\r?\n/).slice(1);
  const parse = l => { const out = []; let cur = "", q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === "," && !q) { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out; };
  const agg = new Map();
  for (const l of rows) {
    if (!l) continue;
    const [fy, emp, ia, , ca, , naics, , st, city] = parse(l);
    if (st !== "TX" || !emp || !scopeCity.has(city)) continue;
    const a = agg.get(emp) ?? { emp, city, naics, approvals: 0 }; a.approvals += Number(ia) + Number(ca); agg.set(emp, a);
  }
  for (const a of agg.values()) {
    const e = upsert({ name: a.emp.replace(/\s+dba\s+.*/i, "") });
    e.sources.add("h1b-uscis-2023"); e.h1bApprovals += a.approvals; e.industries.add("NAICS " + a.naics);
    const p = scopeCity.get(a.city); e.counties.add(p.county); e.cities.add(p.name);
  }
}
// ---------- 3. Wikidata companies headquartered in scope
for (const c of await j("wikidata-companies.json")) {
  const e = upsert({ name: c.name, website: c.websites[0], authoritativeSite: true, official: true });
  e.sources.add("wikidata-hq"); e.evidence.push("wikidata:" + c.id);
  if (c.employees) e.employees = Math.max(e.employees ?? 0, c.employees);
  c.industries.forEach(i => e.industries.add(i));
  const cty = scope.counties.find(x => x.fips === c.countyFips); if (cty) e.counties.add(cty.name); if (c.hq) e.cities.add(c.hq);
}
// ---------- 4. OpenStreetMap offices
for (const o of await j("osm-offices.json")) {
  if (o.lon == null) continue; const c = countyOf(o.lon, o.lat); if (!c) continue;
  const e = upsert({ name: o.operator ?? o.name, website: o.website });
  e.sources.add("osm-office"); e.categories.add("office=" + o.office); e.counties.add(c.name); if (o.city) e.cities.add(o.city); e.locations++;
}
// ---------- 5. Overture places (maps); brand Wikidata IDs and large-company websites resolve the parent employer
const brands = existsSync(new URL("wikidata-brands.json", D)) ? await j("wikidata-brands.json") : {};
const large = existsSync(new URL("wikidata-large-companies.json", D)) ? await j("wikidata-large-companies.json") : [];
const largeByDomain = new Map();
for (const c of large) for (const w of c.websites) { const d = domain(w); if (d && (largeByDomain.get(d)?.employees ?? -1) < c.employees) largeByDomain.set(d, c); }
for (const p of await j("overture-employers.json")) {
  const br = p.brandWikidata ? brands[p.brandWikidata] : null;
  const site = br?.websites?.[0] ?? p.websites[0];
  const big = site ? largeByDomain.get(domain(site)) : null;
  const e = big ? upsert({ name: big.name, website: big.websites[0], authoritativeSite: true, official: true })
    : br ? upsert({ name: br.name, website: site, authoritativeSite: !!br.websites?.length, official: true })
    : upsert({ name: p.brand ?? p.name, website: p.websites[0] });
  if (big) { e.largeName ??= big.name; e.employees = Math.max(e.employees ?? 0, big.employees); big.industries.forEach(i => e.industries.add(i)); e.sources.add("large-company"); }
  if (br?.employees) e.employees = Math.max(e.employees ?? 0, br.employees);
  e.sources.add(p.tier === "tech" ? "maps-tech" : "maps-large-type"); e.categories.add(p.category);
  e.counties.add(p.county); if (p.city) e.cities.add(p.city); e.locations++;
  if (p.brandWikidata) e.evidence.push("wikidata:" + p.brandWikidata);
}

// Large companies matched to OSM/ATS/H-1B records by domain or name
for (const e of new Set(employers.values())) {
  const big = (e.domain && largeByDomain.get(e.domain)) || null;
  if (big) e.largeName ??= big.name;
  if (big && !e.sources.has("large-company")) { e.employees = Math.max(e.employees ?? 0, big.employees); e.sources.add("large-company"); if (!e.officialName) e.officialName = big.name; }
}
// Fold website-less branch/office variants into the large employer they belong to ("Lockheed Martin Missiles ..." -> Lockheed Martin).
{
  const all = [...new Set(employers.values())];
  const anchors = new Map();
  for (const e of all) if (e.domain && (e.employees ?? 0) >= 1000)
    for (const n of [e.largeName, e.officialName, e.name]) { const k = nameKey(n); if (k.length >= 4 && !anchors.has(k)) anchors.set(k, e); }
  const keys = [...anchors.keys()].sort((a, b) => b.length - a.length);
  for (const e of all) {
    if (e.domain || e.ats.length || anchors.get(nameKey(e.name)) === e) continue;
    const k = nameKey(e.name); const hit = keys.find(a => k === a || k.startsWith(a + " "));
    if (!hit) continue;
    const t = anchors.get(hit); if (t === e) continue;
    e.sources.forEach(x => t.sources.add(x)); e.counties.forEach(x => t.counties.add(x)); e.cities.forEach(x => t.cities.add(x));
    e.categories.forEach(x => t.categories.add(x)); t.locations += e.locations; t.h1bApprovals += e.h1bApprovals;
    e.merged = true;
  }
  for (const [k, v] of employers) if (v.merged) employers.delete(k);
}
for (const e of new Set(employers.values())) { const c = e.domain && careers[e.domain]; if (c) { e.careersUrl = c.careersUrl; e.platforms = [...new Set(c.ats.map(x => x.split(":")[0]))]; } }
// Early-career / campus / new-grad program pages found on the employer's own site (10_early_career.mjs)
const early = existsSync(new URL("early-career.json", D)) ? await j("early-career.json") : {};
for (const e of new Set(employers.values())) {
  const x = e.domain && early[e.domain];
  // Banks/insurers have "student" products (student checking, student auto insurance): not hiring programs.
  const PRODUCT = /\/(checking|savings|accounts?|loans?|mortgages?|credit-cards?|cards|banking|personal|insurance|auto|renters|student-loans?)(\/|$)/i;
  if (x?.hasEarlyCareer) x.pages = x.pages.filter(p => !PRODUCT.test(p.url ?? ""));
  if (x?.hasEarlyCareer && x.pages.length) e.earlyCareer = { url: x.pages[0]?.url ?? x.careersPage ?? null, programs: (x.techPrograms.length ? x.techPrograms : x.programs).slice(0, 3) };
}
// ---------- Y Combinator startups with a DFW location (open yc-oss dataset, raw/yc/all.json)
if (existsSync(new URL("raw/yc/all.json", D))) {
  const { location } = await import("./lib/classify.mjs");
  for (const c of await j("raw/yc/all.json")) {
    if (c.status !== "Active" || !location([c.all_locations ?? ""]).dfw) continue;
    const e = upsert({ name: c.name, website: c.website, official: true });
    e.sources.add("yc-startup"); if (c.isHiring) e.sources.add("yc-hiring");
    e.industries.add(c.industry ?? "startup"); e.ycBatch = c.batch; if (c.team_size) e.employees = Math.max(e.employees ?? 0, c.team_size);
    const city = location([c.all_locations]).city; if (city) e.cities.add(city);
  }
}
// ---------- Dallas Regional Chamber top employers (DFW headcount bands) + Centers of Excellence (DFW tech hubs)
{
  const major = JSON.parse(await readFile(new URL("data/dfw-major-employers.json", import.meta.url), "utf8"));
  for (const [name, band, sector, dom, aka = []] of major.employers) {
    const recs = [dom, ...aka].map(d => employers.get("d:" + d)).filter(Boolean);
    const uniq = [...new Set(recs)];
    // Prefer the record with the most job evidence (chase.com vs jpmorganchase.com).
    const e = uniq.sort((a, b) => (b.dfwTechPmJobs + b.ats.length * 5) - (a.dfwTechPmJobs + a.ats.length * 5))[0]
      ?? upsert({ name, website: "https://" + dom, authoritativeSite: true, official: true });
    for (const o of uniq.filter(x => x !== e)) {
      o.sources.forEach(x => e.sources.add(x)); o.counties.forEach(x => e.counties.add(x)); o.cities.forEach(x => e.cities.add(x));
      e.ats.push(...o.ats); e.locations += o.locations; e.dfwTechPmJobs += o.dfwTechPmJobs; e.dfwEntryJobs += o.dfwEntryJobs;
      e.remoteEntryJobs += o.remoteEntryJobs; e.remoteTechPmJobs += o.remoteTechPmJobs; e.histEntryJobs += o.histEntryJobs; e.h1bApprovals += o.h1bApprovals;
      e.sampleJobs.push(...o.sampleJobs.slice(0, 6 - e.sampleJobs.length));
      e.earlyCareer ??= o.earlyCareer; e.careersUrl ??= o.careersUrl; e.platforms = [...new Set([...(e.platforms ?? []), ...(o.platforms ?? [])])];
      e.employees = Math.max(e.employees ?? 0, o.employees ?? 0) || null;
      for (const [k, v] of employers) if (v === o) employers.set(k, e);
    }
    e.officialName = name; e.sources.add("chamber-top-employer"); e.dfwEmployees = Math.max(e.dfwEmployees ?? 0, band); e.industries.add(sector);
    const hub = major.techHub[dom] ?? aka.map(a => major.techHub[a]).find(Boolean);
    if (hub) { e.techHub = hub; e.sources.add("tech-hub"); }
  }
}
// ---------- scoring
const TECH_IND = /software|computer|information technology|internet|telecom|semiconductor|aerospace|defen[cs]e|electronics|video game|financial services|bank|insurance|consulting|NAICS 5[14]/i;
const ENTRY_PROGRAM_TYPE = /bank|insurance|airline|aerospace|defen[cs]e|consult|telecom|semiconductor|retail|automotive|health|energy|financial/i;
const list = [...new Set(employers.values())].map(e => {
  const s = e.sources; let score = 0; const why = [];
  if (e.dfwEntryJobs) { score += 50; why.push(`${e.dfwEntryJobs} entry-level tech/PM job(s) open in DFW now`); }
  else if (e.dfwTechPmJobs) { score += 30; why.push(`${e.dfwTechPmJobs} tech/PM job(s) open in DFW now`); }
  if (e.remoteEntryJobs) { score += 15; why.push(`${e.remoteEntryJobs} entry-level remote-US tech/PM job(s)`); }
  else if (e.remoteTechPmJobs && !e.dfwTechPmJobs) { score += 8; why.push(`${e.remoteTechPmJobs} remote-US tech/PM job(s)`); }
  if (e.histEntryJobs > e.dfwEntryJobs) { score += 20; why.push(`${e.histEntryJobs} entry-level tech/PM jobs seen across all runs`); }
  if (e.lcaLevelI) { score += 35; why.push(`${e.lcaLevelI} entry-level (wage Level I) tech/PM filings at DFW worksites`); }
  else if (e.lcaFilings) { score += 20; why.push(`${e.lcaFilings} tech/PM filings at DFW worksites`); }
  if (e.h1bApprovals) { score += e.h1bApprovals >= 10 ? 25 : 15; why.push(`${e.h1bApprovals} H-1B approvals (FY2023, DFW HQ) - hires professional staff`); }
  if (s.has("wikidata-hq")) { score += 8; why.push("headquartered in DFW (Wikidata)"); }
  if (e.earlyCareer) { score += 30; why.push(`early-career / student program page${e.earlyCareer.programs.length ? ": " + e.earlyCareer.programs.join(", ") : ""}`); }
  if (e.techHub) { score += 25; why.push(`DFW tech hub: ${e.techHub}`); }
  if (e.dfwEmployees >= 1000) { score += 20; why.push(`${e.dfwEmployees.toLocaleString()}+ employees in DFW (Dallas Regional Chamber 2026)`); }
  if (e.employees >= 10000) { score += 25; why.push(`~${e.employees.toLocaleString()} employees`); }
  else if (e.employees >= 1000) { score += 15; why.push(`~${e.employees.toLocaleString()} employees`); } else if (e.employees >= 200) score += 8;
  if (e.locations >= 10 && e.domain) score += 8;
  if (s.has("maps-tech")) { score += 12; why.push("tech business on maps"); }
  if (s.has("osm-office")) score += 4;
  if (s.has("dfw-office-on-job-board") && !e.dfwTechPmJobs) { score += 15; why.push("posts DFW jobs on its job board (DFW office)"); }
  if (s.has("yc-startup")) { score += 12; why.push(`Y Combinator startup (${e.ycBatch}) based in DFW${s.has("yc-hiring") ? ", hiring" : ""}`); }
  if (e.locations >= 5) { score += 6; why.push(`${e.locations} mapped locations in DFW`); }
  if ((e.employees ?? 0) >= 5000 && e.locations >= 1 && !s.has("wikidata-hq")) why.push("large employer with DFW site(s) - typically runs IT/PM/early-career programs");
  if ([...e.industries].some(i => TECH_IND.test(i))) score += 6;
  if (!e.domain && !s.has("ats-dfw") && !s.has("ats-remote-us") && !s.has("h1b-uscis-2023")) score -= 10;
  const big = e.employees ?? 0;
  // "Large" also when headcount is unknown but the employer has many DFW sites (Capital One has no Wikidata headcount).
  const large = big >= 1000 || e.dfwEmployees >= 1000 || !!e.techHub || (e.domain && e.locations >= 5) || e.h1bApprovals >= 3 || s.has("wikidata-hq");
  const tier = (e.dfwEntryJobs || e.histEntryJobs || e.lcaLevelI || (e.earlyCareer && large)) ? "A"
    : (e.dfwTechPmJobs || e.earlyCareer || e.techHub || e.dfwEmployees >= 1000 || s.has("yc-hiring") ||
       (s.has("dfw-office-on-job-board") && (s.has("maps-tech") || e.remoteTechPmJobs || [...e.industries].some(i => TECH_IND.test(i)))) || e.lcaFilings >= 2 || e.h1bApprovals >= 3 || (s.has("wikidata-hq") && big >= 500) || (big >= 1000 && e.locations >= 1) || (e.domain && e.locations >= 10)) ? "B"
    : (s.has("maps-tech") && e.domain) || s.has("dfw-office-on-job-board") || s.has("yc-startup") || e.remoteEntryJobs || s.has("wikidata-hq") || e.h1bApprovals || big >= 1000 || (e.locations >= 20 && e.domain) ? "C" : "D";
  const voted = [...e.nameVotes].sort((a, b) => b[1] - a[1])[0]?.[0];
  e.name = e.officialName ?? voted ?? e.name;
  return { name: isCaps(e.name) ? titleCase(e.name) : e.name, domain: e.domain, tier, score: Math.max(0, Math.min(100, score)), why, sources: [...s].sort(),
    counties: [...e.counties], cities: [...e.cities].slice(0, 8), locations: e.locations, ats: e.ats, dfwTechPmJobs: e.dfwTechPmJobs, dfwEntryJobs: e.dfwEntryJobs,
    remoteEntryJobs: e.remoteEntryJobs, citizenOrClearanceJobs: e.citizenJobs, histEntryJobs: e.histEntryJobs, lcaFilings: e.lcaFilings, lcaLevelI: e.lcaLevelI, lcaTitles: [...new Set(e.lcaTitles)].slice(0, 4), h1bApprovals: e.h1bApprovals, employees: e.employees,
    careersUrl: e.careersUrl ?? null, platforms: e.platforms ?? [], earlyCareer: e.earlyCareer ?? null, dfwEmployees: e.dfwEmployees ?? null, techHub: e.techHub ?? null,
    industries: [...e.industries].slice(0, 5), categories: [...e.categories].slice(0, 5), sampleJobs: e.sampleJobs, entryProgramType: ENTRY_PROGRAM_TYPE.test([...e.industries, ...e.categories].join(" ")) };
}).filter(e => e.name).sort((a, b) => a.tier.localeCompare(b.tier) || b.score - a.score);

// ---------- coverage estimate (Lincoln-Petersen across independent "hires professionals in DFW" lists)
const key = e => e.domain ?? nameKey(e.name);
const setOf = pred => new Set(list.filter(pred).map(key));
const A = setOf(e => e.sources.includes("ats-dfw")), H = setOf(e => e.h1bApprovals > 0), W = setOf(e => e.sources.includes("wikidata-hq")), M = setOf(e => e.sources.includes("maps-tech"));
const lp = (x, y) => { const m = [...x].filter(k => y.has(k)).length; return { a: x.size, b: y.size, overlap: m, estimatedTotal: m ? Math.round(x.size * y.size / m) : null }; };
const coverage = {
  note: "Lincoln-Petersen estimates assume independent lists and exact name/domain matching; imperfect matching lowers overlap and inflates the estimate, so treat as an upper bound on the unseen population.",
  atsDfw_vs_h1b: lp(A, H), atsDfw_vs_wikidata: lp(A, W), h1b_vs_wikidata: lp(H, W), h1b_vs_mapsTech: lp(H, M),
  tiers: Object.fromEntries(["A", "B", "C", "D"].map(t => [t, list.filter(e => e.tier === t).length])),
  sources: { atsBoardsPolled: atsBoards.length, atsDfw: A.size, h1b: H.size, wikidata: W.size, mapsTech: M.size, total: list.length },
};
await writeFile(new URL("employers.json", D), JSON.stringify({ at: new Date().toISOString(), coverage, employers: list }));
const cols = ["tier", "score", "name", "domain", "counties", "cities", "dfwEntryJobs", "dfwTechPmJobs", "remoteEntryJobs", "citizenOrClearanceJobs", "h1bApprovals", "employees", "ats", "sources", "why"];
const csv = [cols.join(","), ...list.filter(e => e.tier !== "D").map(e => cols.map(c => `"${String(Array.isArray(e[c]) ? e[c].join("; ") : e[c] ?? "").replace(/"/g, '""')}"`).join(","))].join("\n");
await writeFile(new URL("employers-ABC.csv", D), "﻿" + csv);
console.log(JSON.stringify(coverage, null, 1));
