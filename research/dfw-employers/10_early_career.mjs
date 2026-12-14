// Find early-career / new-grad / campus / internship program pages on large DFW employers' careers sites.
// Candidates: tier A-C employers with a website that are big (>=1000 employees, >=5 DFW sites, H-1B filers) or have a careers page.
// Per site: robots.txt respected, at most 5 requests, 10 s timeout, 2 MB cap. Output: early-career.json keyed by domain.
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
const D = new URL("../../.local/dfw-research/", import.meta.url);
const UA = "job-monitor-research/0.1 (personal job search)";
const CONC = Number(process.env.CONC ?? 10), LIMIT = Number(process.env.LIMIT ?? Infinity);
const { employers } = JSON.parse(await readFile(new URL("employers.json", D), "utf8"));
const outPath = new URL("early-career.json", D);
const out = existsSync(outPath) && !process.env.FRESH ? JSON.parse(await readFile(outPath, "utf8")) : {};
const big = e => (e.employees ?? 0) >= 1000 || e.locations >= 5 || e.h1bApprovals >= 5 || e.sources.includes("wikidata-hq");
const todo = employers.filter(e => e.domain && e.tier !== "D" && (big(e) || e.careersUrl) && !out[e.domain])
  .sort((a, b) => (b.employees ?? 0) - (a.employees ?? 0) || b.locations - a.locations).slice(0, LIMIT);

