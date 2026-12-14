import type { Filter } from 'mongodb';
import { ConflictError, InputError, MissingError, type Report } from '../../domain/src/index.js';
import type { InventoryReport } from '../../research/src/inventory-reports.js';
import type { Store } from './index.js';

export const OWNER_PAGE_BYTES = 1536 * 1024;
const idPattern = /^[a-zA-Z0-9_-]{1,128}$/;
export function reportId(value: string) { if (typeof value !== 'string' || !idPattern.test(value)) throw new InputError('Invalid report or cursor ID.'); return value; }
export function wholeRecordPage<T extends { _id: string }>(rows: T[], limit: number, bytes = OWNER_PAGE_BYTES, base: unknown = {}) {
  const selected: T[] = []; let nextCursor: string | null = null;
  for (const row of rows) {
    if (selected.length === limit || Buffer.byteLength(JSON.stringify({ base, rows: [...selected, row], nextCursor: row._id })) > bytes) {
      if (!selected.length) throw new ConflictError('A complete record exceeds this report page budget. Use the full JSONL export; nothing was truncated or skipped.');
      nextCursor = selected.at(-1)!._id; break;
    }
    selected.push(row);
  }
  if (Buffer.byteLength(JSON.stringify({ base, rows: selected, nextCursor })) > bytes) throw new ConflictError('Report metadata exceeds the page budget. Use the JSONL export.');
  return { rows: selected, nextCursor };
}
export type ReportFamily = 'legacy' | 'inventory';
export class OwnerReports {
  constructor(readonly store: Store) {}
  async summaries(profileId: string, family: ReportFamily, before?: string) {
    await this.store.profile(reportId(profileId)); if (before !== undefined) reportId(before);
    const collection = family === 'legacy' ? this.store.reports : this.store.db.collection<InventoryReport>('inventoryReports');
    const filter = { profileId, ...(family === 'inventory' ? { status: 'ready' } : {}) };
    const anchor = before ? await collection.findOne({ ...filter, _id: before }) : null;
    if (before && !anchor) throw new MissingError('Report cursor does not belong to this profile and report family.');
    const range: Filter<Report | InventoryReport> = anchor ? { $or: [{ createdAt: { $lt: anchor.createdAt } }, { createdAt: anchor.createdAt, _id: { $lt: anchor._id } }] } : {};
    const rows = await collection.find({ ...filter, ...range }, { projection: { profile: 0, deliveryToken: 0 } }).sort({ createdAt: -1, _id: -1 }).limit(51).maxTimeMS(5000).toArray();
    const page = wholeRecordPage<Report | InventoryReport>(rows, 50, OWNER_PAGE_BYTES - 1024);
    return { reports: page.rows, nextCursor: page.nextCursor, family, limit: 50, label: 'Whole-record history page, not an atomic snapshot. Reading does not acknowledge rendering or external delivery.' };
  }
  async legacy(id: string, after?: string, discoveriesAfter?: string) {
    reportId(id); if (after !== undefined) reportId(after); if (discoveriesAfter !== undefined) reportId(discoveriesAfter);
    const report = await this.store.reports.findOne({ _id: id }); if (!report) throw new MissingError('Report not found');
    if (after && !await this.store.items.findOne({ _id: after, reportId: id, profileId: report.profileId })) throw new MissingError('Verified-job cursor does not belong to this report.');
    if (discoveriesAfter && !await this.store.observations.findOne({ _id: discoveriesAfter, discoveredReportId: id, profileId: report.profileId })) throw new MissingError('Discovery cursor does not belong to this report.');
    if (Buffer.byteLength(JSON.stringify(report)) > 128 * 1024) throw new ConflictError('Report metadata exceeds the page budget. Use the JSONL export.');
    const jobs = await this.store.items.find({ reportId: id, profileId: report.profileId, ...(after ? { _id: { $gt: after } } : {}) }).sort({ _id: 1 }).limit(21).maxTimeMS(5000).toArray();
    const discoveries = await this.store.observations.find({ discoveredReportId: id, profileId: report.profileId, ...(discoveriesAfter ? { _id: { $gt: discoveriesAfter } } : {}) }).sort({ _id: 1 }).limit(21).maxTimeMS(5000).toArray();
    const a = wholeRecordPage(jobs, 20, 700 * 1024); const b = wholeRecordPage(discoveries.map(({ discoveryListing, ...row }) => ({ ...row, listing: discoveryListing ?? row.listing })), 20, 700 * 1024);
    const result = { report, jobs: a.rows, discovered: b.rows, nextJobsCursor: a.nextCursor, nextDiscoveriesCursor: b.nextCursor,
      discoveredLabel: 'first-observed-not-necessarily-newly-published', limit: 20, label: 'Whole records; verified jobs and first-observed discoveries have independent cursors. Partial rendering is not full-report delivery.' };
    if (Buffer.byteLength(JSON.stringify(result)) > OWNER_PAGE_BYTES) throw new ConflictError('Report page exceeds its byte budget. Use the full JSONL export.');
    return result;
  }
  async *exportLegacy(id: string) {
    const report = await this.store.reports.findOne({ _id: reportId(id) }); if (!report) throw new MissingError('Report not found');
    yield `${JSON.stringify({ type: 'report', report, label: 'Full stored legacy report. First-observed jobs are NOT necessarily newly published. Export is not an external-delivery receipt.' })}\n`;
    const jobs = this.store.items.find({ reportId: id, profileId: report.profileId }).sort({ _id: 1 });
    try { for await (const job of jobs) yield `${JSON.stringify({ type: 'verified-job', job })}\n`; } finally { await jobs.close(); }
    const discoveries = this.store.observations.find({ discoveredReportId: id, profileId: report.profileId }).sort({ _id: 1 });
    try { for await (const { discoveryListing, ...row } of discoveries) yield `${JSON.stringify({ type: 'first-observed', ...row, listing: discoveryListing ?? row.listing, freshness: 'first-observed-not-necessarily-newly-published' })}\n`; } finally { await discoveries.close(); }
  }
}