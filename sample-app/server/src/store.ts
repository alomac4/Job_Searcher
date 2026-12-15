// Storage. MongoDB when MONGODB_URI is set (the stack in Plan.md); otherwise JSON files in the data folder so the app
// runs with no database. Both implement the same interface.
import { readFile, writeFile, mkdir, rename, unlink } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import type { Employer, Job, Report, Resume, Run, SavedJob, Search, Settings, SourceState } from "./types.ts";
import { DEFAULT_SETTINGS } from "./types.ts";

import { normalizeProjects } from "./resume.ts";

function readResume(r: Resume | null) {
  if (!r) return null;
  return { ...r, profile: { ...r.profile, projects: normalizeProjects(r.profile.projects, r.text ?? "") } };
}

export interface Store {
  getSettings(): Promise<Settings>;
  saveSettings(s: Settings): Promise<void>;
  getResume(): Promise<Resume | null>;
  saveResume(r: Resume): Promise<void>;
  replaceEmployers(list: Employer[]): Promise<void>;
  listEmployers(): Promise<Employer[]>;
  sourceStates(): Promise<Map<string, SourceState>>;
  saveSourceState(s: SourceState): Promise<void>;
  upsertJobs(jobs: Job[]): Promise<void>;
  jobs(): Promise<Map<string, Job>>;
  searches(): Promise<Search[]>;
  saveSearch(s: Search): Promise<void>;
  deleteSearch(id: string): Promise<void>;
  addReport(r: Report): Promise<void>;
  updateReport(r: Report): Promise<void>;
  reports(): Promise<Report[]>;   // newest first
  saved(): Promise<SavedJob[]>;   // newest first
  saveJob(s: SavedJob): Promise<void>;
  unsaveJob(key: string): Promise<void>;
  saveRun(r: Run): Promise<void>;
  runs(): Promise<Run[]>;         // newest first
  close(): Promise<void>;
}

const mergeSettings = (s: Partial<Settings> | null): Settings => ({ ...DEFAULT_SETTINGS, ...Object.fromEntries(Object.entries(s ?? {}).filter(([, v]) => v != null)) });
const newestFirst = <T>(xs: T[], k: keyof T) => [...xs].sort((a, b) => String(b[k]).localeCompare(String(a[k])));

// ------------------------------------------------------------------ JSON files
interface FileData {
  settings: Settings | null; resume: Resume | null; employers: Employer[]; sources: Record<string, SourceState>; jobs: Record<string, Job>;
  searches: Record<string, Search>; reports: Report[]; saved: Record<string, SavedJob>; runs: Run[];
}
/** Encryption for personal files, supplied by the host (the desktop app: Windows DPAPI via Electron safeStorage). */
export interface Protect { encrypt(s: string): Buffer; decrypt(b: Buffer): string }
// The resume and the settings (which hold the autofill details: address, phone...) are personal.
const SENSITIVE = new Set<string>(["resume", "settings"]);