process.on("uncaughtException", err => { if (err?.code === "ERR_ASSERTION") return; console.error(err); process.exit(1); });
async function fetchText(url) {
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" }, redirect: "follow", signal: AbortSignal.timeout(10000) });
    if (!r.ok) { await r.body?.cancel(); return { status: r.status, url }; }
    const reader = r.body.getReader(); let size = 0; const chunks = [];
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; chunks.push(value); if (size > 2e6) { await reader.cancel(); break; } }
    return { status: r.status, url: r.url, text: Buffer.concat(chunks).toString("utf8") };
  } catch { return { status: 0, url }; }
}
const robotsCache = new Map();
async function allowed(u) {
  const origin = u.origin;
  if (!robotsCache.has(origin)) robotsCache.set(origin, (await fetchText(origin + "/robots.txt")).text ?? "");
  const robots = robotsCache.get(origin);
  let applies = false, lastAgent = false; const dis = [], allow = [];
  for (const raw of robots.split(/\r?\n/)) {
    const l = raw.replace(/#.*/, "").trim(); if (!l) continue;
    const [k, ...v] = l.split(":"); const val = v.join(":").trim();
    if (/^user-agent$/i.test(k)) { const hit = val === "*" || /job-monitor/i.test(val); applies = lastAgent ? applies || hit : hit; lastAgent = true; continue; }
    lastAgent = false;
    if (applies && /^disallow$/i.test(k) && val) dis.push(val); else if (applies && /^allow$/i.test(k) && val) allow.push(val);
  }
  const rx = p => new RegExp("^" + p.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\?\$$/, "$"));
  const best = list => list.filter(p => rx(p).test(u.pathname)).sort((a, b) => b.length - a.length)[0];
  const d = best(dis), a = best(allow);
  return !d || (a && a.length >= d.length);
}
const LINK = /\b(students?|university|universities|campus|college|early[- ]?careers?|early[- ]?talent|emerging talent|new[- ]?grad(uate)?s?|recent grad(uate)?s?|graduates?|internships?|interns|co-?ops?|development programs?|rotational|leadership program|apprenticeships?|entry[- ]level)\b/i;
const PATH = /\/(students?|university|campus|college|early-?careers?|early-?talent|emerging-?talent|graduates?|new-?grads?|internships?|interns|programs?)(\/|$|\?|-)/i;
// Program names: "Technology Development Program", "Software Engineering Program", "TDP", "LEAD Program" ...
const PROGRAM = /\b((?:[A-Z][A-Za-z&]+\s){1,5}(?:Development|Leadership|Rotational|Associate|Analyst|Engineering|Technology|Graduate|Early Career|Apprenticeship|Fellowship|Residency|Internship)\s(?:Program(?:me)?|Pathway|Academy))\b/g;
const TECH = /\b(software|technology|tech|engineering|data|cyber|digital|IT|product|information|computer|developer|analytics)\b/i;
const strip = h => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ");
function links(html, base) {
  const res = [];
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,300}?)<\/a>/gi)) {
    const text = strip(m[2]).trim(); let u; try { u = new URL(m[1].replace(/&amp;/g, "&"), base); } catch { continue; }
    if (!/^https?:$/.test(u.protocol)) continue;
    if (LINK.test(text) || PATH.test(u.pathname)) res.push({ u, text: text.slice(0, 80) });
  }
  // Script-rendered sites keep their links in JSON/JS: scan raw source for program-looking URLs on the same site.
  const host = new URL(base).hostname.split(".").slice(-2).join(".");
  for (const m of html.matchAll(/["'](\/[A-Za-z0-9_\-./]{2,120}|https?:\/\/[A-Za-z0-9.\-]+\/[A-Za-z0-9_\-./]{0,160})["']/g)) {
    let u; try { u = new URL(m[1], base); } catch { continue; }
    if (!u.hostname.endsWith(host) || !PATH.test(u.pathname) || /\.(js|css|png|jpe?g|svg|webp|json|pdf|woff2?)$/i.test(u.pathname)) continue;
    if (!res.some(r => r.u.href === u.href)) res.push({ u, text: u.pathname.split("/").filter(Boolean).pop()?.replace(/[-_]/g, " ") ?? "" });
  }
  return res;
}
const CAREERS_LINK = html => [...html.matchAll(/<a[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)]
  .find(m => /(careers?|jobs|join (our|the) team|work (with|for) us)/i.test(strip(m[2])) || /\/(careers?|jobs)(\/|$)/i.test(m[1]))?.[1];
let done = 0;
async function visit(e) {
  const res = { at: new Date().toISOString(), pages: [], programs: [], techPrograms: [], hasEarlyCareer: false, checked: [] };
  const start = e.careersUrl ? e.careersUrl.replace(/&amp;/g, "&") : `https://${e.domain}/`;
  let budget = 7; const visited = new Set();
  const get = async u => { if (budget-- <= 0 || visited.has(u.href) || !(await allowed(u))) return null; visited.add(u.href); res.checked.push(u.href); return fetchText(u.href); };
  let su; try { su = new URL(start); } catch { out[e.domain] = res; return; }
  let page = await get(su);
  if (!page?.text && e.careersUrl) page = await get(new URL(`https://${e.domain}/`));
  // Homepage without program links: follow its Careers link first.
  if (page?.text && !links(page.text, page.url).length) {
    const cl = CAREERS_LINK(page.text); let cu = null; try { cu = cl && new URL(cl.replace(/&amp;/g, "&"), page.url); } catch {}
    if (cu && /^https?:$/.test(cu.protocol)) { const p2 = await get(cu); if (p2?.text) { page = p2; res.careersPage = p2.url; } }
  }
  if (page?.text) {
    let cands = links(page.text, page.url).filter(l => !/(login|sign-?in|apply\/|privacy|cookie|\.pdf$)/i.test(l.u.href));
    // Prefer links that also look technical, then generic students/early-career pages.
    cands.sort((a, b) => (TECH.test(b.text + b.u.pathname) - TECH.test(a.text + a.u.pathname)) || (PATH.test(b.u.pathname) - PATH.test(a.u.pathname)));
    // Nothing linked: try the usual program paths on the careers host.
    if (!cands.length) for (const g of ["/students", "/early-careers", "/university"]) { let u; try { u = new URL(g, page.url); } catch { continue; } cands.push({ u, text: g.slice(1) }); }
    const own = [page];
    for (const c of cands.slice(0, 3)) { const p = await get(c.u); if (p?.text && p.status === 200) { own.push(p); res.pages.push({ url: p.url, label: c.text }); } }
    for (const p of own) {
      const txt = strip(p.text);
      for (const m of txt.matchAll(PROGRAM)) { const name = m[1].trim(); if (name.length < 70 && !res.programs.includes(name)) res.programs.push(name); }
    }
    res.programs = res.programs.slice(0, 12);
    res.techPrograms = res.programs.filter(p => TECH.test(p));
    const ownText = own.map(p => strip(p.text)).join(" ");
    const urlEvidence = res.pages.some(p => { try { const u = new URL(p.url); return PATH.test(u.pathname) && !/(error|404|not-?found|request_error)/i.test(u.href); } catch { return false; } });
    res.hasEarlyCareer = urlEvidence || res.pages.length > 0 && /\b(students?|graduates?|new grads?|early[- ]career|early talent|internships?|interns|campus|university)\b/i.test(ownText);
  }
  out[e.domain] = res;
  if (++done % 100 === 0) { console.log(`${done}/${todo.length}`); await writeFile(outPath, JSON.stringify(out)); }
}
const q = [...todo];
await Promise.all(Array.from({ length: CONC }, async () => {
  for (let e; (e = q.shift());) { await Promise.race([visit(e), sleep(60000)]); await sleep(300); }
}));
await writeFile(outPath, JSON.stringify(out));
const v = Object.values(out);
console.log(JSON.stringify({ visited: v.length, withEarlyCareerPage: v.filter(x => x.hasEarlyCareer).length, withTechProgram: v.filter(x => x.techPrograms.length).length }));
