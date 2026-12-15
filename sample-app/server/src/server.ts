import { letterPdf } from "./letter.ts";
import { applicationEducation } from "./resume.ts";
// HTTP API + scheduler. Runs inside the desktop app (Electron main process) or on its own; phones on the home network
// can connect to the same server when "Allow devices on my home network" is on.
import Fastify from "fastify";
import { randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { networkInterfaces } from "node:os";
import { DATA_DIR, PORT, RESEARCH_DIR, WEB_DIST } from "./config.ts";
import { openStore, type Protect, type Store } from "./store.ts";
import { estimate, freshMatches, plan, runMonitor, toReportJob } from "./monitor.ts";
import { effectiveLevels, interpretPrompt, jobMatches } from "./prompt.ts";
import { extractText, normalizeProjects, parseResume } from "./resume.ts";
import { boardEmployer } from "./boards.ts";
import { importResearch, starterBoards } from "./import.ts";
import { places } from "./classify.ts";
import { DEFAULT_AI, PROVIDERS, localBase, localModels, expandTitles, findClaudeCode, findCodex, type Expansion, type Secrets } from "./ai.ts";
import { scoreBatch } from "./fit-queue.ts";
import { githubProjects, prepare, tailorInput } from "./tailor.ts";
import { draftApplicationAnswer, rankProjects } from "./ai.ts";
import { preparePdf } from "./tailor-pdf.ts";
import { searchStats } from "./stats.ts";
import { DEFAULT_SEARCH, EMPTY_APPLICANT, type Applicant, type Job, type Resume, type ResumeProfile, type Run, type SavedJob, type Search, type SearchSpec, type Settings } from "./types.ts";

export interface ServerHandle { url: string; token: string; lanUrls: string[]; close(): Promise<void>; store: Store }
export interface ServerOptions {
  host?: string; port?: number; dataDir?: string; webDir?: string; readAsset?: (name: string) => Buffer | null; secrets?: Secrets;
  /** Desktop app only: open an employer's application page in the app's apply window, which fills in forms. */
  openApply?: (url: string, applicant: Applicant | null, reviewedPdf?: string) => void;
  /** Encrypts the resume and settings files (desktop app: Windows DPAPI). */
  protect?: Protect | null;
}


const strList = (x: unknown, max: number) => Array.isArray(x) ? x.filter(v => typeof v === "string" && v.trim()).map((v: string) => v.trim().slice(0, 60)).slice(0, max) : [];
/** A wording list sent back by the user interface (after the user edited it). */
function validExpansion(e: any): Expansion | null {
  if (!e || typeof e !== "object") return null;
  return { startPhrase: typeof e.startPhrase === "string" ? e.startPhrase.slice(0,120) : "", same: strList(e.same, 80), adjacent: strList(e.adjacent, 30), exclude: strList(e.exclude, 40), useAdjacent: !!e.useAdjacent,
           source: ["claude-code", "claude-api", "codex", "ollama", "local-openai", "built-in"].includes(e.source) ? e.source : "built-in", model: typeof e.model === "string" ? e.model : null,
           note: String(e.note ?? "").slice(0, 300), generatedAt: typeof e.generatedAt === "string" ? e.generatedAt : new Date().toISOString(), ...(e.error ? { error: String(e.error).slice(0, 500) } : {}) };
}

const markets=["boards","hh","trudvsem","both"];
function validSpec(b: any): SearchSpec | string {
  const s: SearchSpec = { ...DEFAULT_SEARCH, ...b, location: b?.location ?? DEFAULT_SEARCH.location };
  if (typeof s.prompt !== "string" || !s.prompt.trim()) return "Enter a job title or “Any role”.";
  if (!Array.isArray(s.levels) || !s.levels.length) return "Choose at least one experience level.";
  if (s.location.mode == null ? !s.location.dfw && !s.location.remoteUS : !["any","remote","onsite","hybrid"].includes(s.location.mode??"")) return "Choose a location mode.";
  if (!Number.isInteger(s.intervalMinutes) || s.intervalMinutes < 15 || s.intervalMinutes > 10080) return "Run it every 15 minutes to 7 days.";
  if (!(s.postedWithinHours >= 1 && s.postedWithinHours <= 720)) return "The time period must be 1 hour to 30 days.";
  if (s.startDate != null && (typeof s.startDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s.startDate)
    || !Number.isFinite(Date.parse(s.startDate)) || new Date(s.startDate).toISOString().slice(0, 10) !== s.startDate
    || Date.parse(s.startDate) > Date.now())) return "Choose a valid start date through today (UTC).";
  if (!markets.includes(s.market??"boards")) return "Invalid job source";
  const parsed=interpretPrompt(s.prompt,validExpansion(s.expansion));
  return { experienceTerms:strList(s.experienceTerms,30), manualLevels:s.manualLevels===true || (s.manualLevels==null && s.levels.length!==5), market:s.market??"boards", startDate: s.startDate ?? null, autoFit: s.autoFit === true, prompt: s.prompt.trim().slice(0, 500), levels: effectiveLevels(s,parsed), location: { mode:s.location.mode, dfw: !!s.location.dfw, remoteUS: !!s.location.remoteUS, cities: strList(s.location.cities,50) },
           postedWithinHours: s.postedWithinHours, intervalMinutes: s.intervalMinutes, hideCitizenship: !!s.hideCitizenship, expansion: validExpansion(b?.expansion) };
}
const nameFor = (prompt: string) => prompt.replace(/\s+/g, " ").trim().slice(0, 60);

