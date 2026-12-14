import { createHash } from "node:crypto";
import { resumeDigest, scoreFit, type Secrets, type FitInput } from "./ai.ts";
import type { Store } from "./store.ts";
import type { Report, ReportJob } from "./types.ts";

// Reports double as the durable queue. A saved score is a snapshot, never
// retroactively changed when the resume or the underlying posting changes.
export async function scoreBatch(store: Store, secrets: Secrets | null, dir: string,
  reportId?: string, evaluate = scoreFit) {
  const active = new Set((await store.searches()).filter(s => s.enabled && s.autoFit).map(s => s.id));
  if (!reportId && !active.size) return null;
  const reports = await store.reports();
  const selected = reports.filter(r => reportId ? r.id === reportId :
    r.spec.autoFit && active.has(r.searchId) && r.jobs.some(j => !j.fit)).reverse();
  if (!selected.length) return null;
  const resume = (await store.getResume())?.profile;
  if (!resume) return { error: "Import your resume first." };
  const ai = (await store.getSettings()).ai;
  const jobs = await store.jobs();
  const cache = new Map<string, NonNullable<ReportJob["fit"]>>();
  for (const r of reports) for (const j of r.jobs) if (j.fitKey && j.fit) cache.set(j.fitKey, j.fit);
  const digest = resumeDigest(resume);
  const batch = new Map<string, FitInput>();
  const keys = new Map<ReportJob, string>();
  for (const r of selected) for (const j of r.jobs) {
    if (j.fit) continue;
    const description = jobs.get(j.key)?.description.replace(/\s+/g, " ").trim() ?? "";
    if (!description && !reportId) continue; // retry after details arrive
    const key = createHash("sha256").update(JSON.stringify([digest, j.key, j.title, j.company, description])).digest("hex");
    keys.set(j, key);
    if (!cache.has(key) && !batch.has(key) && batch.size < 25)
      batch.set(key, { id: String(batch.size + 1), title: j.title, company: j.company, description });
  }
  let model = "saved results", error = "";
  if (batch.size) {
    const result = await evaluate([...batch.values()], resume, ai, secrets, dir);
    if (!result.scores?.size) error = result.scores ? "No valid job scores returned." : result.error;
    else {
      model = result.model;
      for (const [key, item] of batch) {
        const score = result.scores.get(item.id);
        if (score) cache.set(key, score);
      }
    }
  }
  const completed: { id: string; searchId: string; searchName: string; jobs: number }[] = [];
  let changed = 0, report: Report | undefined;
  for (const r of selected) {
    let dirty = false;
    const updated = r.jobs.map(j => {
      const fitKey = keys.get(j), fit = fitKey && cache.get(fitKey);
      if (!fit) return j;
      changed++;
      dirty = true;
      return { ...j, fitKey, fit };
    });
    report = { ...r, jobs: updated };
    if (dirty) {
      await store.updateReport(report);
      if (r.spec.autoFit && updated.every(j => j.fit))
        completed.push({ id: r.id, searchId: r.searchId, searchName: r.searchName, jobs: updated.length });
    }
  }
  return { report, changed, model, error, completed };
}
