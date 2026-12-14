import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { ConflictError, hash, sourceConfigurationHash, type Listing, type Profile } from '../../domain/src/index.js';
import type { ClientSession } from 'mongodb';
import type { Store } from '../../storage/src/index.js';
import { analyseJob } from '../../talent/src/index.js';
import { ResumeService } from '../../talent/src/resumes.js';
import { inventoryMatch } from './inventory-policy.js';
import type { InventoryJob, InventoryRun } from './inventory.js';

export interface InventoryReport {
  _id: string; runId: string; profileId: string; cycle: number; createdAt: string; status: 'building' | 'ready';
  profile: Profile; coverage: string; warnings: string[]; newJobCount: number; needsReviewCount: number;
  label: string; delivery: 'pending' | 'writing' | 'file-ready'; deliveryToken: string | null; deliveryUntil: string | null;
  file?: { name: string; sha256: string; bytes: number; createdAt: string }; browserReceiptAt?: string;
  deliveryAttempts?: number; deliveryRetryAt?: string; deliveryError?: string;
  deliveryRecoveryRevision?: number;
}
export interface InventoryReportItem {
  _id: string; reportId: string; profileId: string; listing: Listing; firstSeenAt: string;
  descriptionEvidence: string; match: ReturnType<typeof inventoryMatch>; analysis: ReturnType<typeof analyseJob>;
  freshness: string; fetchedEvidence: InventoryJob['fetchedEvidence']; contentHash: string;
}
export class InventoryReports {
  readonly reports; readonly items;
  constructor(readonly store: Store, readonly clock = () => new Date().toISOString()) {
    this.reports = store.db.collection<InventoryReport>('inventoryReports'); this.items = store.db.collection<InventoryReportItem>('inventoryReportItems');
  }
  private async owned(run: InventoryRun, action: (session: ClientSession) => Promise<unknown>) {
    const session = this.store.client.startSession();
    try {
      await session.withTransaction(async () => {
        const touched = await this.store.db.collection<InventoryRun>('inventoryRuns').updateOne({ _id: run._id, cycle: run.cycle, configurationHash: run.configurationHash, leaseToken: run.leaseToken,
          ...(run.leaseToken ? { leaseUntil: { $gt: this.clock() }, status: { $nin: ['paused', 'cancelled', 'blocked'] } } : { status: 'complete-observed' }) },
        { $set: { ...(run.leaseToken ? { leaseUntil: new Date(Date.parse(this.clock()) + 120_000).toISOString() } : { updatedAt: this.clock() }) } }, { session });
        if (!touched.matchedCount) throw new ConflictError('Inventory report ownership changed');
        const profile = await this.store.profiles.findOne({ _id: run.profileId }, { session });
        if (!profile?.sources.some(source => source.id === run.source.id && sourceConfigurationHash(source) === run.configurationHash)) throw new ConflictError('Inventory report source configuration changed');
        // A real write locks the profile against concurrent source revocation.
        // No configuration or public revision changes; the opaque fence is internal.
        const locked = await this.store.db.collection<Profile & { inventoryReportFence?: string }>('profiles').updateOne({ _id: profile._id, revision: profile.revision },
          { $set: { inventoryReportFence: randomUUID() } }, { session });
        if (!locked.matchedCount) throw new ConflictError('Inventory report profile changed');
        const remaining = await this.store.db.collection('inventoryFrontier').countDocuments({ runId: run._id, cycle: run.cycle, status: { $ne: 'done' } }, { session });
        const observedPages = await this.store.db.collection('inventoryFrontier').countDocuments({ runId: run._id, cycle: run.cycle, status: 'done' }, { session });
        const total = await this.store.db.collection<InventoryJob>('inventoryJobs').countDocuments({ runId: run._id, cycle: run.cycle }, { session });
        const durable = await this.store.db.collection<InventoryRun>('inventoryRuns').findOne({ _id: run._id }, { session });
        if (remaining || !observedPages || !durable || durable.expectedCount !== null && durable.expectedCount !== total) throw new ConflictError('Inventory report frontier/count reconciliation is incomplete');
        await action(session);
      });
    } finally { await session.endSession(); }
  }
  async build(run: InventoryRun, ownerToken?: string) {
    if (run.status !== 'complete-observed') throw new ConflictError('Inventory must complete observed traversal before report creation');
    const id = hash(JSON.stringify([run._id, run.cycle])); const now = this.clock();
    const profile = await this.store.profile(run.profileId);
    await this.owned(run, session => this.reports.updateOne({ _id: id }, { $setOnInsert: { runId: run._id, profileId: run.profileId, cycle: run.cycle, createdAt: now,
      status: 'building', profile, coverage: run.coverage, warnings: run.warnings, newJobCount: 0, needsReviewCount: 0,
      label: 'New matching and needs-review jobs after observed public inventory traversal. Unknown publication dates are retained, not claimed posted within three hours. Previously reported employer job IDs are suppressed.',
      delivery: 'pending', deliveryToken: null, deliveryUntil: null } }, { upsert: true, session }));
    const report = (await this.reports.findOne({ _id: id }))!;
    if (report.status === 'ready') return report;
    let resume = null;
    if (ownerToken) {
      try { resume = (await new ResumeService(this.store, ownerToken).read(run.profileId)).resume; }
      catch { await this.owned(run, session => this.reports.updateOne({ _id: id, status: 'building' }, { $addToSet: { warnings: 'saved-resume-unavailable; no qualifications inferred; literal job keywords still supplied' } }, { session })); }
    }
    const cursor = this.store.db.collection<InventoryJob>('inventoryJobs').find({ runId: run._id, cycle: run.cycle }).sort({ _id: 1 });
    try {
      for await (const job of cursor) {
        const match = inventoryMatch(report.profile, job.listing);
        if (match.status === 'not-matching') continue;
        const identity = hash(JSON.stringify([run.profileId, run.source.origin, run.source.careersPath, job.listing.employerJobId]));
        await this.owned(run, session => this.items.updateOne({ _id: identity }, { $setOnInsert: { reportId: id, profileId: run.profileId, listing: job.listing,
          firstSeenAt: job.firstSeenAt, descriptionEvidence: job.descriptionEvidence, fetchedEvidence: job.fetchedEvidence, contentHash: job.contentHash, match, analysis: analyseJob(job.listing, resume),
          freshness: job.listing.postedAt && job.listing.publicationEvidence ? `Publisher timestamp: ${job.listing.postedAt}. See source evidence; not a three-hour freshness guarantee.` : 'Publication time unknown. First observed is not the posting time.' } }, { upsert: true, session }));
      }
    } finally { await cursor.close(); }
    const newJobCount = await this.items.countDocuments({ reportId: id, 'match.status': 'matching' });
    const needsReviewCount = await this.items.countDocuments({ reportId: id, 'match.status': 'needs-review' });
    await this.owned(run, session => this.reports.updateOne({ _id: id, status: 'building' }, { $set: { status: 'ready', newJobCount, needsReviewCount } }, { session }));
    return this.reports.findOne({ _id: id });
  }
  async *export(id: string) {
    const report = await this.reports.findOne({ _id: id, status: 'ready' });
    if (!report) throw new Error('Ready inventory report not found');
    // Export is a stable immutable content snapshot, not live delivery/receipt
    // state. Never serialize transient ownership tokens into a report artifact.
    const profile = structuredClone(report.profile) as Profile & { inventoryReportFence?: string }; delete profile.inventoryReportFence;
    yield `${JSON.stringify({ type: 'report', report: { _id: report._id, runId: report.runId, profileId: report.profileId, cycle: report.cycle,
      createdAt: report.createdAt, status: report.status, profile, coverage: report.coverage, warnings: report.warnings,
      newJobCount: report.newJobCount, needsReviewCount: report.needsReviewCount, label: report.label } })}\n`;
    const cursor = this.items.find({ reportId: id }).sort({ _id: 1 });
    try { for await (const item of cursor) yield `${JSON.stringify({ type: 'job', ...item })}\n`; }
    finally { await cursor.close(); }
  }
  async deliver(directory = path.resolve('.local', 'inventory-delivery')) {
    const now = this.clock(); const token = randomUUID();
    const report = await this.reports.findOneAndUpdate({ status: 'ready', delivery: { $ne: 'file-ready' },
      $and: [{ $or: [{ deliveryUntil: null }, { deliveryUntil: { $lte: now } }] }, { $or: [{ deliveryRetryAt: { $exists: false } }, { deliveryRetryAt: { $lte: now } }] }] },
      { $set: { delivery: 'writing', deliveryToken: token, deliveryUntil: new Date(Date.parse(now) + 120_000).toISOString() }, $inc: { deliveryAttempts: 1 } }, { returnDocument: 'after', sort: { createdAt: 1 } });
    if (!report) return false;
    const name = `${report._id}.jsonl`; const temporary = path.join(directory, `${name}.${token}.tmp`); const target = path.join(directory, name);
    let file: Awaited<ReturnType<typeof open>> | undefined;
    try {
      await mkdir(directory, { recursive: true });
      file = await open(temporary, 'wx', 0o600); const digest = createHash('sha256'); let bytes = 0;
      for await (const line of this.export(report._id)) { const data = Buffer.from(line); await file.writeFile(data); digest.update(data); bytes += data.length; }
      await file.sync(); await file.close(); file = undefined;
      const expected = digest.digest('hex'); const check = createHash('sha256');
      for await (const chunk of createReadStream(temporary)) check.update(chunk);
      if (check.digest('hex') !== expected) throw new Error('Delivery read-back mismatch');
      // Ownership is checked immediately before publishing a complete, fsynced
      // artifact. A restart may replace the same deterministic report file,
      // never append a second notification/report or a partial JSON document.
      if (!await this.reports.countDocuments({ _id: report._id, deliveryToken: token, deliveryUntil: { $gt: this.clock() } })) throw new Error('Delivery lease expired');
      await rename(temporary, target);
      const saved = await this.reports.updateOne({ _id: report._id, deliveryToken: token, deliveryUntil: { $gt: this.clock() } }, { $set: { delivery: 'file-ready', deliveryToken: null, deliveryUntil: null,
        file: { name, sha256: expected, bytes, createdAt: this.clock() } }, $unset: { deliveryRetryAt: '', deliveryError: '' } });
      if (!saved.matchedCount) throw new ConflictError('Delivery ownership changed before receipt commit');
      return true;
    } catch (error) {
      await file?.close().catch(() => {}); await rm(temporary, { force: true }).catch(() => {});
      const delay = Math.min(3600000, 30000 * 2 ** Math.min(7, Math.max(0, (report.deliveryAttempts ?? 1) - 1)));
      await this.reports.updateOne({ _id: report._id, deliveryToken: token }, { $set: { delivery: 'pending', deliveryToken: null, deliveryUntil: null,
        deliveryRetryAt: new Date(Date.parse(this.clock()) + delay).toISOString(), deliveryError: 'Local file delivery failed; bounded retry scheduled. Check the configured directory, disk space and permissions.' } });
      throw error;
    }
  }
}