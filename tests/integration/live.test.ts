import test from 'node:test';
import assert from 'node:assert/strict';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { buildApp } from '../../apps/server/src/app.js';
import { Store } from '../../packages/storage/src/index.js';
import { NOW, profileInput, testStore, TOKEN } from '../helpers.js';
import type { TransportHooks } from '../../packages/source-adapters/src/transport.js';
import { siemensInput, siemensDetail } from '../siemens-fixture.js';

function input() {
  const p = profileInput(); p.sources[0]!.live = { adapter: 'structured-html', entryUrl: 'https://acme.example.com/careers', paths: ['/careers'] }; return p;
}
test('Siemens API profile and worker persist all locations as date-only observations across reconnect', async () => {
  let store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW); const headers = { authorization: `Bearer ${TOKEN}` };
  try {
    const created = await app.inject({ method: 'POST', url: '/api/v1/profiles', headers, payload: siemensInput() });
    assert.equal(created.statusCode, 201); const p = created.json();
    const transportHooks: TransportHooks = { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async url => ({ status: 200, headers: { 'content-type': 'text/html' },
      body: url.pathname.includes('/JobDetail/') ? siemensDetail() : '<a href="/en_US/externaljobs/JobDetail/526994">Job</a>' }) };
    await store.enqueue(p._id, 'siemens-first', NOW); await new MonitoringWorker(store, { clock: () => NOW, transport: transportHooks }).tick();
    const report = await store.reports.findOne(); assert.equal(report?.newJobCount, 0); assert.equal(report?.diagnostics.unknownPostingTime, 1);
    assert.equal(report?.sourceStatuses[0]?.status, 'partial'); assert.equal(await store.baselines.countDocuments(), 0);
    const observations = await app.inject({ method: 'GET', url: `/api/v1/profiles/${p._id}/observations`, headers });
    assert.equal(observations.json().observations[0].listing.locations.length, 2);
    assert.equal(observations.json().observations[0].listing.postedAt, undefined);
    await store.close(); store = await Store.connect(process.env.TEST_MONGO_URI!, 'job_monitor_tests');
    await store.enqueue(p._id, 'siemens-second', NOW); await new MonitoringWorker(store, { clock: () => NOW, transport: transportHooks }).tick();
    assert.equal(await store.observations.countDocuments(), 1); assert.equal(await store.reports.countDocuments(), 2); assert.equal(await store.items.countDocuments(), 0);
    assert.equal((await store.observations.findOne())?.listing.locations?.[1]?.location, 'Maharashtra');
  } finally { await app.close(); await store.close(); }
});
function transport(datePosted = '2026-10-25T21:00:00.000Z'): TransportHooks {
  return { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async () => ({ status: 200, headers: { 'content-type': 'text/html' }, body:
    `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', identifier: 'J-100', url: '/careers/jobs/J-100', title: 'Software Engineer', description: 'Build complete TypeScript services.', datePosted,
      jobLocation: { address: { addressLocality: 'Chicago', addressCountry: 'US' } }, applicationUrl: 'https://external.example.com/apply/J-100' })}</script>` }) };
}
test('opt-in live run persists source progress, observations, timings and dedup across reconnect', async () => {
  let store = await testStore();
  try {
    const p = await store.createProfile(input(), NOW);
    assert.equal((await store.estimate(p)).status, 'not-enough-live-source-history');
    const run = await store.enqueue(p._id, 'live-first', NOW);
    const tick = await new MonitoringWorker(store, { clock: () => NOW, transport: transport() }).tick(); assert.equal(tick.processingFailed, false);
    const saved = await store.runs.findOne({ _id: run._id }); assert.equal(saved?.status, 'partial'); assert.equal(saved?.sourceProgress?.[0]?.requests, 1);
    const report = await store.reports.findOne({ runId: run._id }); assert.equal(report?.newJobCount, 1); assert.match(report!.sourceStatuses[0]!.reason!, /completeness-unverified/);
    assert.equal(await store.baselines.countDocuments(), 0); assert.equal(await store.observations.countDocuments(), 1);
    assert.equal((await store.estimate(p)).sampleCount, 1);
    await store.close(); store = await Store.connect(process.env.TEST_MONGO_URI!, 'job_monitor_tests');
    assert.equal((await store.runs.findOne({ _id: run._id }))?.sourceProgress?.[0]?.status, 'partial');
    await store.enqueue(p._id, 'live-second', NOW); await new MonitoringWorker(store, { clock: () => NOW, transport: transport() }).tick();
    assert.equal(await store.items.countDocuments(), 1); assert.equal(await store.reports.countDocuments(), 2); assert.equal((await store.estimate(p)).sampleCount, 2);
  } finally { await store.close(); }
});
test('unknown publication stays in labeled observations; outage produces blocked reason instead of empty complete', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW); const headers = { authorization: `Bearer ${TOKEN}` };
  try {
    const p = await store.createProfile(input(), NOW); await store.enqueue(p._id, 'unknown-publication', NOW);
    await new MonitoringWorker(store, { clock: () => NOW, transport: transport('2026-10-25') }).tick();
    assert.equal(await store.items.countDocuments(), 0); assert.equal((await store.reports.findOne())?.diagnostics.unknownPostingTime, 1);
    const observations = await app.inject({ method: 'GET', url: `/api/v1/profiles/${p._id}/observations`, headers });
    assert.equal(observations.statusCode, 200); assert.equal(observations.json().label, 'first-observed-not-necessarily-newly-published'); assert.equal(observations.json().observations.length, 1);
    await store.enqueue(p._id, 'network-outage', NOW);
    await new MonitoringWorker(store, { clock: () => NOW, transport: { ...transport(), resolve: async () => { throw new Error('Offline'); } } }).tick();
    assert.equal(await store.baselines.countDocuments(), 0);
    const report = await store.reports.findOne({ 'sourceStatuses.status': 'blocked' }); assert.ok(report); assert.equal(report.sourceStatuses[0]?.reason, 'policy-network-deadline-or-unsupported-source');
  } finally { await app.close(); await store.close(); }
});
test('cancellation between DNS and dispatch prevents network and stale worker writes', async () => {
  const store = await testStore();
  try {
    const p = await store.createProfile(input(), NOW); const run = await store.enqueue(p._id, 'cancel-dns', NOW); let dispatches = 0;
    await new MonitoringWorker(store, { clock: () => NOW, transport: {
      resolve: async () => { await store.cancel(run._id); return [{ address: '8.8.8.8', family: 4 }]; },
      dispatch: async () => { dispatches++; throw new Error('Must not dispatch'); }
    } }).tick();
    assert.equal(dispatches, 0); assert.equal((await store.runs.findOne({ _id: run._id }))?.status, 'cancelled'); assert.equal(await store.reports.countDocuments(), 0);
  } finally { await store.close(); }
});
test('discovery and progress updates are fenced against expired or superseded lease', async () => {
  const store = await testStore();
  try {
    const p = await store.createProfile(input(), NOW); await store.enqueue(p._id, 'lease-test', NOW); const first = await store.claim(NOW); assert.ok(first);
    const later = '2026-10-25T22:02:00.000Z'; const second = await store.claim(later); assert.ok(second);
    await assert.rejects(store.saveProgress(first, { sourceId: 'acme', status: 'blocked', elapsedMs: 0, requests: 0 }, later));
    await assert.rejects(store.saveDiscovery(first, first.fixture, later)); await assert.rejects(store.assertRunLease(first, later));
    await store.assertRunLease(second, later);
  } finally { await store.close(); }
});
test('wall-clock API schedule survives reconnect, coalesces misses and avoids repeated DST slot', async () => {
  let store = await testStore(); let app = await buildApp(store, TOKEN, () => '2026-11-01T04:00:00.000Z'); const headers = { authorization: `Bearer ${TOKEN}` };
  try {
    const p = await store.createProfile(input(), NOW);
    const wallClock = { timezone: 'America/New_York', times: ['01:30'] };
    const updated = await app.inject({ method: 'PUT', url: `/api/v1/profiles/${p._id}/schedule`, headers, payload: { enabled: true, intervalMinutes: null, wallClock } });
    assert.equal(updated.statusCode, 200); assert.equal(updated.json().nextRunAt, '2026-11-01T05:30:00.000Z');
    await app.close(); await store.close(); store = await Store.connect(process.env.TEST_MONGO_URI!, 'job_monitor_tests'); app = await buildApp(store, TOKEN);
    assert.equal((await store.profile(p._id)).schedule.wallClock?.timezone, 'America/New_York');
    assert.equal(await store.scheduleDue('2026-11-01T06:00:00.000Z'), 1); assert.equal((await store.profile(p._id)).nextRunAt, '2026-11-02T06:30:00.000Z');
    assert.equal(await store.scheduleDue('2026-11-01T06:30:00.000Z'), 0);
    assert.match((await store.runs.findOne())!.warnings.join(' '), /Monitoring gap/);
    await store.updateSchedule(p._id, { enabled: false, intervalMinutes: null, wallClock }, NOW);
    assert.equal(await store.scheduleDue('2026-11-03T06:30:00.000Z'), 0);
  } finally { await app.close(); await store.close(); }
});