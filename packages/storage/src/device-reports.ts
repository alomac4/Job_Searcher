import type { Filter } from 'mongodb';
import { ConflictError, MissingError, type Listing, type Report } from '../../domain/src/index.js';
import type { InventoryReport, InventoryReportItem } from '../../research/src/inventory-reports.js';
import { deviceId } from './device-pairings.js';
import type { Store } from './index.js';

export const DEVICE_PAGE_BYTES = 1536 * 1024;
export const deviceListing = (row: Listing) => ({ sourceId: row.sourceId, employerJobId: row.employerJobId, title: row.title, description: row.description,
  location: row.location, country: row.country, workMode: row.workMode, sourceUrl: row.sourceUrl, applyUrl: row.applyUrl, postedAt: row.postedAt ?? null,
  publicationEvidence: row.publicationEvidence ?? null, locations: row.locations ?? [], locationArrangement: row.locationArrangement ?? 'uncertain',
  locationArrangementEvidence: row.locationArrangementEvidence ?? null, remoteEligibility: row.remoteEligibility ?? null, locationObservations: row.locationObservations ?? [] });
const legacyMetadata = (row: Report) => ({ id: row._id, createdAt: row.createdAt, newJobCount: row.newJobCount, discoveredJobCount: row.discoveredJobCount ?? 0, warnings: row.warnings, readAt: row.readAt });
const inventoryMetadata = (row: InventoryReport) => ({ id: row._id, createdAt: row.createdAt, cycle: row.cycle, newJobCount: row.newJobCount,
  needsReviewCount: row.needsReviewCount, warnings: row.warnings, coverage: row.coverage, label: row.label });
/** Whole records only. Never truncate a description to satisfy a byte budget.
 * Cursor points to the last emitted record, including a byte-limited page. */
