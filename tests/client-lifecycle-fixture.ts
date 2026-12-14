import { hash, type Profile } from '../packages/domain/src/index.js';
import type { Store } from '../packages/storage/src/index.js';
import { listing, NOW } from './helpers.js';
import { InventoryService } from '../packages/research/src/inventory.js';
import { options } from './inventory-fixture.js';

export async function seedObservations(store: Store, profile: Profile, count: number, description = 'Complete synthetic TypeScript description.') {
  const rows = Array.from({ length: count }, (_, i) => ({ _id: hash(`${profile._id}:observation:${i}`), profileId: profile._id, canonicalJobId: hash(`${profile._id}:job:${i}`),
    listing: listing({ employerJobId: `OBS-${i}`, title: `Software Engineer ${i}`, description }), firstSeenAt: NOW, lastSeenAt: NOW, contentHash: hash(description) }));
  if (rows.length) await store.observations.insertMany(rows); return rows.sort((a, b) => b._id.localeCompare(a._id));
}
export async function seedCollectedInventory(store: Store, profile: Profile, count: number, description = 'Complete synthetic TypeScript description.') {
  const service = new InventoryService(store, () => NOW); const run = await service.authorize(profile._id, options());
  const rows = Array.from({ length: count }, (_, i) => ({ _id: hash(`${run._id}:job:${i}`), runId: run._id, profileId: profile._id,
    listing: listing({ employerJobId: `COLLECTED-${i}`, title: `Collected Engineer ${i}`, description }), firstSeenAt: NOW, lastSeenAt: NOW, cycle: 1,
    descriptionEvidence: 'Complete synthetic description', fetchedEvidence: { url: profile.sources[0]!.origin + '/careers', sha256: hash(description), observedAt: NOW }, contentHash: hash(description) }));
  if (rows.length) await service.jobs.insertMany(rows); await service.runs.updateOne({ _id: run._id }, { $set: { status: 'complete-observed', uniqueJobs: count } });
  return { service, run, rows: rows.sort((a, b) => a._id.localeCompare(b._id)) };
}