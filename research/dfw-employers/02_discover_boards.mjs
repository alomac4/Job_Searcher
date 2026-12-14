// Discover public ATS board tokens (Greenhouse, Lever, Ashby, Workday) from the Common Crawl URL index.
// Resumable: each (index, host) result is cached in raw/cc-cache/.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
const OUT = new URL("../../.local/dfw-research/", import.meta.url);
const CACHE = new URL("raw/cc-cache/", OUT);
await mkdir(CACHE, { recursive: true });
const UA = { "User-Agent": "job-monitor-research/0.1 (personal job search)" };
const N_INDEXES = Number(process.env.INDEXES ?? 4);

async function get(url) {
  for (let i = 0; i < 8; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(120000) });
      if (r.ok) return await r.text();
      if (r.status === 404) return "";
    } catch { /* network/body error: retry */ }
    await sleep(4000 * (i + 1));
  }
  return null;
}
const INDEXES = JSON.parse(await get("https://index.commoncrawl.org/collinfo.json")).slice(0, N_INDEXES).map(x => x.id);
const HOSTS = {
  greenhouse: ["boards.greenhouse.io", "job-boards.greenhouse.io", "job-boards.eu.greenhouse.io"],
  lever: ["jobs.lever.co", "jobs.eu.lever.co"],
  ashby: ["jobs.ashbyhq.com"],
  workday: ["myworkdayjobs.com"], // domain match: {tenant}.wdN.myworkdayjobs.com/{locale?}/{site}/...
};
const SKIP = new Set(["embed", "api", "v1", "static", "assets", "favicon.ico", "robots.txt", "sitemap.xml", "_next", "job_app", "jobs", "careers", "search", "wday", "cxs"]);
function token(ats, u) {
  let url; try { url = new URL(u); } catch { return null; }
  if (ats === "workday") {
    const host = url.hostname.toLowerCase();
    const m = host.match(/^([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com$/); if (!m) return null;
    const segs = url.pathname.split("/").filter(Boolean).map(s => decodeURIComponent(s));
    const site = segs.find(s => !/^[a-z]{2}(-[A-Za-z]{2})?$/.test(s) && !SKIP.has(s.toLowerCase()));
    if (!site || !/^[A-Za-z0-9_-]{2,80}$/.test(site)) return null;
    return `${m[1]}|${m[2]}|${site}`;
  }
  const q = url.searchParams.get("for"); if (ats === "greenhouse" && q) return q.toLowerCase();
  const seg = decodeURIComponent(url.pathname.split("/")[1] || "").toLowerCase();
  if (!seg || SKIP.has(seg) || !/^[a-z0-9][a-z0-9._-]{0,80}$/.test(seg)) return null;
  return seg;
}
const found = {}; let incomplete = 0;
for (const [ats, hosts] of Object.entries(HOSTS)) {
  const set = new Set();
  for (const idx of INDEXES) for (const h of hosts) {
    const cf = new URL(`${idx}_${h}.json`, CACHE);
    if (existsSync(cf)) { JSON.parse(await readFile(cf, "utf8")).forEach(t => set.add(t)); continue; }
    const match = ats === "workday" ? "&matchType=domain" : "";
    const base = `https://index.commoncrawl.org/${idx}-index?url=${h}${ats === "workday" ? "" : "/*"}${match}&output=json&fl=url`;
    const meta = await get(base + "&showNumPages=true");
    if (meta == null) { incomplete++; console.log("skip (index unavailable)", idx, h); continue; }
    const n = JSON.parse(meta || '{"pages":0}').pages;
    const local = new Set(); let ok = true;
    for (let p = 0; p < n; p++) {
      let urls = null;
      for (let attempt = 0; attempt < 4 && !urls; attempt++) {
        const body = await get(`${base}&page=${p}`);
        if (body == null) break;
        try { urls = body.split("\n").filter(Boolean).map(l => JSON.parse(l).url); } catch { await sleep(5000); }
      }
      if (!urls) { ok = false; console.log("page failed", idx, h, p); continue; }
      for (const u of urls) { const t = token(ats, u); if (t) local.add(t); }
      await sleep(1500);
    }
    local.forEach(t => set.add(t));
    if (ok) await writeFile(cf, JSON.stringify([...local])); else incomplete++;
    console.log(ats, idx, h, "pages", n, "tokens", local.size, "total", set.size);
  }
  found[ats] = [...set].sort();
}
await writeFile(new URL("ats-tokens.json", OUT), JSON.stringify({ indexes: INDEXES, at: new Date().toISOString(), incompleteSegments: incomplete, ...found }, null, 1));
console.log(JSON.stringify({ incomplete, ...Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.length])) }));
