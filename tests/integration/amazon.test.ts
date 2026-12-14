import test from 'node:test';
import assert from 'node:assert/strict';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { buildApp } from '../../apps/server/src/app.js';
import { Store } from '../../packages/storage/src/index.js';
import { discoverLive } from '../../packages/source-adapters/src/index.js';
import type { TransportHooks } from '../../packages/source-adapters/src/transport.js';
import { NOW, TOKEN, testStore } from '../helpers.js';
import { amazonInput, amazonPage } from '../amazon-fixture.js';

const transport = (offsets: number[] = []): TransportHooks => ({ resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async url => {
  const offset = Number(url.searchParams.get('offset')); offsets.push(offset);
  return { status: 200, headers: { 'content-type': 'application/json' }, body: amazonPage(offset, 200) };
} });

test('Amazon JSON API profile persists coverage and resumes backfill after reconnect while rechecking newest jobs', async () => {
  let store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW); const headers = { authorization: `Bearer ${TOKEN}` }; const offsets: number[] = [];
  try {
    const created = await app.inject({ method: 'POST', url: '/api/v1/profiles', headers, payload: amazonInput() });
    assert.equal(created.statusCode, 201); const p = await store.profile(created.json()._id);
    await store.enqueue(p._id, 'amazon-first', NOW);
    assert.equal((await new MonitoringWorker(store, { clock: () => NOW, transport: transport(offsets) }).tick()).processingFailed, false);
    assert.equal(await store.observations.countDocuments(), 80); assert.equal(await store.items.countDocuments(), 0); assert.equal(await store.baselines.countDocuments(), 0);
    const report = await store.reports.findOne(); assert.equal(report?.diagnostics.unknownPostingTime, 80);
    assert.equal(report?.sourceStatuses[0]?.coverage?.expectedCount, 200); assert.equal(report?.sourceStatuses[0]?.coverage?.uniqueJobs, 80);
    assert.equal('checkpoint' in report!.sourceStatuses[0]!, false);
    const observed = await app.inject({ method: 'GET', url: `/api/v1/profiles/${p._id}/observations`, headers });
    assert.equal(observed.json().observations[0].listing.publicationObservation.value, 'October 26, 2026');
    assert.equal((await store.discoveryCheckpoints(p)).amazon?.nextOffset, 80);
    await store.close(); store = await Store.connect(process.env.TEST_MONGO_URI!, 'job_monitor_tests'); offsets.length = 0;
    await store.enqueue(p._id, 'amazon-second', '2026-10-25T22:01:00.000Z');
    await new MonitoringWorker(store, { clock: () => '2026-10-25T22:01:00.000Z', transport: transport(offsets) }).tick();
    assert.deepEqual(offsets, [0, 80, 90, 100, 110, 120, 130, 140]); assert.equal(await store.observations.countDocuments(), 150);
    assert.equal((await store.discoveryCheckpoints(p)).amazon?.nextOffset, 150);
    await store.enqueue(p._id, 'amazon-third', '2026-10-25T22:02:00.000Z');
    await new MonitoringWorker(store, { clock: () => '2026-10-25T22:02:00.000Z', transport: transport() }).tick();
    assert.equal(await store.observations.countDocuments(), 200); assert.equal((await store.discoveryCheckpoints(p)).amazon?.cycleComplete, true);
    assert.equal(await store.discoveryStates.countDocuments(), 1); assert.equal(await store.baselines.countDocuments(), 0);
  } finally { await app.close(); await store.close(); }
});

test('Amazon uncommitted/cancelled discovery never advances persistent checkpoint; transaction failure rolls back state', async () => {
  const store = await testStore();
  try {
    const p = await store.createProfile(amazonInput(), NOW); await store.enqueue(p._id, 'cancel-after-discovery', NOW); const run = (await store.claim(NOW))!;
    const fixture = await discoverLive(p, transport()); await store.saveDiscovery(run, fixture, NOW);
    assert.deepEqual(await store.discoveryCheckpoints(p), {}); await store.cancel(run._id);
    await assert.rejects(store.commit(run, NOW)); assert.equal(await store.discoveryStates.countDocuments(), 0);
    await store.enqueue(p._id, 'transaction-rollback', NOW); const next = (await store.claim(NOW))!;
    await store.saveDiscovery(next, fixture, NOW);
    await assert.rejects(store.commit(next, NOW, point => { if (point === 'beforeCommit') throw new Error('Simulated interruption'); }));
    assert.equal(await store.discoveryStates.countDocuments(), 0); assert.equal(await store.observations.countDocuments(), 0); assert.equal(await store.reports.countDocuments(), 0);
    await store.commit(next, NOW); assert.equal((await store.discoveryCheckpoints(p)).amazon?.nextOffset, 80); assert.equal(await store.observations.countDocuments(), 80);
  } finally { await store.close(); }
});

test('Amazon expired worker cannot advance discovery state and changed source configuration resets checkpoint', async () => {
  const store = await testStore();
  try {
    const p = await store.createProfile(amazonInput(), NOW); await store.enqueue(p._id, 'stale-checkpoint', NOW); const old = (await store.claim(NOW))!;
    const fixture = await discoverLive(p, transport()); await store.saveDiscovery(old, fixture, NOW);
    const later = '2026-10-25T22:02:00.000Z'; const current = (await store.claim(later))!;
    await assert.rejects(store.commit(old, later)); assert.equal(await store.discoveryStates.countDocuments(), 0);
    await store.saveDiscovery(current, fixture, later); await store.commit(current, later);
    assert.equal((await store.discoveryCheckpoints(p)).amazon?.nextOffset, 80);
    const changed = structuredClone(p); changed.sources[0]!.live!.entryUrl = changed.sources[0]!.live!.entryUrl.replace('base_query=engineer', 'base_query=developer');
    assert.deepEqual(await store.discoveryCheckpoints(changed), {});
  } finally { await store.close(); }
});

test('Amazon no-availability run keeps durable cursor instead of resetting to page zero', async () => {
  const store = await testStore();
  try {
    const p = await store.createProfile(amazonInput(), NOW); await store.enqueue(p._id, 'amazon-before-outage', NOW);
    await new MonitoringWorker(store, { clock: () => NOW, transport: transport() }).tick();
    await store.enqueue(p._id, 'amazon-outage', NOW);
    await new MonitoringWorker(store, { clock: () => NOW, transport: { ...transport(), resolve: async () => { throw new Error('Offline'); } } }).tick();
    assert.equal((await store.discoveryCheckpoints(p)).amazon?.nextOffset, 80);
    assert.equal(await store.observations.countDocuments(), 80); assert.equal(await store.reports.countDocuments(), 2);
  } finally { await store.close(); }
});