export function devicePage<T extends { id: string }, K extends string>(base: Record<string, unknown>, rows: T[], key: K, limit: number): Record<string, unknown> & Record<K, T[]> & { nextCursor: string | null } {
  const selected: T[] = []; let nextCursor: string | null = null;
  for (const row of rows) {
    if (selected.length === limit || Buffer.byteLength(JSON.stringify({ ...base, [key]: [...selected, row], nextCursor: row.id })) > DEVICE_PAGE_BYTES) {
      if (!selected.length) throw new ConflictError('A complete record exceeds the device page budget. Use the owner dashboard; no record was truncated or skipped.');
      nextCursor = selected.at(-1)!.id; break;
    }
    selected.push(row);
  }
  const result = { ...base, [key]: selected, nextCursor };
  if (Buffer.byteLength(JSON.stringify(result)) > DEVICE_PAGE_BYTES) throw new ConflictError('Report metadata exceeds the device page budget. Use the owner dashboard.');
  return result as Record<string, unknown> & Record<K, T[]> & { nextCursor: string | null };
}
export class DeviceReports {
  constructor(private readonly store: Store) {}
  async summaries(profileId: string, family: 'legacy' | 'inventory', before?: string, scope?: string) {
    deviceId(profileId); if (before !== undefined) deviceId(before);
    if (family === 'legacy') {
      const anchor = before ? await this.store.reports.findOne({ _id: before, profileId }) : null;
      if (before && !anchor) throw new MissingError('Report cursor unavailable to this device.');
      const range: Filter<Report> = anchor ? { $or: [{ createdAt: { $lt: anchor.createdAt } }, { createdAt: anchor.createdAt, _id: { $lt: anchor._id } }] } : {};
      const rows = await this.store.reports.find({ profileId, ...range }).sort({ createdAt: -1, _id: -1 }).limit(51).maxTimeMS(5000).toArray();
      return devicePage({ limit: 50, completeHistory: false, family, ...(scope ? { scope } : {}), label: 'Verified-publication summaries; first-observed jobs are separate. Reading does not acknowledge delivery.' }, rows.map(legacyMetadata), 'reports', 50);
    }
    const reports = this.store.db.collection<InventoryReport>('inventoryReports');
    const anchor = before ? await reports.findOne({ _id: before, profileId, status: 'ready' }) : null;
    if (before && !anchor) throw new MissingError('Report cursor unavailable to this device.');
    const range: Filter<InventoryReport> = anchor ? { $or: [{ createdAt: { $lt: anchor.createdAt } }, { createdAt: anchor.createdAt, _id: { $lt: anchor._id } }] } : {};
    const rows = await reports.find({ profileId, status: 'ready', ...range }).sort({ createdAt: -1, _id: -1 }).limit(51).maxTimeMS(5000).toArray();
    return devicePage({ limit: 50, completeHistory: false, family, ...(scope ? { scope } : {}), label: 'Ready public-inventory reports. Reading is not delivery acknowledgment.' }, rows.map(inventoryMetadata), 'reports', 50);
  }
  async detail(profileId: string, reportId: string, family: 'legacy' | 'inventory' | 'discoveries', after?: string) {
    deviceId(profileId); deviceId(reportId); if (after !== undefined) deviceId(after);
    if (family === 'inventory') {
      const report = await this.store.db.collection<InventoryReport>('inventoryReports').findOne({ _id: reportId, profileId, status: 'ready' });
      if (!report) throw new MissingError('Report not available to this device.');
      if (after && !await this.store.db.collection<InventoryReportItem>('inventoryReportItems').findOne({ _id: after, reportId, profileId })) throw new MissingError('Job cursor unavailable to this report.');
      const rows = await this.store.db.collection<InventoryReportItem>('inventoryReportItems').find({ reportId, profileId, ...(after ? { _id: { $gt: after } } : {}) }).sort({ _id: 1 }).limit(21).maxTimeMS(5000).toArray();
      return devicePage({ report: inventoryMetadata(report), family, label: 'Full published descriptions. Matching uncertainty and unknown posting time remain explicit. No acknowledgment or employer action.' }, rows.map(row => ({ id: row._id,
        listing: deviceListing(row.listing), firstSeenAt: row.firstSeenAt, freshness: row.freshness, descriptionEvidence: row.descriptionEvidence, match: { status: row.match.status, reasons: row.match.reasons, location: row.match.location, label: row.match.label } })), 'jobs', 20);
    }
    const report = await this.store.reports.findOne({ _id: reportId, profileId });
    if (!report) throw new MissingError('Report not available to this device.');
    if (family === 'discoveries') {
      if (after && !await this.store.observations.findOne({ _id: after, discoveredReportId: reportId, profileId })) throw new MissingError('Job cursor unavailable to this report.');
      const rows = await this.store.observations.find({ discoveredReportId: reportId, profileId, ...(after ? { _id: { $gt: after } } : {}) }).sort({ _id: 1 }).limit(21).maxTimeMS(5000).toArray();
      return devicePage({ report: legacyMetadata(report), family, label: 'First observed, NOT necessarily newly published. Reading does not acknowledge delivery.' }, rows.map(row => ({ id: row._id,
        listing: deviceListing(row.discoveryListing ?? row.listing), firstSeenAt: row.firstSeenAt, freshness: 'first-observed-not-necessarily-newly-published' })), 'jobs', 20);
    }
    if (after && !await this.store.items.findOne({ _id: after, reportId, profileId })) throw new MissingError('Job cursor unavailable to this report.');
    const rows = await this.store.items.find({ reportId, profileId, ...(after ? { _id: { $gt: after } } : {}) }).sort({ _id: 1 }).limit(21).maxTimeMS(5000).toArray();
    return devicePage({ report: legacyMetadata(report), family, label: 'Verified-publication jobs only. Reading does not acknowledge delivery.' }, rows.map(row => ({ id: row._id, employer: row.employer, listing: deviceListing(row) })), 'jobs', 20);
  }
}