class FileStore implements Store {
  private dir: string;
  private protect: Protect | null;
  private data: FileData = { settings: null, resume: null, employers: [], sources: {}, jobs: {}, searches: {}, reports: [], saved: {}, runs: [] };
  private dirty = new Set<keyof FileData>();
  private unreadable = new Set<keyof FileData>(); // encrypted files this process cannot open: never overwrite them
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> = Promise.resolve();
  constructor(dir: string, protect: Protect | null = null) { this.dir = dir; this.protect = protect; }
  async open() {
    await mkdir(this.dir, { recursive: true });
    for (const k of Object.keys(this.data) as (keyof FileData)[]) {
      const f = `${this.dir}/${k}.json`, enc = `${f}.enc`;
      const sensitive = SENSITIVE.has(k);
      let text: string | null = null;
      // Use whichever copy is newer (a run without encryption, e.g. `npm start`, may have written a plain file).
      const encNewer = existsSync(enc) && (!existsSync(f) || statSync(enc).mtimeMs >= statSync(f).mtimeMs);
      if (sensitive && encNewer) {
        if (!this.protect) { this.unreadable.add(k); continue; }
        try { text = this.protect.decrypt(await readFile(enc)); } catch { this.unreadable.add(k); continue; }
      } else if (existsSync(f)) {
        text = await readFile(f, "utf8");
        if (sensitive && this.protect) this.dirty.add(k); // written back encrypted (and the plain file removed) on the next flush
      }
      if (text == null) continue;
      const v = JSON.parse(text);
      // Older sample versions stored settings with criteria/resume text: keep only what still applies.
      (this.data as any)[k] = k === "settings" ? Object.fromEntries(Object.entries({ tiers: v.tiers ?? v.criteria?.tiers, runBudgetMinutes: v.runBudgetMinutes, lan: v.lan, ai: v.ai, applicant: v.applicant, applicantOverrides: v.applicantOverrides, searchDefaults:v.searchDefaults, boardUrls:v.boardUrls }).filter(([, x]) => x !== undefined)) : v;
    }
    for (const j of Object.values(this.data.jobs)) j.baseline ??= true; // jobs from before the baseline flag
    this.data.reports = this.data.reports.filter(r => r.searchId);   // reports from before searches existed
    this.data.runs = this.data.runs.filter(r => Array.isArray(r.reportIds));
    if (this.dirty.size) this.touch([...this.dirty][0]!);
    return this;
  }
  private touch(k: keyof FileData) {
    this.dirty.add(k);
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.writing = this.writing.then(() => this.flush()); }, 500);
  }
  private async flush() {
    const keys = [...this.dirty]; this.dirty.clear();
    for (const k of keys) {
      const f = `${this.dir}/${k}.json`;
      if (SENSITIVE.has(k) && this.protect) {
        await writeFile(f + ".enc.tmp", this.protect.encrypt(JSON.stringify(this.data[k]))); await rename(f + ".enc.tmp", f + ".enc");
        if (existsSync(f)) await unlink(f);
        continue;
      }
      if (this.unreadable.has(k)) continue;
      await writeFile(f + ".tmp", JSON.stringify(this.data[k])); await rename(f + ".tmp", f); // atomic replace
    }
  }
  async getSettings() { return mergeSettings(this.data.settings); }
  async saveSettings(s: Settings) { this.data.settings = s; this.touch("settings"); }
  async getResume() { return readResume(this.data.resume); }
  async saveResume(r: Resume) { this.data.resume = r; this.touch("resume"); }
  async replaceEmployers(list: Employer[]) { this.data.employers = list; this.touch("employers"); }
  async listEmployers() { return this.data.employers; }
  async sourceStates() { return new Map(Object.entries(this.data.sources)); }
  async saveSourceState(s: SourceState) { this.data.sources[s.key] = s; this.touch("sources"); }
  async upsertJobs(jobs: Job[]) { for (const j of jobs) this.data.jobs[j.key] = j; if (jobs.length) this.touch("jobs"); }
  async jobs() { return new Map(Object.entries(this.data.jobs)); }
  async searches() { return newestFirst(Object.values(this.data.searches), "createdAt"); }
  async saveSearch(s: Search) { this.data.searches[s.id] = s; this.touch("searches"); }
  async deleteSearch(id: string) { delete this.data.searches[id]; this.touch("searches"); }
  async addReport(r: Report) { this.data.reports.unshift(r); this.touch("reports"); }
  async updateReport(r: Report) { const i = this.data.reports.findIndex(x => x.id === r.id); if (i >= 0) { this.data.reports[i] = r; this.touch("reports"); } }
  async reports() { return this.data.reports; }
  async saved() { return newestFirst(Object.values(this.data.saved), "savedAt"); }
  async saveJob(s: SavedJob) { this.data.saved[s.key] = s; this.touch("saved"); }
  async unsaveJob(key: string) { delete this.data.saved[key]; this.touch("saved"); }
  async saveRun(r: Run) { const i = this.data.runs.findIndex(x => x.id === r.id); if (i >= 0) this.data.runs[i] = r; else this.data.runs.unshift(r); this.data.runs.length = Math.min(this.data.runs.length, 500); this.touch("runs"); }
  async runs() { return this.data.runs; }
  async close() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } await this.writing; await this.flush(); }
}

