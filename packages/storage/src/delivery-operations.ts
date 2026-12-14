import { ConflictError, InputError, MissingError } from '../../domain/src/index.js';
import type { InventoryReport } from '../../research/src/inventory-reports.js';
import { OwnerReports, reportId, type ReportFamily } from './owner-reports.js';
import type { Store } from './index.js';

export class DeliveryOperations {
  constructor(readonly store: Store, readonly clock = () => new Date().toISOString()) {}
  async page(profileId: string, family: ReportFamily, before?: string) {
    const history = await new OwnerReports(this.store).summaries(profileId, family, before);
    const ids = history.reports.map(row => row._id);
    const intents = family === 'legacy' ? await this.store.outbox.find({ profileId, reportId: { $in: ids } }).toArray() : [];
    const receipts = family === 'legacy' ? await this.store.deliveries.find({ reportId: { $in: ids } }).toArray() : [];
    const rows = history.reports.map(report => {
      if (family === 'legacy') {
        const intent = intents.find(item => item.reportId === report._id); const receipt = receipts.find(item => item.reportId === report._id);
        return { reportId: report._id, createdAt: report.createdAt, jobCount: report.newJobCount, needsReviewCount: 0,
          channel: 'local-record-only', state: intent?.status ?? 'missing-intent', attempts: intent?.attempts ?? 0,
          recoveryRevision: intent?.recoveryRevision ?? 0, retryAt: intent?.status === 'pending' ? intent.availableAt : null,
          leaseUntil: intent?.status === 'sending' ? intent.leaseUntil : null, canRetry: intent?.status === 'failed',
          receiptAt: receipt?.deliveredAt ?? null, browserReceiptAt: (report as import('../../domain/src/index.js').Report).readAt,
          file: null, error: intent?.status === 'failed' ? 'Local record delivery exhausted its automatic attempts. A confirmed local-only retry may be requested.' : null };
      }
      const row = report as InventoryReport;
      return { reportId: row._id, createdAt: row.createdAt, jobCount: row.newJobCount, needsReviewCount: row.needsReviewCount,
        channel: 'local-jsonl-file', state: row.delivery, attempts: row.deliveryAttempts ?? 0, recoveryRevision: row.deliveryRecoveryRevision ?? 0,
        retryAt: row.deliveryRetryAt ?? null, leaseUntil: row.deliveryUntil, canRetry: row.delivery === 'pending' && Boolean(row.deliveryError) && !row.deliveryToken && (!row.deliveryUntil || row.deliveryUntil <= this.clock()),
        receiptAt: row.file?.createdAt ?? null, browserReceiptAt: row.browserReceiptAt ?? null,
        file: row.file ? { name: row.file.name, bytes: row.file.bytes, sha256: row.file.sha256 } : null,
        error: row.deliveryError ? 'Local file delivery failed. Inspect disk space and permissions before requesting an early retry.' : null };
    });
    return { rows, nextCursor: history.nextCursor, family, limit: history.limit, externalDeliveryConfigured: false,
      label: 'Local record/file state only. Browser acknowledgment is not proof of human reading, email or mobile push. Retry does not contact an external provider.' };
  }
  async retry(profileId: string, body: { family: ReportFamily; reportId: string; expectedAttempts: number; expectedRecoveryRevision: number; confirmed: true }) {
    if (body.confirmed !== true || !['legacy', 'inventory'].includes(body.family) || !Number.isSafeInteger(body.expectedAttempts) || body.expectedAttempts < 0
      || !Number.isSafeInteger(body.expectedRecoveryRevision) || body.expectedRecoveryRevision < 0) throw new InputError('Confirm the exact current local delivery revision.');
    await this.store.profile(reportId(profileId)); const id = reportId(body.reportId); const now = this.clock();
    const revision = body.expectedRecoveryRevision === 0 ? { $or: [{ recoveryRevision: 0 }, { recoveryRevision: { $exists: false } }] } : { recoveryRevision: body.expectedRecoveryRevision };
    if (body.family === 'legacy') {
      if (!await this.store.reports.findOne({ _id: id, profileId })) throw new MissingError('Report not found in this profile.');
      const changed = await this.store.outbox.updateOne({ _id: id, reportId: id, profileId, status: 'failed', attempts: body.expectedAttempts, ...revision },
        { $set: { status: 'pending', attempts: 0, availableAt: now, leaseToken: null, leaseUntil: null }, $inc: { recoveryRevision: 1 } });
      if (!changed.matchedCount) throw new ConflictError('Delivery state changed or is not retryable. Refresh before approving another retry.');
    } else {
      const reports = this.store.db.collection<InventoryReport>('inventoryReports');
      if (!await reports.findOne({ _id: id, profileId, status: 'ready' })) throw new MissingError('Ready report not found in this profile.');
      const changed = await reports.updateOne({ _id: id, profileId, status: 'ready', delivery: 'pending', deliveryToken: null,
        deliveryError: { $exists: true }, ...(body.expectedAttempts === 0 ? { $and: [{ $or: [{ deliveryAttempts: 0 }, { deliveryAttempts: { $exists: false } }] }] } : { deliveryAttempts: body.expectedAttempts }),
        ...(body.expectedRecoveryRevision === 0 ? { $or: [{ deliveryRecoveryRevision: 0 }, { deliveryRecoveryRevision: { $exists: false } }] } : { deliveryRecoveryRevision: body.expectedRecoveryRevision }),
        $nor: [{ deliveryUntil: { $gt: now } }] },
      { $set: { deliveryRetryAt: now, deliveryUntil: null }, $inc: { deliveryRecoveryRevision: 1 }, $unset: { deliveryError: '' } });
      if (!changed.matchedCount) throw new ConflictError('Delivery state changed or is not retryable. Refresh before approving another retry.');
    }
    return { queued: true, family: body.family, reportId: id, recoveryRevision: body.expectedRecoveryRevision + 1,
      label: 'Local-only delivery retry queued; no worker was started, report rebuilt, employer contacted or external notification sent.' };
  }
}