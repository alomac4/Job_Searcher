import type { Filter } from 'mongodb';
import { ConflictError, MissingError, type Listing } from '../../domain/src/index.js';
import type { Store } from '../../storage/src/index.js';
import { jobTitleQuery } from '../../storage/src/job-query.js';
import { OWNER_PAGE_BYTES, reportId } from '../../storage/src/owner-reports.js';
import type { InventoryRun } from '../../research/src/inventory.js';
import { analyseJob, SkillStatistics } from './index.js';
import { ResumeService } from './resumes.js';
import { revisionRecommendations } from './recommendations.js';

interface Job { _id: string; profileId: string; runId?: string; canonicalJobId?: string; listing: Listing; firstSeenAt: string; lastSeenAt: string; contentHash: string; cycle?: number }
export interface AnalysisQuery { before?: string; title?: string }
export class JobAnalysis {
  private readonly resumes;
  constructor(readonly store: Store, token: string) { this.resumes = new ResumeService(store, token); }
  private async source(id: string, inventory: boolean) {
    reportId(id);
    const run = inventory ? await this.store.db.collection<InventoryRun>('inventoryRuns').findOne({ _id: id }) : null;
    if (inventory && !run) throw new MissingError('Inventory run not found');
    const profileId = run?.profileId ?? id; await this.store.profile(profileId);
    return { profileId, run, collection: this.store.db.collection<Job>(inventory ? 'inventoryJobs' : 'observations'), filter: { profileId, ...(inventory ? { runId: id } : {}) } };
  }
  async page(id: string, inventory: boolean, input: AnalysisQuery = {}) {
    const source = await this.source(id, inventory); const { query, filter } = jobTitleQuery(input.title);
    const base = { ...source.filter, ...filter }; const { resume, revision } = await this.resumes.read(source.profileId);
    if (input.before !== undefined) reportId(input.before);
    const anchor = input.before ? await source.collection.findOne({ ...base, _id: input.before }, { projection: { _id: 1, lastSeenAt: 1 } }) : null;
    if (input.before && !anchor) throw new MissingError('Analysis cursor does not belong to this profile, collection and title search.');
    const range: Filter<Job> = anchor ? { $or: [{ lastSeenAt: { $lt: anchor.lastSeenAt } }, { lastSeenAt: anchor.lastSeenAt, _id: { $lt: anchor._id } }] } : {};
    const projection = { _id: 1, canonicalJobId: 1, listing: 1, firstSeenAt: 1, lastSeenAt: 1, cycle: 1 };
    const cursor = source.collection.find({ ...base, ...range }, { projection }).sort({ lastSeenAt: -1, _id: -1 }).limit(21).batchSize(1).maxTimeMS(5000);
    const jobs: ({ id: string; title: string; currentlyObserved: boolean | null } & ReturnType<typeof analyseJob>)[] = []; let nextCursor: string | null = null;
    try {
      for await (const row of cursor) {
        const job = { id: row._id, title: row.listing.title, currentlyObserved: source.run ? row.cycle === source.run.cycle : null, ...analyseJob(row.listing, resume) };
        if (jobs.length === 20 || Buffer.byteLength(JSON.stringify([...jobs, job])) > OWNER_PAGE_BYTES - 65536) {
          if (!jobs.length) throw new ConflictError('A whole job analysis exceeds the page budget. Use the collection JSONL export for the stored job.');
          nextCursor = jobs.at(-1)!.id; break;
        }
        jobs.push(job);
      }
    } finally { await cursor.close(); }
    const accumulator = new SkillStatistics(); let scanned = 0; let partial = false;
    const statisticsCursor = source.collection.find(base, { projection }).sort({ lastSeenAt: -1, _id: -1 }).limit(10001).batchSize(1).maxTimeMS(5000);
    try {
      for await (const row of statisticsCursor) {
        if (scanned === 10000) { partial = true; break; }
        accumulator.add({ id: inventory ? row._id : row.canonicalJobId ?? row._id, listing: row.listing, firstSeenAt: row.firstSeenAt, lastSeenAt: row.lastSeenAt }); scanned++;
      }
    } finally { await statisticsCursor.close(); }
    const statistics = accumulator.result();
    if (inventory) statistics.denominatorLabel = 'distinct stored jobs in this inventory run, including historical cycles and nonmatches; not the entire employer or job market';
    return { statistics, partial, statisticsScanned: scanned, statisticsLimit: 10000, jobs, jobsShown: jobs.length, nextCursor, query, resumeRevision: revision,
      collection: inventory ? 'collected-inventory' : 'observations', collectionId: id,
      advice: 'Saved-resume literal analysis only, not unsaved draft edits. Skill mentions are not proof of requirements or qualifications. Matching is advisory and never modifies publication eligibility. Statistics scan at most 10,000 matching records; all analysis pages remain traversable. Collection and resume reads are not an atomic snapshot; restart after changes.' };
  }
  async recommendations(id: string, jobId: string) {
    const source = await this.source(id, true); reportId(jobId);
    const job = await source.collection.findOne({ ...source.filter, _id: jobId }); if (!job) throw new MissingError('Collected job not found in this inventory.');
    const saved = await this.resumes.read(source.profileId);
    return { ...revisionRecommendations(job.listing, saved.resume), resumeRevision: saved.revision, observationId: jobId, jobContentHash: job.contentHash, collection: 'collected-inventory' };
  }
}