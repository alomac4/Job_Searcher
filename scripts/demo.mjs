import { randomUUID } from 'node:crypto';
import { Store } from '../dist/packages/storage/src/index.js';
import { MonitoringWorker } from '../dist/apps/worker/src/worker.js';
import { runtimeConfig } from '../dist/packages/domain/src/config.js';

// Explicitly invoked: creates a new synthetic manual-only profile, never visits any website.
const config = runtimeConfig();
const store = await Store.connect(config.uri, config.db);
try {
  const now = new Date().toISOString();
  const profile = await store.createProfile({
    name: `Synthetic demo ${now}`, titles: ['engineer'], locations: ['Chicago'], country: 'US', includeRemote: true,
    requiredKeywords: ['typescript'], excludedKeywords: [], schedule: { enabled: false, intervalMinutes: null },
    sources: [{ id: 'example', employer: 'Synthetic Example Employer', origin: 'https://employer.example.com', careersPath: '/careers',
      ownershipEvidence: 'Synthetic demo only; not an attestation about a real employer', approved: true }]
  }, now);
  await store.importFixture(profile._id, { kind: 'synthetic-employer-direct', batches: [{ sourceId: 'example', status: 'complete', listings: [{
    sourceId: 'example', employerJobId: 'demo-1', sourceUrl: 'https://employer.example.com/careers/demo-1', title: 'TypeScript Engineer',
    description: 'SYNTHETIC demonstration listing, not a live vacancy.', location: 'Chicago', country: 'US', workMode: 'onsite',
    applyUrl: 'https://apply.example.com/demo-1', postedAt: now, publicationEvidence: 'Synthetic publication timestamp generated for this demo'
  }] }] });
  const first = await store.enqueue(profile._id, randomUUID(), now);
  await new MonitoringWorker(store).tick();
  await store.close();
  const reopened = await Store.connect(config.uri, config.db);
  try {
    const persisted = await reopened.reports.findOne({ runId: first._id });
    if (!persisted) throw new Error('Demo run was not processed; stop other worker activity and retry');
    const second = await reopened.enqueue(profile._id, randomUUID(), new Date().toISOString());
    await new MonitoringWorker(reopened).tick();
    const repeated = await reopened.reports.findOne({ runId: second._id });
    if (persisted.newJobCount !== 1 || repeated?.newJobCount !== 0) throw new Error('Demo dedup verification failed');
    console.log(JSON.stringify({ mode: 'SYNTHETIC ONLY', profileId: profile._id, firstReport: persisted._id, firstJobCount: 1, secondJobCount: 0, persistedAcrossReconnect: true, schedule: 'manual-only', websiteRequests: 0 }, null, 2));
  } finally { await reopened.close(); }
} finally { await store.close(); }