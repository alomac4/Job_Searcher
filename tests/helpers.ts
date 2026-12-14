import { Store } from '../packages/storage/src/index.js';
import type { Fixture, Listing, Profile, ProfileInput } from '../packages/domain/src/index.js';

export const NOW = '2026-10-25T22:00:00.000Z';
export const TOKEN = 'unit-and-integration-owner-token-123456789';
export function profileInput(): ProfileInput {
  return { name: 'Software roles', titles: ['engineer'], locations: ['Chicago'], country: 'US', includeRemote: true, requiredKeywords: ['typescript'], excludedKeywords: ['unpaid'],
    sources: [{ id: 'acme', employer: 'Synthetic Acme', origin: 'https://acme.example.com', careersPath: '/careers', ownershipEvidence: 'Synthetic employer-owned fixture, explicitly approved by local owner', approved: true }],
    schedule: { enabled: false, intervalMinutes: null } };
}
export function listing(overrides: Partial<Listing> = {}): Listing {
  return { sourceId: 'acme', employerJobId: 'J-100', sourceUrl: 'https://acme.example.com/careers/J-100', title: 'Software Engineer', description: 'Build reliable TypeScript services.', location: 'Chicago', country: 'US', workMode: 'onsite',
    applyUrl: 'https://external-applications.example.com/apply/J-100', postedAt: '2026-10-25T21:00:00.000Z', publicationEvidence: 'Synthetic employer datePosted field explicitly labeled publication', ...overrides };
}
export function fixture(listings: Listing[] = [listing()]): Fixture {
  return { kind: 'synthetic-employer-direct', batches: [{ sourceId: 'acme', status: 'complete', listings }] };
}
export function profile(): Profile { return { ...profileInput(), _id: 'synthetic-profile', revision: 1, nextRunAt: null, createdAt: NOW }; }
export async function testStore(): Promise<Store> {
  const uri = process.env.TEST_MONGO_URI;
  if (!uri) throw new Error('TEST_MONGO_URI is required; real database tests never skip');
  const store = await Store.connect(uri, 'job_monitor_tests');
  for (const collection of [store.profiles, store.fixtures, store.runs, store.items, store.reports, store.observations, store.baselines, store.outbox, store.deliveries, store.discoveryStates, store.sourceHealth, store.healthAlerts]) await collection.deleteMany({});
  for (const name of ['resumes', 'applicationProfiles', 'analysisCache', 'semanticChunks', 'researchProjects', 'researchCandidates', 'researchCache', 'researchLimits', 'employerPilots', 'employerPilotLocks', 'inventoryRuns', 'inventoryFrontier', 'inventoryJobs', 'inventoryReports', 'inventoryReportItems', 'devicePairings']) await store.db.collection(name).deleteMany({});
  return store;
}
export async function prepared(store: Store): Promise<Profile> {
  const saved = await store.createProfile(profileInput(), NOW);
  await store.importFixture(saved._id, fixture()); return saved;
}