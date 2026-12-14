import type { Store } from '../packages/storage/src/index.js';
import type { Profile, Report } from '../packages/domain/src/index.js';
import { hash } from '../packages/domain/src/index.js';
import type { InventoryReport } from '../packages/research/src/inventory-reports.js';
import { listing, NOW } from './helpers.js';

export async function seedReport(store: Store, profile: Profile, name = 'report', jobs = 1, discoveries = 1) {
  const id = hash(`${profile._id}:${name}`);
  const report: Report = { _id: id, profileId: profile._id, runId: `run-${id}`, profileRevision: profile.revision, referenceAt: NOW,
    createdAt: NOW, newJobCount: jobs, discoveredJobCount: discoveries, readAt: null, warnings: [], sourceStatuses: [], diagnostics: { unknownPostingTime: 0, tooOldOrFuture: 0, notMatching: 0 } };
  await store.reports.insertOne(report);
  if (jobs) await store.items.insertMany(Array.from({ length: jobs }, (_, i) => ({ ...listing({ employerJobId: `${name}-job-${i}`, title: `${name} verified ${i}` }), _id: hash(`${id}:job:${i}`), profileId: profile._id,
    reportId: id, canonicalJobId: `${id}-job-${i}`, employer: 'Synthetic employer', freshness: 'verified-publication' as const, reportedAt: NOW })));
  if (discoveries) await store.observations.insertMany(Array.from({ length: discoveries }, (_, i) => ({ _id: hash(`${id}:discovery:${i}`), profileId: profile._id, canonicalJobId: `${id}-discovery-${i}`,
    listing: listing({ employerJobId: `changed-${i}`, title: 'Changed observation must not replace snapshot' }), discoveryListing: listing({ employerJobId: `${name}-observed-${i}`, title: `${name} first observed ${i}` }),
    firstSeenAt: NOW, lastSeenAt: NOW, contentHash: 'synthetic', discoveredReportId: id })));
  return report;
}
export async function seedInventoryReport(store: Store, profile: Profile, name = 'inventory', jobs = 1) {
  const id = hash(`${profile._id}:${name}`);
  const report: InventoryReport = { _id: id, profileId: profile._id, runId: `run-${id}`, cycle: 1, createdAt: NOW, status: 'ready', profile,
    coverage: 'Synthetic observed fixture coverage only', warnings: [], newJobCount: jobs, needsReviewCount: 0, label: 'Synthetic inventory report',
    delivery: 'pending', deliveryToken: null, deliveryUntil: null };
  await store.db.collection<InventoryReport>('inventoryReports').insertOne(report);
  if (jobs) await store.db.collection<{ _id: string }>('inventoryReportItems').insertMany(Array.from({ length: jobs }, (_, i) => ({ _id: hash(`${id}:item:${i}`), reportId: id, profileId: profile._id,
    listing: listing({ employerJobId: `${name}-job-${i}`, title: `${name} job ${i}` }), firstSeenAt: NOW, descriptionEvidence: 'Synthetic complete listing',
    match: { status: 'matching', reasons: [], location: { explanation: 'Synthetic matching location' }, label: 'Fixture' },
    analysis: { basis: 'Literal synthetic fixture', skills: [], suggestions: [], matched: [], fit: 'not-scored' }, freshness: 'unknown-publication', fetchedEvidence: [], contentHash: 'synthetic' })));
  return report;
}