export async function startServer(opts: ServerOptions = {}): Promise<ServerHandle> {
  const dataDir = opts.dataDir ?? DATA_DIR;
  await mkdir(dataDir, { recursive: true });
  const tokenFile = `${dataDir}/token`;
  if (!existsSync(tokenFile)) await writeFile(tokenFile, randomBytes(24).toString("base64url"), { mode: 0o600 });
  const TOKEN = (await readFile(tokenFile, "utf8")).trim();
  const { store, kind: storeKind } = await openStore(dataDir, opts.protect ?? null);
  const settings0 = await store.getSettings();
  const host = opts.host ?? (process.env.HOST ?? (settings0.lan || process.argv.includes("--lan") ? "0.0.0.0" : "127.0.0.1"));
  const port = opts.port ?? PORT;
  const secrets: Secrets | null = opts.secrets ?? null;
  const storedHh = await secrets?.get("hh-api");
  let hh: import("./russia.ts").HhAuth | undefined = storedHh ? JSON.parse(storedHh) : undefined;
  const expand = async (prompt: string) => expandTitles(prompt, (await store.getResume())?.profile ?? null, (await store.getSettings()).ai, secrets, dataDir);

  // First start: load the employer research automatically when it is next to the app.
  if (!(await store.listEmployers()).length && existsSync(`${RESEARCH_DIR}/employers.json`)) {
    await importResearch(RESEARCH_DIR, dataDir, new Set(settings0.tiers), store);
  } else if (!(await store.listEmployers()).length) await store.replaceEmployers(starterBoards());

  // ---------------------------------------------------------------- events (server-sent; read with fetch so the token stays in a header)
  const listeners = new Map<(data: string) => void, () => void>();
  const emit = (e: object) => { const s = `data: ${JSON.stringify(e)}\n\n`; for (const l of listeners.keys()) l(s); };

  // ---------------------------------------------------------------- runs + schedule
  let current: Promise<Run> | null = null, currentRun: Run | null = null, progress: object | null = null;
  const pending = new Set<string>();
  let activeIds = new Set<string>();
  let scoring: Promise<Awaited<ReturnType<typeof scoreBatch>>> | null = null;
  let retryAt = 0, closing = false;
  const score = (id?: string) => {
    scoring = scoreBatch(store, secrets, dataDir, id).then(result => {
      if (result?.changed) emit({ type: "fit-updated", completed: result.completed });
      if (result?.error) retryAt = Date.now() + 3600_000;
      return result;
    }).finally(() => { scoring = null; });
    return scoring;
  };
  const processQueue = () => {
    if (closing || current || scoring || Date.now() < retryAt) return;
    void score().catch(() => { retryAt = Date.now() + 3600_000; });
  };
  const fitTimer = setInterval(processQueue, 60_000);
  const startRun = (trigger: Run["trigger"], searches: Search[]) => {
    if (current) { searches.forEach(s => pending.add(s.id)); return false; }
    activeIds = new Set(searches.map(s => s.id));
    current = runMonitor(store, { hh, trigger, searches, cacheDir: `${dataDir}/site-cache`, emit: e => {
      if (e.type === "run-started" || e.type === "run-finished") currentRun = e.type === "run-started" ? (e as any).run : null;
      if (e.type === "run-progress") progress = e; if (e.type === "run-finished") progress = null;
      emit(e);
    } }).finally(async () => {
      const waiting = pending.size ? await store.searches() : [];
      const next = waiting.filter(s => pending.has(s.id));
      pending.clear();
      activeIds.clear();
      current = null; currentRun = null;
      if (!closing && next.length) startRun("manual", next);
      else processQueue();
    });
    return true;
  };
  const nextRunAt = (s: Search) => !s.enabled ? null : s.lastRunAt ? Date.parse(s.lastRunAt) + s.intervalMinutes * 60000 : Date.now();
  const tick = setInterval(async () => {
    if (current) return;
    const due = (await store.searches()).filter(s => { const n = nextRunAt(s); return n != null && Date.now() >= n; });
    if (due.length) startRun("schedule", due);
  }, 30000);

  // ---------------------------------------------------------------- HTTP
  const app = Fastify({ logger: false, bodyLimit: 20 * 1024 * 1024 });
  const tokenBuf = Buffer.from(TOKEN);
  app.addHook("onRequest", async (req, reply) => {
    if (!req.url.startsWith("/api/") || req.url === "/api/pair") return;
    const got = Buffer.from(String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
    if (got.length !== tokenBuf.length || !timingSafeEqual(got, tokenBuf)) return reply.code(401).send({ error: "token required" });
  });
  const lanUrls = () => host === "0.0.0.0" ? Object.values(networkInterfaces()).flat().filter(i => i?.family === "IPv4" && !i.internal).map(i => `http://${i!.address}:${port}/`) : [];

  // The desktop apply window opens on the PC: only offer it to the PC itself, not to phones on the home network.
  const fromThisPc = (req: { ip: string }) => /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(req.ip);
  // ---- pairing a phone: the PC shows a 6-digit code for 10 minutes; the phone trades it for the token once.
  // Five wrong codes cancel it, so guessing has a 1 in 200,000 chance at best.
  let pairing: { code: string; until: number; tries: number } | null = null;
  app.post("/api/pair/start", async (req, reply) => {
    if (!fromThisPc(req)) return reply.code(403).send({ error: "Start pairing on the PC." });
    pairing = { code: String(randomInt(0, 1e6)).padStart(6, "0"), until: Date.now() + 10 * 60000, tries: 0 };
    return { code: pairing.code, expiresAt: new Date(pairing.until).toISOString(), addresses: lanUrls().map(u => u.replace(/^http:\/\/|\/$/g, "")) };
  });
  app.post<{ Body: { code?: string } }>("/api/pair", async (req, reply) => {
    const p = pairing, code = String(req.body?.code ?? "").replace(/\D/g, "");
    if (!p || p.until < Date.now()) { pairing = null; return reply.code(410).send({ error: "No pairing code is active. On the PC: Settings → Phone → Show pairing code." }); }
    if (code.length !== 6 || !timingSafeEqual(Buffer.from(code), Buffer.from(p.code))) {
      if (++p.tries >= 5) pairing = null;
      return reply.code(401).send({ error: pairing ? "Wrong code." : "Wrong code five times: show a new code on the PC." });
    }
    pairing = null;
    return { token: TOKEN };
  });
  app.get("/api/status", async req => {
    const [settings, employers, runs, resume] = await Promise.all([store.getSettings(), store.listEmployers(), store.runs(), store.getResume()]);
    const planned = await plan(store, settings);
    const states=await store.sourceStates();
    const sourceNotes=Object.fromEntries(["trudvsem","hh"].map(k=>[k,states.get(k+":ru")?.note??null]));
    return { hhReady:!!hh, sourceNotes, store: storeKind, hasResume: !!resume, employers: new Set(planned.map(p=>p.employer.id)).size, searchDefaults: settings.searchDefaults, sources: planned.length,
             sourceStatus: planned.reduce<Record<string, number>>((m, p) => { const k = p.state?.status ?? "never read"; m[k] = (m[k] ?? 0) + 1; return m; }, {}),
             estimate: estimate(planned, settings.runBudgetMinutes), running: currentRun, progress, lastRun: runs.find(r => r.status !== "running") ?? null,
             researchDir: RESEARCH_DIR, lan: settings.lan, listeningOnLan: host === "0.0.0.0", lanUrls: lanUrls(),
             applicantReviewed: !!settings.applicantOverrides, autofill: !!opts.openApply && fromThisPc(req), thisPc: fromThisPc(req),
             ai: { configured: !!settings.ai.configured, provider: settings.ai.provider, claudeCode: findClaudeCode(settings.ai.claudeCodePath), codex: findCodex(settings.ai.codexPath),
                   hasApiKey: !!((await secrets?.get("anthropic-api-key")) ?? process.env.ANTHROPIC_API_KEY), canStoreKey: !!secrets } };
  });
  app.get("/api/ai", async () => ({...DEFAULT_AI,...(await store.getSettings()).ai}));
  app.post<{Body:{provider:string;address:string}}>("/api/ai/models", async (req,reply)=>{
    const {provider,address}=req.body??{};
    if ((provider!=="ollama" && provider!=="local-openai") || typeof address!=="string" || address.length>300)
      return reply.code(400).send({error:"Choose a local server and enter its address."});
    try { return {models:await localModels(provider,address)}; }
    catch(e){return reply.code(400).send({error:(e as Error).message});}
  });
  app.put<{Body:{token:string|null;email:string}}>("/api/hh", async (req,reply)=>{
    if(!fromThisPc(req)||!secrets) return reply.code(403).send({error:"Настройте доступ на ПК / Use the desktop app"});
    const {token,email}=req.body??{};
    if(token!==null && (typeof token!=="string" || !/^[\x21-\x7e]{8,4096}$/.test(token) || typeof email!=="string" || !/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(email)))
      return reply.code(400).send({error:"Проверьте токен и почту / Check token and email"});
    const next=token?{token,email}:undefined;
    await secrets.set("hh-api",next?JSON.stringify(next):null);
    hh=next;
    return {hhReady:!!hh};
  });
  app.get("/api/settings", async () => store.getSettings());
  app.put<{ Body: Partial<Settings> }>("/api/settings", async (req, reply) => {
    const s = await store.getSettings(), b = req.body ?? {};
    const ai = { ...DEFAULT_AI, ...s.ai, ...b.ai };
    if (!PROVIDERS.includes(ai.provider)) return reply.code(400).send({ error: "Unknown AI provider." });
    if (ai.provider==="ollama" || ai.provider==="local-openai") {
      const ollama=ai.provider==="ollama";
      const model=ollama?ai.ollamaModel:ai.localModel;
      const address=ollama?ai.ollamaUrl:ai.localUrl;
      if (typeof model!=="string" || !model.trim() || model.length>300 || typeof address!=="string" || address.length>300)
        return reply.code(400).send({error:"Enter a local server address and model name."});
      try { localBase(address,ai.provider); }
      catch(e){return reply.code(400).send({error:(e as Error).message});}
    }
    const boardUrls=b.boardUrls??s.boardUrls??[];
    if (!Array.isArray(boardUrls) || boardUrls.length>500) return reply.code(400).send({error:"Provide up to 500 employer board URLs."});
    const boards:string[]=[];
    for (const [i,address] of boardUrls.entries()) {
      try {
        boardEmployer(address);
        const u=new URL(address);
        boards.push(u.origin+"/"+u.pathname.split("/").filter(Boolean)[0]);
      } catch {return reply.code(400).send({error:"Unsupported employer board on line "+(i+1)+". Use an HTTPS board link from a listed provider."});}
    }
    const defaults=b.searchDefaults??s.searchDefaults;
    if(defaults && !["any","onsite","hybrid","remote"].includes(defaults.mode)) return reply.code(400).send({error:"Choose a work arrangement."});
    if(!markets.includes(defaults?.market??"boards")) return reply.code(400).send({error:"Invalid job source"});
    const next: Settings = { boardUrls:[...new Set(boards)],
                             searchDefaults:defaults && {market:defaults.market??"boards",prompt:String(defaults.prompt??"").trim().slice(0,500),mode:defaults.mode,cities:strList(defaults.cities,50)},
                             tiers: Array.isArray(b.tiers) && b.tiers.length ? b.tiers.filter(t => /^[ABC]$/.test(t)) : s.tiers,
                             runBudgetMinutes: b.runBudgetMinutes ?? s.runBudgetMinutes, lan: b.lan ?? s.lan,
                             applicant: s.applicant, applicantOverrides: s.applicantOverrides,
                             ai: { provider: ai.provider, configured:ai.configured===true,
                               localUrl:String(ai.localUrl??"").trim().slice(0,300),localModel:String(ai.localModel??"").trim().slice(0,300),
                               claudeCodePath: String(ai.claudeCodePath ?? "").slice(0, 500), codexPath: String(ai.codexPath ?? "").slice(0, 500), ollamaUrl: String(ai.ollamaUrl).trim().slice(0, 300), ollamaModel: String(ai.ollamaModel).trim().slice(0, 300) } };
    if (!(next.runBudgetMinutes >= 1 && next.runBudgetMinutes <= 240)) return reply.code(400).send({ error: "Run time limit must be 1–240 minutes." });
    await store.saveSettings(next);
    return { ...next, restartNeeded: next.lan !== (host === "0.0.0.0") };
  });
  app.post("/api/research/import", async (_req, reply) => {
    if (current) return reply.code(409).send({ error: "Wait for the current search run to finish." });
    const ok = await importResearch(RESEARCH_DIR, dataDir, new Set((await store.getSettings()).tiers), store);
    if (!ok) return reply.code(404).send({ error: `No employer research found in ${RESEARCH_DIR}.` });
    return { employers: (await store.listEmployers()).length };
  });
  // The Claude API key is write-only: stored encrypted by the desktop app and never sent back to any screen.
  app.put<{ Body: { key: string | null } }>("/api/ai/key", async (req, reply) => {
    if (!secrets) return reply.code(400).send({ error: "This copy of Job Monitor cannot store keys; set ANTHROPIC_API_KEY instead." });
    const key = req.body?.key?.trim() || null;
    if (key && !/^sk-ant-[\w-]{20,}$/.test(key)) return reply.code(400).send({ error: "That doesn't look like a Claude API key (it starts with sk-ant-)." });
    await secrets.set("anthropic-api-key", key);
    return { hasApiKey: !!key };
  });
  /** Generate title wordings for a prompt without saving anything (the search form shows them for editing). */
  app.post<{ Body: { prompt: string } }>("/api/expand", async (req, reply) => {
    const prompt = String(req.body?.prompt ?? "").trim().slice(0, 500);
    if (!prompt) return reply.code(400).send({ error: "Describe the roles first." });
    return expand(prompt);
  });
  app.get("/api/cities", async () => places.map(p => ({ name: p.name, county: p.county })).sort((a, b) => a.name.localeCompare(b.name)));

  // ---- resume
  app.get<{ Params: { owner: string } }>("/api/projects/:owner", async (req, reply) => {
    try { return await githubProjects(req.params.owner); }
    catch (e) { return reply.code(422).send({ error: (e as Error).message }); }
  });
  app.post("/api/resume/tailor", async (req, reply) => {
    const input = req.body as Record<string,unknown> | undefined;
    const original = input?.template === "saved" ? (await store.getResume())?.originalPdf : undefined;
    if (input?.template === "saved" && !original) return reply.code(422).send({error:"Choose your original PDF below to preview this job."});
    const parsed = tailorInput.safeParse(original ? {...input,template:"pdf:"+original,projects:[]} : input);
    if (!parsed.success) return reply.code(400).send({error:"Check your template and selected project details."});
    const {template, projects, description, key, useAI} = parsed.data;
    const job = key ? (await store.jobs()).get(key) : undefined;
    const posting = key ? [job?.title, job?.description].filter(Boolean).join("\n") : description;
    if (!posting?.trim()) return reply.code(422).send({error:"A job description is required."});
    try {
      const draft = template.startsWith("pdf:") ? await preparePdf(template.slice(4), projects, posting) : prepare(template, projects, posting);
      const ranking = useAI ? await rankProjects(posting, draft.evidence, (await store.getSettings()).ai, secrets, dataDir) : null;
      return {...await draft.render(ranking?.data?.order ?? []), titleOnly:!!job && !job.description?.trim(), model:ranking?.data ? ranking.model : null,
        warning:ranking && !ranking.data ? "AI unavailable. Used local keyword matching." : null};
    } catch (e) { return reply.code(422).send({error:(e as Error).message}); }
  });
  app.get("/api/resume", async () => {
    const r = await store.getResume();
    return r ? {...r, originalPdf:undefined, hasOriginalPdf:!!r.originalPdf} : null;
  });
  app.put<{Body:{data:string}}>("/api/resume/original", async (req, reply) => {
    const r = await store.getResume(), data = req.body?.data;
    if (!r || typeof data !== "string" || !data.startsWith("JVBERi") || data.length > 999990)
      return reply.code(400).send({error:"Choose the original Jake’s resume PDF under 730 KB."});
    const text = await extractText("original.pdf",Buffer.from(data,"base64"));
    if (text.trim() !== r.text.trim()) return reply.code(409).send({error:"This file differs from your saved resume. Save it under My Resume first."});
    await store.saveResume({...r,originalPdf:data});
    return {saved:true};
  });
  app.post<{ Body: { fileName: string; data: string } }>("/api/resume/parse", async (req, reply) => {
    const { fileName = "", data = "" } = req.body ?? {};
    try {
      const text = await extractText(fileName, Buffer.from(data, "base64"));
      return { fileName, text, profile: parseResume(text) };
    } catch (e) { return reply.code(422).send({ error: (e as Error).message }); }
  });
  app.put<{ Body: { fileName: string; text: string; profile: ResumeProfile; originalPdf?: string } }>("/api/resume", async (req, reply) => {
    const b = req.body; if (!b?.profile) return reply.code(400).send({ error: "profile required" });
    const prev = await store.getResume(), now = new Date().toISOString();
    const r: Resume = { fileName: b.fileName ?? prev?.fileName ?? "", text: String(b.text ?? prev?.text ?? "").slice(0, 300000), profile: b.profile,
                        importedAt: prev && prev.fileName === b.fileName ? prev.importedAt : now, updatedAt: now };
    r.profile = { ...r.profile, projects: normalizeProjects(r.profile.projects, r.text) };
    if (b.originalPdf && b.originalPdf.length <= 999990 && b.originalPdf.startsWith("JVBERi") &&
        (await extractText("original.pdf", Buffer.from(b.originalPdf,"base64"))).trim() === r.text.trim()) r.originalPdf=b.originalPdf;
    else if (prev?.text === r.text && prev.originalPdf) r.originalPdf=prev.originalPdf;
    await store.saveResume(r);
    return {...r,originalPdf:undefined};
  });

  // ---- searches
  const searchView = async (s: Search) => {
    const reps = (await store.reports()).filter(r => r.searchId === s.id);
    const intent=interpretPrompt(s.prompt,s.expansion);
    return { ...s, levels:effectiveLevels(s,intent), interpretation: intent.summary, nextRunAt: nextRunAt(s) && new Date(nextRunAt(s)!).toISOString(),
             reports: reps.length, jobsFound: reps.reduce((n, r) => n + r.jobs.length, 0), lastReport: reps[0] ? { id: reps[0].id, createdAt: reps[0].createdAt, jobs: reps[0].jobs.length,
               pendingScores: reps[0].spec.autoFit ? reps[0].jobs.filter(j => !j.fit).length : 0 } : null,
             running: activeIds.has(s.id), queued: pending.has(s.id) };
  };
  app.get("/api/searches", async () => Promise.all((await store.searches()).map(searchView)));
  app.post<{ Body: SearchSpec & { name?: string } }>("/api/searches/preview", async req => {
    const spec = validSpec(req.body);
    const it = interpretPrompt(req.body?.prompt ?? "", validExpansion(req.body?.expansion));
    if (typeof spec === "string") return { interpretation: it.summary, suggestedLevels: it.levels, error: spec, inPeriod: 0, anyTime: 0, sample: [] };
    const jobs = [...(await store.jobs()).values()];
    const tmp = { ...spec, name: "", enabled: true, createdAt: "", updatedAt: "", lastRunAt: null };
    const fresh = freshMatches(jobs, tmp);
    return { interpretation: it.summary, suggestedLevels: it.levels, inPeriod: fresh.length, anyTime: jobs.filter(j => jobMatches(j, tmp)).length,
             sample: fresh.slice(0, 5).map(m => ({ title: m.job.title, company: m.job.company })) };
  });
  app.post<{ Body: SearchSpec & { name?: string } }>("/api/searches", async (req, reply) => {
    const spec = validSpec(req.body); if (typeof spec === "string") return reply.code(400).send({ error: spec });
    if ((spec.market==="hh" || spec.market==="both") && !hh) return reply.code(400).send({error:"hh.ru · Настройте доступ в настройках / Set up access in Settings"});
    const now = new Date().toISOString();
    // No wordings from the form: the agent writes them now, so the first run already uses them.
    if (!spec.expansion) spec.expansion = await expand(spec.prompt);
    const s: Search = { ...spec, id: randomUUID(), name: req.body.name?.trim() || nameFor(spec.prompt), enabled: true, createdAt: now, updatedAt: now, lastRunAt: null };
    await store.saveSearch(s);
    startRun("manual", [s]); // first results right away
    return searchView(s);
  });
  app.put<{ Params: { id: string }; Body: Partial<SearchSpec> & { name?: string; enabled?: boolean } }>("/api/searches/:id", async (req, reply) => {
    const s = (await store.searches()).find(x => x.id === req.params.id); if (!s) return reply.code(404).send({ error: "not found" });
    const { id, name, enabled, createdAt, updatedAt, lastRunAt, ...old } = s;
    const spec = validSpec({ ...old, ...req.body, location: { ...old.location, ...req.body?.location } }); if (typeof spec === "string") return reply.code(400).send({ error: spec });
    // Prompt changed without new wordings from the form: write them again. Otherwise keep the edited ones.
    if (req.body.expansion === undefined) spec.expansion = spec.prompt !== s.prompt ? await expand(spec.prompt) : s.expansion ?? null;
    const next: Search = { ...s, ...spec, name: req.body.name?.trim() || s.name, enabled: req.body.enabled ?? s.enabled, updatedAt: new Date().toISOString() };
    await store.saveSearch(next);
    return searchView(next);
  });
  app.post<{ Params: { id: string } }>("/api/searches/:id/expand", async (req, reply) => {
    const s = (await store.searches()).find(x => x.id === req.params.id); if (!s) return reply.code(404).send({ error: "not found" });
    const next = { ...s, expansion: { ...(await expand(s.prompt)), useAdjacent: s.expansion?.useAdjacent ?? false }, updatedAt: new Date().toISOString() };
    await store.saveSearch(next);
    return searchView(next);
  });
  app.delete<{ Params: { id: string } }>("/api/searches/:id", async req => { await store.deleteSearch(req.params.id); pending.delete(req.params.id); return { deleted: true }; });
  app.post<{ Params: { id: string } }>("/api/searches/:id/run", async (req, reply) => {
    const s = (await store.searches()).find(x => x.id === req.params.id); if (!s) return reply.code(404).send({ error: "not found" });
    if (activeIds.has(s.id)) return reply.code(202).send({ started: false, queued: false, running: true });
    const started = startRun("manual", [s]);
    return reply.code(202).send({ started, queued: !started });
  });

  // ---- previous results
  app.get<{ Querystring: { searchId?: string } }>("/api/reports", async req =>
    (await store.reports()).filter(r => !req.query.searchId || r.searchId === req.query.searchId).slice(0, 500).map(({ jobs, ...r }) => ({ ...r, jobCount: jobs.length })));
  app.get<{ Params: { id: string } }>("/api/reports/:id", async (req, reply) => (await store.reports()).find(r => r.id === req.params.id) ?? reply.code(404).send({ error: "not found" }));
  app.get<{ Params: { key: string } }>("/api/jobs/:key", async (req, reply) => (await store.jobs()).get(req.params.key) ?? reply.code(404).send({ error: "This job is no longer stored." }));
  /** AI fit score for the report's jobs that have none yet (25 per request; the screen asks again for more). */
  app.post<{ Params: { id: string } }>("/api/reports/:id/fit", async (req, reply) => {
    if (scoring) return reply.code(409).send({ error: "Already scoring another list. Try again shortly." });
    const result = await score(req.params.id);
    if (!result) return reply.code(404).send({ error: "not found" });
    if (!result.report || result.error) return reply.code(422).send({ error: result.error });
    return { ...result.report, fitModel: result.model, remaining: result.report.jobs.filter(j => !j.fit).length };
  });
  /** Descriptive statistics for one search across all its runs: skills in demand, levels, employers, weekly volume. */
  app.get<{ Params: { id: string } }>("/api/searches/:id/stats", async (req, reply) => {
    const reps = (await store.reports()).filter(r => r.searchId === req.params.id);
    const s = (await store.searches()).find(x => x.id === req.params.id);
    if (!s && !reps.length) return reply.code(404).send({ error: "not found" });
    return searchStats(s ?? null, reps, await store.jobs(), (await store.getResume())?.profile.skills ?? []);
  });

  // ---- applying: details forms ask for, and the desktop app's autofill window
  async function applicationProfile(s: Settings) {
    const p = (await store.getResume())?.profile;
    const [first = "", ...rest] = (p?.name ?? "").trim().split(/\s+/);
    const links = p?.links ?? [];
    const entry = p?.education?.[0];
    const education = entry && applicationEducation(entry);
    const link = (pattern: RegExp) => {
      const value = links.find(l => pattern.test(l))?.trim() ?? "";
      return value && !/^https?:\/\//i.test(value) ? "https://" + value : value;
    };
    const location = p?.location?.match(/^([^,\d]+),\s*([A-Z]{2})(?:\s+(\d{5}))?$/);
    const defaults: Applicant = { ...EMPTY_APPLICANT, firstName: first, lastName: rest.join(" "),
      email: p?.email ?? "", phone: p?.phone ?? "", city: location?.[1] ?? "", state: location?.[2] ?? "", postalCode: location?.[3] ?? "",
      linkedin: link(/linkedin\.com/i), github: link(/github\.com/i),
      website: links.find(l => !/linkedin|github/i.test(l)) ?? "", school: education?.school ?? "",
      major: education?.field ?? "", degree: education?.degree ?? "", graduation: education?.end ?? "" };
    const keys = Object.keys(defaults) as (keyof Applicant)[];
    const overrides = new Set(s.applicantOverrides ?? keys.filter(k => s.applicant?.[k] && (k !== "country" || s.applicant.email || s.applicant.country !== "United States")));
    const values = { ...defaults };
    for (const k of keys) if (overrides.has(k)) Object.assign(values, { [k]: s.applicant?.[k] ?? "" });
    return { values, overrides, keys };
  }
  async function fillProfile() {
    const { values } = await applicationProfile(await store.getSettings());
    const p = (await store.getResume())?.profile;
    return { ...values, projects: p?.projects ?? [], workHistory: p?.experience?.slice(0, 10) ?? [], schools: p?.education?.slice(0, 8).map(applicationEducation) ?? [] };
  }
  app.get("/api/applicant", () => fillProfile());
  app.post<{Body:{text:string}}>("/api/cover-letter/pdf",async(req,reply)=>{
    const text=req.body?.text;
    if(typeof text!=="string"||!text.trim()||text.length>5000) return reply.code(400).send({error:"Use 1 to 5000 characters."});
    try {return {pdf:await letterPdf(text)};}
    catch(e){return reply.code(422).send({error:(e as Error).message});}
  });
  app.post<{Body: { question: string; url: string; limit?: number }}>("/api/application-answer", async (req, reply) => {
    const { question, url, limit } = req.body ?? {};
    if (typeof question !== "string" || !question.trim() || question.length > 1200 || typeof url !== "string" ||
        /password|social security|\bssn\b|gender|ethnic|veteran|disabilit|birth date|signature|sponsor|work authorization|\brace\b/i.test(question))
      return reply.code(400).send({error:"Please answer this question manually."});
    const profile = (await store.getResume())?.profile;
    if (!profile) return reply.code(400).send({error:"Save your resume in Job Monitor first."});
    const job = Array.from((await store.jobs()).values()).find(j => j.url === url);
    const posting = job ? [job.title,job.company,job.description].join("\n") : "";
    const letter=/^(?:Cover letter|Сопроводительное письмо)$/i.test(question.trim());
    if(letter && !job) return reply.code(400).send({error:"Open the saved job in Job Monitor to generate a tailored cover letter."});
    const signature=letter && profile.name?.trim() ? "\n"+profile.name.trim() : "";
    const max = (Number.isInteger(limit) && limit! > 0 ? Math.min(3000, limit!) : letter ? 2000 : 1200)-signature.length;
    if(letter && max<60) return reply.code(400).send({error:"This field is too short for a letter."});
    const draft = await draftApplicationAnswer(question.trim(), max, posting, profile, (await store.getSettings()).ai, secrets, dataDir);
    if (!draft.data?.answer.trim()) return reply.code(503).send({error:"No draft returned. Check your AI provider in Job Monitor settings."});
    return {answer:draft.data.answer.trim()+signature, model:draft.model, ...(letter?{target:job!.title+" · "+job!.company, titleOnly:!job!.description?.trim()}:{})};
  });
  app.put<{ Body: Partial<Applicant> }>("/api/applicant", async req => {
    const s = await store.getSettings();
    const { values, overrides, keys } = await applicationProfile(s);
    for (const k of keys) {
      const raw = req.body?.[k];
      if (typeof raw !== "string") continue;
      const value = raw.trim().slice(0, 300);
      if (["authorizedUS", "needsSponsorship", "over18", "relocate", "travel", "onsite", "hybrid", "disability", "veteran", "hispanic"].includes(k) && !["", "yes", "no"].includes(value)) continue;
      if (value !== values[k]) overrides.add(k);
      Object.assign(values, { [k]: value });
    }
    await store.saveSettings({ ...s, applicant: values, applicantOverrides: [...overrides] });
    return values;
  });
  app.post<{ Body: { url: string; preview?: boolean; reviewedPdf?: string } }>("/api/apply", async (req, reply) => {
    if (!opts.openApply || !fromThisPc(req)) return reply.code(400).send({ error: "Autofill works in the desktop app and the Android app." });
    const url = String(req.body?.url ?? "");
    if (!/^https:\/\//i.test(url)) return reply.code(400).send({ error: "Only https job pages can be opened." });
    const pdf=req.body.reviewedPdf;
    if (pdf !== undefined && (typeof pdf !== "string" || pdf.length>2000000 || !pdf.startsWith("JVBERi")))
      return reply.code(400).send({error:"Expected a reviewed PDF."});
    opts.openApply(url, req.body.preview === true ? null : await fillProfile(), pdf);
    return { opened: true };
  });

  // ---- saved jobs
  app.get("/api/saved", async () => store.saved());
  app.post<{ Body: { key: string; fromSearch?: string } }>("/api/saved", async (req, reply) => {
    const j: Job | undefined = (await store.jobs()).get(req.body?.key ?? ""); if (!j) return reply.code(404).send({ error: "job not found" });
    const skills = (await store.getResume())?.profile.skills ?? [];
    const prev = (await store.saved()).find(x => x.key === j.key);
    const s: SavedJob = prev ?? { key: j.key, savedAt: new Date().toISOString(), status: "saved", note: "", fromSearch: req.body.fromSearch ?? null,
                                  job: toReportJob(j, j.postedPrecision === "exact" ? "posted-within-window" : "first-seen-within-window", skills) };
    await store.saveJob(s);
    return s;
  });
  app.put<{ Params: { key: string }; Body: { status?: SavedJob["status"]; note?: string } }>("/api/saved/:key", async (req, reply) => {
    const s = (await store.saved()).find(x => x.key === req.params.key); if (!s) return reply.code(404).send({ error: "not saved" });
    const next = { ...s, status: req.body.status ?? s.status, note: String(req.body.note ?? s.note).slice(0, 5000) };
    await store.saveJob(next);
    return next;
  });
  app.delete<{ Params: { key: string } }>("/api/saved/:key", async req => { await store.unsaveJob(req.params.key); return { deleted: true }; });

  app.get("/api/events", (req, reply) => {
    if (closing) return reply.code(503).send();
    reply.hijack();
    reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    const send = (d: string) => reply.raw.write(d);
    send(`data: ${JSON.stringify({ type: "hello", running: currentRun, progress })}\n\n`);
    const ping = setInterval(() => send(": ping\n\n"), 25000);
    listeners.set(send, () => { reply.raw.shouldKeepAlive = false; reply.raw.end(); });
    reply.raw.on("close", () => { clearInterval(ping); listeners.delete(send); });
  });

  // ---------------------------------------------------------------- user interface files
  const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".mjs": "text/javascript" };
  const webDir = opts.webDir ?? WEB_DIST;
  app.get("/*", async (req, reply) => {
    const rel = normalize(decodeURIComponent(req.url.split("?")[0]!)).replace(/\\/g, "/").replace(/^(\/?\.\.)+/, "").replace(/^\/+/, "");
    if (opts.readAsset) {
      const name = rel && opts.readAsset(rel) ? rel : "index.html", buf = opts.readAsset(name);
      return buf ? reply.type(TYPES[extname(name)] ?? "application/octet-stream").send(buf) : reply.code(500).send("user interface missing");
    }
    let file = join(webDir, rel);
    if (!rel || !file.startsWith(normalize(webDir)) || !existsSync(file)) file = join(webDir, "index.html");
    if (!existsSync(file)) return reply.code(503).type("text/plain").send("User interface not built yet: run `npm.cmd run build` in sample-app.");
    return reply.type(TYPES[extname(file)] ?? "application/octet-stream").send(await readFile(file));
  });

  await app.listen({ host, port });
  return {
    url: `http://127.0.0.1:${port}/`, token: TOKEN, lanUrls: lanUrls(), store,
    async close() {
      closing = true;
      clearInterval(fitTimer);
      clearInterval(tick);
      // The desktop renderer stays open until close() resolves, so end its live response first.
      for (const end of listeners.values()) end();
      await scoring?.catch(() => {});
      await app.close();
      await current?.catch(() => {});
      await store.close();
    },
  };
}
