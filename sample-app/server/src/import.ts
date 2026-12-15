// Load the DFW employer research (research/dfw-employers -> .local/dfw-research) into the app:
// employers of the chosen tiers that have at least one job source we can read, and the career-site cache
// so the first run does not re-download thousands of job pages.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { openStore, type Store } from "./store.ts";
import { precisionOf, type RawJob } from "./adapters.ts";
import type { Employer, Source } from "./types.ts";

const SKIP_DOMAINS = new Set(["tcdla.com"]); // research matched another organisation's career site to this domain
// Job sources the app can poll per employer. (Research also records "vc:" and "feed:" boards: those are read through
// one shared source per VC board / feed below, not per company.)
const BOARD = /^(greenhouse|lever|ashby|workday|smartrecruiters|workable|bamboohr|paylocity|recruitee|rippling|jobvite|amazon|yc)$/;
const VC_BOARDS: [string, string][] = [["jobs.techstars.com", "Techstars"], ["jobs.khoslaventures.com", "Khosla Ventures"], ["jobs.menlovc.com", "Menlo Ventures"],
  ["jobs.generalcatalyst.com", "General Catalyst"], ["jobs.accel.com", "Accel"]];
const FEEDS: [string, string][] = [["remotive", "Remotive"], ["remoteok", "Remote OK"], ["himalayas", "Himalayas"], ["jobicy", "Jobicy"]];

export function starterBoards():Employer[] {
  const out:Employer[]=[];
  // Startup aggregators: VC portfolio boards and remote-job feeds list many companies, so each is one source.
  for (const [host, name] of VC_BOARDS)
    out.push({ id: `vcboard:${host}`, name: `${name} portfolio companies`, domain: "", tier: "C", score: 0, why: [`Startup jobs from the ${name} portfolio job board`],
               dfwEmployees: null, techHub: null, sources: [{ kind: "vcboard", token: host, name }] });
  for (const [token, name] of FEEDS)
    out.push({ id: `feed:${token}`, name: `${name} (remote jobs)`, domain: "", tier: "C", score: 0, why: [`Remote job listings from ${name}, credited and linked back`],
               dfwEmployees: null, techHub: null, sources: [{ kind: "feed", token, name }] });

  return out;
}

/** Uses `into` when given (the running app's store), otherwise opens and closes the store in `dataDir`. */
export async function importResearch(researchDir: string, dataDir: string, tiers: Set<string>, into?: Store): Promise<boolean> {
  const R = (f: string) => `${researchDir}/${f}`;
  if (!existsSync(R("employers.json"))) {
    console.error(`No research output at ${researchDir}.\nRun the research first (node research/dfw-employers/run.mjs --full), or pass --research <folder>.`);
    return false;
  }
  const read = async (f: string, d: any) => existsSync(R(f)) ? JSON.parse(await readFile(R(f), "utf8")) : d;
  const { employers } = await read("employers.json", { employers: [] });
  const careers: Record<string, { careersUrl?: string; ats?: string[] }> = await read("employer-careers.json", {});
  const siteHosts: any[] = (await read("ats-boards-sites.json", { hosts: [] })).hosts.filter((h: any) => h.status === "ok");
  const hostsByDomain = Map.groupBy(siteHosts, (h: any) => h.domain as string);

  const out: Employer[] = [], ids = new Set<string>();
  for (const e of employers) {
    if (!tiers.has(e.tier) || SKIP_DOMAINS.has(e.domain)) continue; // startups found only on job boards have no domain: keep them
    const sources = new Map<string, Source>();
    const add = (s: Source) => sources.set(`${s.kind}:${s.token}`, s);
    for (const a of [...(e.ats ?? []), ...(e.domain ? careers[e.domain]?.ats ?? [] : [])]) {
      const i = a.indexOf(":"), kind = a.slice(0, i), token = a.slice(i + 1);
      if (BOARD.test(kind) && token) add({ kind: kind as Source["kind"], token });
    }
    for (const h of e.domain ? hostsByDomain.get(e.domain) ?? [] : [])
      add({ kind: h.kind === "oracle" ? "oracle" : "sitemap", token: h.host, ...(h.site ? { site: h.site } : {}), ...(h.careersUrl ? { careersUrl: h.careersUrl } : {}) });
    if (!sources.size) continue;
    const id = e.domain ?? [...sources.keys()][0]!;
    if (ids.has(id)) continue; ids.add(id);
    out.push({ id, name: e.officialName ?? e.name, domain: e.domain ?? "", tier: e.tier, score: e.score, why: e.why ?? [],
               dfwEmployees: e.dfwEmployees ?? null, techHub: e.techHub ?? null, sources: [...sources.values()] });
  }
  const startupBoards = await read("startup-tokens.json", {});
  const indexed = new Map(out.flatMap(e => e.sources.map(s => [s.kind + ":" + s.token, e] as const)));
  for (const [kind, tokens] of Object.entries(startupBoards)) {
    if (!BOARD.test(kind) || !Array.isArray(tokens)) continue;
    for (const token of tokens) {
      if (typeof token !== "string" || !token) continue;
      const id = kind + ":" + token;
      const existing = indexed.get(id);
      if (existing) { existing.startup = true; continue; }
      if (!tiers.has("C") || ids.has(id)) continue;
      ids.add(id);
      out.push({ id, name: token, domain: "", tier: "C", score: 0, startup: true,
        why: ["Discovered through startup research"], dfwEmployees: null, techHub: null,
        sources: [{ kind: kind as Source["kind"], token }] });
    }
  }
  out.push(...starterBoards());

  const { store, kind } = into ? { store: into, kind: "the app" } : await openStore(dataDir);
  await store.replaceEmployers(out);
  if (!into) await store.close();

  // Career-site cache: convert the research cache entries to the app's shape (descriptions were not kept there).
  const cacheDir = `${dataDir}/site-cache`; await mkdir(cacheDir, { recursive: true });
  let hosts = 0, cachedJobs = 0;
  for (const e of out) for (const s of e.sources) {
    if (s.kind !== "sitemap") continue;
    const name = s.token.replace(/[^a-z0-9.-]/gi, "_") + ".json", src = R(`raw/site-cache/${name}`);
    if (!existsSync(src) || existsSync(`${cacheDir}/${name}`)) continue;
    const research = JSON.parse(await readFile(src, "utf8"));
    const conv: Record<string, unknown> = {};
    for (const [u, c] of Object.entries<any>(research)) {
      const j = c.job;
      const job: RawJob | null = j ? { id: String(j.id), title: j.title, url: j.url, locs: [j.location], description: null, ...precisionOf(j.published), postedText: null } : null;
      if (job) cachedJobs++;
      conv[u] = { lastmod: c.lastmod ?? null, at: c.at, ...(c.skip ? { skip: c.skip } : {}), job };
    }
    await writeFile(`${cacheDir}/${name}`, JSON.stringify(conv)); hosts++;
  }

  const byTier: Record<string, number> = {}, kinds: Record<string, number> = {};
  for (const e of out) { byTier[e.tier] = (byTier[e.tier] ?? 0) + 1; for (const s of e.sources) kinds[s.kind] = (kinds[s.kind] ?? 0) + 1; }
  console.log(`Imported ${out.length} employers into ${kind}`);
  console.log("  by tier:", byTier);
  console.log("  sources:", kinds);
  console.log(`  career-site cache: ${hosts} new hosts, ${cachedJobs} known DFW/remote tech jobs`);
  return true;
}
