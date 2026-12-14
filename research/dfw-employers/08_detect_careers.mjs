// Visit employer websites (tier A/B/C with a domain) and detect which hiring platform their careers page uses.
// At most 4 requests per site, robots.txt respected, 10 s timeout, 2 MB cap. Output feeds 05 (new boards) and 06 (domain joins).
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
const D = new URL("../../.local/dfw-research/", import.meta.url);
const UA = "job-monitor-research/0.1 (personal job search)";
const TIERS = new Set((process.env.TIERS ?? "A,B,C").split(","));
const LIMIT = Number(process.env.LIMIT ?? Infinity), CONC = Number(process.env.CONC ?? 12);
const { employers } = JSON.parse(await readFile(new URL("employers.json", D), "utf8"));
const outPath = new URL("employer-careers.json", D);
const out = existsSync(outPath) ? JSON.parse(await readFile(outPath, "utf8")) : {};
// DOMAINS_FILE=json array of domains: visit exactly those (e.g. the gaps from 13_major_employers.mjs), whatever their tier.
const only = process.env.DOMAINS_FILE ? new Set(JSON.parse(await readFile(new URL(process.env.DOMAINS_FILE, D), "utf8"))) : null;
const todo = employers.filter(e => e.domain && !out[e.domain] && (only ? only.has(e.domain) : TIERS.has(e.tier))).slice(0, LIMIT);