// ------------------------------------------------------------------ MongoDB
class MongoStore implements Store {
  private client: any; private db: any;
  async open(uri: string) {
    const { MongoClient } = await import("mongodb");
    this.client = new MongoClient(uri); await this.client.connect();
    this.db = this.client.db(process.env.MONGODB_DB ?? "job_monitor_desktop");
    await this.c("reports").createIndex({ createdAt: -1 });
    await this.c("runs").createIndex({ startedAt: -1 });
    return this;
  }
  private c(name: string) { return this.db.collection(name); }
  private strip<T>(d: any): T { if (d) delete d._id; return d as T; }
  private async all<T>(name: string, sort?: Record<string, 1 | -1>): Promise<T[]> { let q = this.c(name).find(); if (sort) q = q.sort(sort); return (await q.toArray()).map((d: any) => this.strip<T>(d)); }
  private put(name: string, id: string, doc: object) { return this.c(name).replaceOne({ _id: id }, doc, { upsert: true }); }
  async getSettings() { return mergeSettings(this.strip(await this.c("settings").findOne({ _id: "settings" }))); }
  async saveSettings(s: Settings) { await this.put("settings", "settings", s); }
  async getResume() { return readResume(this.strip<Resume | null>(await this.c("resume").findOne({ _id: "resume" }))); }
  async saveResume(r: Resume) { await this.put("resume", "resume", r); }
  async replaceEmployers(list: Employer[]) { await this.c("employers").deleteMany({}); if (list.length) await this.c("employers").insertMany(list.map(e => ({ _id: e.id, ...e }))); }
  async listEmployers() { return this.all<Employer>("employers"); }
  async sourceStates() { return new Map<string, SourceState>((await this.all<SourceState>("sources")).map((s: SourceState) => [s.key, s])); }
  async saveSourceState(s: SourceState) { await this.put("sources", s.key, s); }
  async upsertJobs(jobs: Job[]) { if (jobs.length) await this.c("jobs").bulkWrite(jobs.map(j => ({ replaceOne: { filter: { _id: j.key }, replacement: j, upsert: true } }))); }
  async jobs() { return new Map<string, Job>((await this.all<Job>("jobs")).map((j: Job) => [j.key, j])); }
  async searches() { return this.all<Search>("searches", { createdAt: -1 }); }
  async saveSearch(s: Search) { await this.put("searches", s.id, s); }
  async deleteSearch(id: string) { await this.c("searches").deleteOne({ _id: id }); }
  async addReport(r: Report) { await this.c("reports").insertOne({ _id: r.id, ...r }); }
  async updateReport(r: Report) { await this.c("reports").replaceOne({ _id: r.id }, { _id: r.id, ...r }); }
  async reports() { return this.all<Report>("reports", { createdAt: -1 }); }
  async saved() { return this.all<SavedJob>("saved", { savedAt: -1 }); }
  async saveJob(s: SavedJob) { await this.put("saved", s.key, s); }
  async unsaveJob(key: string) { await this.c("saved").deleteOne({ _id: key }); }
  async saveRun(r: Run) { await this.put("runs", r.id, r); }
  async runs() { return (await this.c("runs").find().sort({ startedAt: -1 }).limit(200).toArray()).map((d: any) => this.strip<Run>(d)); }
  async close() { await this.client?.close(); }
}

export async function openStore(dataDir: string, protect: Protect | null = null): Promise<{ store: Store; kind: string }> {
  const uri = process.env.MONGODB_URI;
  if (uri) return { store: await new MongoStore().open(uri), kind: "mongodb" };
  return { store: await new FileStore(dataDir, protect).open(), kind: `json files in ${dataDir}${protect ? " (resume and settings encrypted)" : ""}` };
}
