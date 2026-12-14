import test from 'node:test';
import assert from 'node:assert/strict';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { Store } from '../../packages/storage/src/index.js';
import { buildApp } from '../../apps/server/src/app.js';
import { NOW, TOKEN, fixture, listing, profileInput, testStore } from '../helpers.js';

test('health alerts are transactional, transition-only and report first-observed snapshots do not mutate', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW);
    const unavailable = { kind: 'synthetic-employer-direct' as const, batches: [{ sourceId: 'acme', status: 'blocked' as const, listings: [] }] };
    await store.importFixture(p._id, unavailable); await store.enqueue(p._id, 'blocked-one', NOW); const run = (await store.claim(NOW))!;
    await assert.rejects(store.commit(run, NOW, point => { if (point === 'beforeCommit') throw new Error('rollback'); }));
    assert.equal(await store.healthAlerts.countDocuments(), 0); assert.equal(await store.sourceHealth.countDocuments(), 0);
    await store.commit(run, NOW);
    await store.enqueue(p._id, 'blocked-two', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    assert.equal(await store.healthAlerts.countDocuments(), 1); assert.equal((await store.sourceHealth.findOne())?.failures, 2);
    const unknown = listing(); delete unknown.postedAt; delete unknown.publicationEvidence;
    await store.importFixture(p._id, fixture([unknown])); await store.enqueue(p._id, 'recovered', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    const report = await store.reports.findOne({ discoveredJobCount: 1 }); assert.ok(report); assert.equal(report.newJobCount, 0);
    await store.importFixture(p._id, fixture([{ ...unknown, description: 'Changed TypeScript content' }])); await store.enqueue(p._id, 'changed-content', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    assert.equal(await store.healthAlerts.countDocuments(), 2); assert.equal((await store.sourceHealth.findOne())?.failures, 0);
    const response = await app.inject({ method: 'GET', url: `/api/v1/reports/${report._id}`, headers: { authorization: `Bearer ${TOKEN}` } });
    assert.equal(response.json().discovered[0].listing.description, unknown.description);
    assert.equal((await store.observations.findOne())?.listing.description, 'Changed TypeScript content');
    assert.equal(await store.items.countDocuments(), 0);
  } finally { await app.close(); await store.close(); }
});
test('static durable pending detail survives reconnect, preserves success and recovers failed ID', async () => {
  let store = await testStore();
  try {
    const input = profileInput(); const source = input.sources[0]!; source.live = { adapter: 'structured-html', entryUrl: `${source.origin}/careers`, paths: ['/careers'] };
    const p = await store.createProfile(input, NOW); let offline = true; const paths: string[] = [];
    const transport = { resolve: async () => [{ address: '8.8.8.8', family: 4 }], backoff: async () => {}, dispatch: async (url: URL) => {
      paths.push(url.pathname); if (url.pathname.endsWith('/jobs/J-100') && offline) throw new Error('offline');
      const body = url.pathname === '/careers' ? '<a href="/careers/jobs/J-100">Job</a>' : `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', identifier: 'J-100', url: url.href, title: 'Software Engineer', description: 'Complete TypeScript role description', jobLocation: { address: { addressLocality: 'Chicago', addressCountry: 'US' } } })}</script>`;
      return { status: 200, headers: { 'content-type': 'text/html' }, body };
    } };
    await store.enqueue(p._id, 'static-outage', NOW); await new MonitoringWorker(store, { clock: () => NOW, transport }).tick();
    assert.ok((await store.discoveryCheckpoints(p)).acme?.pendingUrls?.includes(`${source.origin}/careers/jobs/J-100`)); assert.equal(await store.observations.countDocuments(), 0);
    await store.close(); store = await Store.connect(process.env.TEST_MONGO_URI!, 'job_monitor_tests'); offline = false;
    await store.enqueue(p._id, 'static-recovery', NOW); await new MonitoringWorker(store, { clock: () => NOW, transport }).tick();
    assert.equal(await store.observations.countDocuments(), 1); assert.equal((await store.discoveryCheckpoints(p)).acme?.cycleComplete, true); assert.equal(await store.baselines.countDocuments(), 0);
  } finally { await store.close(); }
});