const PATTERNS = [
  ["workday", /https?:\/\/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([A-Za-z0-9_-]+)/g, m => `${m[1]}|${m[2]}|${m[3]}`],
  ["greenhouse", /(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([A-Za-z0-9_.-]+)/g, m => m[1].toLowerCase()],
  ["greenhouse", /boards-api\.greenhouse\.io\/v1\/boards\/([A-Za-z0-9_.-]+)/g, m => m[1].toLowerCase()],
  ["lever", /jobs(?:\.eu)?\.lever\.co\/([A-Za-z0-9_.-]+)/g, m => m[1].toLowerCase()],
  ["ashby", /jobs\.ashbyhq\.com\/([A-Za-z0-9_.%-]+)/g, m => decodeURIComponent(m[1]).toLowerCase()],
  ["icims", /([a-z0-9-]+)\.icims\.com/g, m => m[1]],
  ["successfactors", /(career\d*\.successfactors\.(?:com|eu)\/[^"'\s]*company=([A-Za-z0-9_]+))/g, m => m[2]],
  ["taleo", /([a-z0-9-]+)\.taleo\.net/g, m => m[1]],
  ["smartrecruiters", /(?:careers|jobs)\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/g, m => m[1]],
  ["oracle-hcm", /([a-z0-9-]+\.fa\.[a-z0-9-]+\.oraclecloud\.com)/g, m => m[1]],
  ["workable", /apply\.workable\.com\/([A-Za-z0-9_-]+)/g, m => m[1]],
  ["bamboohr", /([a-z0-9-]+)\.bamboohr\.com/g, m => m[1]],
  ["paylocity", /recruiting\.paylocity\.com\/recruiting\/jobs\/All\/([A-Za-z0-9-]+)/g, m => m[1]],
  ["adp", /(workforcenow|myjobs)\.adp\.com/g, () => "adp"],
  ["ukg", /recruiting\d*\.ultipro\.com\/([A-Za-z0-9]+)/g, m => m[1]],
  ["jobvite", /jobs\.jobvite\.com\/([A-Za-z0-9_-]+)/g, m => m[1]],
  ["recruitee", /([a-z0-9-]+)\.recruitee\.com/g, m => m[1]],
  ["rippling", /ats\.rippling\.com\/([A-Za-z0-9_-]+)/g, m => m[1]],
  // Career-site front ends (listings rendered by JavaScript; the underlying ATS is often Workday/SuccessFactors)
  ["phenom", /(cdn\.phenompeople\.com|phenompeople|"phApp")/g, () => "phenom"],
  ["eightfold", /([a-z0-9-]+)\.eightfold\.ai/g, m => m[1]],
  ["radancy", /(radancy|tmpwebeng|tbcdn\.talentbrew\.com)/g, () => "radancy"],
  ["avature", /([a-z0-9-]+)\.avature\.net/g, m => m[1]],
];
const SKIP_TOKEN = new Set(["embed", "api", "v1", "jobs", "www", "careers", "static", "assets", "js", "css"]);
async function fetchText(url) {
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,text/plain" }, redirect: "follow", signal: AbortSignal.timeout(10000) });
    if (!r.ok) { await r.body?.cancel(); return { status: r.status }; }
    const reader = r.body.getReader(); let size = 0; const chunks = [];
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; chunks.push(value); if (size > 2e6) { await reader.cancel(); break; } }
    return { status: r.status, url: r.url, text: Buffer.concat(chunks).toString("utf8") };
  } catch (e) { return { status: 0, error: String(e.name ?? e) }; }
}
function robotsAllows(robots, path) {
  if (!robots) return true;
  // RFC 9309: consecutive user-agent lines form one group; * wildcards and $ end anchors in rules.
  let applies = false, lastWasAgent = false; const dis = [], allow = [];
  for (const raw of robots.split(/\r?\n/)) {
    const l = raw.replace(/#.*/, "").trim(); if (!l) continue;
    const [k, ...v] = l.split(":"); const val = v.join(":").trim();
    if (/^user-agent$/i.test(k)) { const hit = val === "*" || /job-monitor/i.test(val); applies = lastWasAgent ? applies || hit : hit; lastWasAgent = true; continue; }
    lastWasAgent = false;
    if (applies && /^disallow$/i.test(k) && val) dis.push(val);
    else if (applies && /^allow$/i.test(k) && val) allow.push(val);
  }
  const rx = p => new RegExp("^" + p.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\?\$$/, "$"));
  const m = p => rx(p).test(path);
  const d = dis.filter(m).sort((a, b) => b.length - a.length)[0], a = allow.filter(m).sort((a, b) => b.length - a.length)[0];
  return !d || (a && a.length >= d.length);
}
function detect(html) {
  const found = [];
  for (const [ats, re, f] of PATTERNS) for (const m of html.matchAll(re)) { const t = f(m); if (t && !SKIP_TOKEN.has(t.toLowerCase())) found.push(`${ats}:${t}`); }
  return [...new Set(found)];
}
const careerLink = html => {
  const links = [...html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)].map(m => [m[1], m[2].replace(/<[^>]+>/g, " ").trim()]);
  return links.find(([h, t]) => /\b(careers?|jobs|join (our|the) team|work (with|for) us|opportunities)\b/i.test(t) || /\/(careers?|jobs)(\/|$|\?)/i.test(h))?.[0] ?? null;
};
let done = 0;
async function visit(e) {
  const origin = `https://${e.domain}`;
  const res = { at: new Date().toISOString(), ats: [], careersUrl: null, status: null };
  const robots = (await fetchText(`${origin}/robots.txt`)).text ?? null;
  const pages = [];
  if (robotsAllows(robots, "/")) { const h = await fetchText(origin + "/"); res.status = h.status; if (h.text) pages.push(h); }
  const link = pages[0] ? careerLink(pages[0].text) : null;
  const candidates = [link, "/careers", "/jobs"].filter(Boolean);
  for (const c of candidates) {
    if (res.ats.length || pages.length >= 3) break;
    let u; try { u = new URL(c, pages[0]?.url ?? origin); } catch { continue; }
    if (u.hostname.replace(/^www\./, "").endsWith(e.domain) && !robotsAllows(robots, u.pathname)) continue;
    if (!/^https?:$/.test(u.protocol)) continue;
    const p = await fetchText(u.href);
    if (p.text) { pages.push(p); if (!res.careersUrl) res.careersUrl = p.url; }
    res.ats = detect(pages.map(x => x.text + " " + x.url).join(" "));
    if (/myworkdayjobs|greenhouse|lever\.co|ashbyhq|icims|taleo|successfactors|smartrecruiters|oraclecloud/.test(p.url ?? "")) res.careersUrl = p.url;
    // Careers landing pages usually link to the platform via a "Search jobs" button: follow one more hop.
    if (!res.ats.length && p.text && pages.length < 4) {
      const hop = [...p.text.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)]
        .find(m2 => /\b(search (all )?jobs|view (all )?(jobs|openings|positions)|open (positions|roles|jobs)|job openings|current openings|find (a )?jobs?|explore (jobs|careers|opportunities)|apply now)\b/i.test(m2[2].replace(/<[^>]+>/g, " ")))?.[1];
      if (hop) {
        let hu; try { hu = new URL(hop, p.url); } catch {}
        if (hu && /^https?:$/.test(hu.protocol) && (!hu.hostname.replace(/^www\./, "").endsWith(e.domain) || robotsAllows(robots, hu.pathname))) {
          const p2 = await fetchText(hu.href); if (p2.text || p2.url) { pages.push(p2); res.careersUrl = p2.url ?? hu.href; res.ats = detect(pages.map(x => (x.text ?? "") + " " + (x.url ?? "")).join(" ")); }
        }
      }
    }
  }
  if (!res.ats.length) res.ats = detect(pages.map(x => x.text + " " + x.url).join(" "));
  out[e.domain] = res;
  if (++done % 200 === 0) { console.log(`${done}/${todo.length}`); await writeFile(outPath, JSON.stringify(out)); }
}
// Node 24's bundled HTTP client can throw an internal assertion when a site closes a socket mid-body;
// the request's own timeout still settles it, so log and keep crawling.
let internalErrors = 0;
process.on("uncaughtException", err => { if (err?.code === "ERR_ASSERTION") { internalErrors++; return; } console.error(err); process.exit(1); });
const q = [...todo];
await Promise.all(Array.from({ length: CONC }, async () => {
  for (let e; (e = q.shift());) {
    await Promise.race([visit(e), sleep(45000).then(() => { out[e.domain] ??= { at: new Date().toISOString(), ats: [], careersUrl: null, status: "timeout" }; })]);
    await sleep(200);
  }
}));
if (internalErrors) console.log("internal HTTP client errors recovered:", internalErrors);
await writeFile(outPath, JSON.stringify(out));
const vals = Object.values(out);
const by = {}; for (const v of vals) for (const a of v.ats) { const k = a.split(":")[0]; by[k] = (by[k] ?? 0) + 1; }
console.log(JSON.stringify({ visited: vals.length, withAts: vals.filter(v => v.ats.length).length, byPlatform: by }));
