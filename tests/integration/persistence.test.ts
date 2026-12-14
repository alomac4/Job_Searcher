import test from 'node:test';
import assert from 'node:assert/strict';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { Store } from '../../packages/storage/src/index.js';
import { fixture, listing, NOW, prepared, profileInput, testStore } from '../helpers.js';

test('real MongoDB profile/import/run/report survive reconnect and never re-report content changes', async () => {
  let store = await testStore();
  try {
    const p = await prepared(store);
    const first = await store.enqueue(p._id, 'first-run', NOW);
    await new MonitoringWorker(store, { clock: () => NOW }).tick();
    assert.equal((await store.runs.findOne({ _id: first._id }))?.status, 'completed');
    assert.equal(await store.items.countDocuments(), 1);
    const original = await store.reports.findOne({ runId: first._id }); assert.equal(original?.newJobCount, 1);
    await store.close(); store = await Store.connect(process.env.TEST_MONGO_URI!, 'job_monitor_tests');
    assert.equal((await store.profile(p._id)).schedule.enabled, false);
    assert.deepEqual(await store.reports.findOne({ runId: first._id }), original);
    await store.importFixture(p._id, fixture([listing({ description: 'TypeScript service UPDATED' })]));
    await store.enqueue(p._id, 'second-run', NOW);
    await new MonitoringWorker(store, { clock: () => NOW }).tick();
    assert.equal(await store.reports.countDocuments(), 2);
    assert.equal(await store.items.countDocuments(), 1);
    assert.equal(await store.deliveries.countDocuments(), 2);
    assert.equal((await store.observations.findOne({ profileId: p._id }))?.listing.description, 'TypeScript service UPDATED');
  } finally { await store.close(); }
});
test('concurrent requests, schedulers and workers enforce database uniqueness and one active run', async () => {
  const store = await testStore();
  try {
    const p = await prepared(store);
    const requested = await Promise.all(Array.from({ length: 8 }, () => store.enqueue(p._id, 'same-idempotency', NOW)));
    assert.equal(new Set(requested.map(run => run._id)).size, 1);
    await assert.rejects(store.enqueue(p._id, 'different-key', NOW));
    await Promise.all(Array.from({ length: 4 }, () => new MonitoringWorker(store, { clock: () => NOW }).tick()));
    assert.equal(await store.items.countDocuments(), 1); assert.equal(await store.reports.countDocuments(), 1);
    await store.updateSchedule(p._id, { enabled: true, intervalMinutes: 15 }, NOW);
    const due = '2026-10-25T22:16:00.000Z';
    await Promise.all(Array.from({ length: 4 }, () => store.scheduleDue(due)));
    assert.equal(await store.runs.countDocuments({ active: true }), 1);
  } finally { await store.close(); }
});
test('transaction failure before commit rolls back report/items/baseline/outbox, then retries', async () => {
  const store = await testStore();
  try {
    const p = await prepared(store); await store.enqueue(p._id, 'before-commit', NOW);
    const result = await new MonitoringWorker(store, { clock: () => NOW, failurePoint: point => { if (point === 'beforeCommit') throw new Error('Injected abort'); } }).tick();
    assert.equal(result.processingFailed, true);
    for (const collection of [store.reports, store.items, store.observations, store.baselines, store.outbox]) assert.equal(await collection.countDocuments(), 0);
    await new MonitoringWorker(store, { clock: () => '2026-10-25T22:00:05.000Z' }).tick();
    assert.equal(await store.items.countDocuments(), 1); assert.equal(await store.reports.countDocuments(), 1);
  } finally { await store.close(); }
});
test('failure after commit preserves report and outbox without resurrecting completed run', async () => {
  const store = await testStore();
  try {
    const p = await prepared(store); const run = await store.enqueue(p._id, 'after-commit', NOW);
    await new MonitoringWorker(store, { clock: () => NOW, failurePoint: point => { if (point === 'afterCommit') throw new Error('Injected lost acknowledgement'); } }).tick();
    assert.equal((await store.runs.findOne({ _id: run._id }))?.status, 'completed');
    await new MonitoringWorker(store, { clock: () => '2026-10-25T22:00:05.000Z' }).tick();
    assert.equal(await store.items.countDocuments(), 1); assert.equal(await store.reports.countDocuments(), 1); assert.equal(await store.deliveries.countDocuments(), 1);
  } finally { await store.close(); }
});
test('delivery failure/retry and lost delivery acknowledgement use idempotent record sink', async () => {
  const store = await testStore();
  try {
    const p = await prepared(store); await store.enqueue(p._id, 'notification', NOW);
    const failed = await new MonitoringWorker(store, { clock: () => NOW, deliver: async () => { throw new Error('Injected delivery failure'); } }).tick();
    assert.equal(failed.deliveryFailed, true); assert.equal(await store.reports.countDocuments(), 1); assert.equal(await store.deliveries.countDocuments(), 0);
    const later = '2026-10-25T22:00:05.000Z';
    const item = await store.claimDelivery(later); assert.ok(item); await store.recordDelivery(item, later);
    // Crash simulation: never acknowledge, let the delivery lease expire.
    await new MonitoringWorker(store, { clock: () => '2026-10-25T22:02:00.000Z' }).tick();
    assert.equal(await store.deliveries.countDocuments(), 1); assert.equal((await store.outbox.findOne())?.status, 'sent');
  } finally { await store.close(); }
});
test('expired worker lease recovers and stale holder is fenced; cancelled run cannot commit', async () => {
  const store = await testStore();
  try {
    const p = await prepared(store); const requested = await store.enqueue(p._id, 'lease-recovery', NOW);
    const stale = await store.claim(NOW); assert.ok(stale);
    const later = '2026-10-25T22:02:00.000Z'; const replacement = await store.claim(later); assert.ok(replacement);
    assert.notEqual(stale.leaseToken, replacement.leaseToken); await assert.rejects(store.commit(stale, later));
    assert.equal(await store.items.countDocuments(), 0);
    await store.commit(replacement, later); assert.equal(await store.items.countDocuments(), 1);
    assert.equal((await store.runs.findOne({ _id: requested._id }))?.status, 'completed');
    await store.enqueue(p._id, 'cancelled', later); const cancelled = await store.claim(later); assert.ok(cancelled);
    await store.cancel(cancelled._id); await assert.rejects(store.commit(cancelled, later));
    assert.equal(await store.reports.countDocuments(), 1);
  } finally { await store.close(); }
});
test('three interrupted attempts fail terminally without stranding another profile', async () => {
  const store = await testStore();
  try {
    const p = await prepared(store); const doomed = await store.enqueue(p._id, 'doomed', NOW);
    await store.claim(NOW); await store.claim('2026-10-25T22:02:00.000Z'); await store.claim('2026-10-25T22:04:00.000Z');
    const other = await prepared(store); await store.enqueue(other._id, 'other', NOW);
    await new MonitoringWorker(store, { clock: () => '2026-10-25T22:06:00.000Z' }).tick();
    assert.equal((await store.runs.findOne({ _id: doomed._id }))?.status, 'failed');
    assert.equal(await store.reports.countDocuments({ profileId: other._id }), 1);
  } finally { await store.close(); }
});
test('schedules respect chosen interval, edit, pause, manual run and restart catch-up coalescing', async () => {
  let store = await testStore();
  try {
    const p = await prepared(store);
    assert.equal(await store.scheduleDue('2026-10-26T22:00:00.000Z'), 0);
    const chosen = await store.updateSchedule(p._id, { enabled: true, intervalMinutes: 15 }, NOW);
    assert.equal(chosen.nextRunAt, '2026-10-25T22:15:00.000Z');
    assert.equal(await store.scheduleDue('2026-10-25T22:14:59.999Z'), 0);
    await store.close(); store = await Store.connect(process.env.TEST_MONGO_URI!, 'job_monitor_tests');
    const catchup = '2026-10-26T10:00:00.000Z'; assert.equal(await store.scheduleDue(catchup), 1);
    assert.equal((await store.profile(p._id)).nextRunAt, '2026-10-26T10:15:00.000Z');
    assert.equal(await store.runs.countDocuments(), 1);
    assert.match((await store.runs.findOne())!.warnings.join(' '), /Monitoring gap/);
    const run = await store.runs.findOne(); assert.ok(run); await store.cancel(run._id);
    const edited = await store.updateSchedule(p._id, { enabled: true, intervalMinutes: 360 }, catchup);
    assert.equal(edited.nextRunAt, '2026-10-26T16:00:00.000Z');
    await store.updateSchedule(p._id, { enabled: false, intervalMinutes: 360 }, catchup);
    assert.equal(await store.scheduleDue('2026-10-27T16:00:00.000Z'), 0);
    await store.enqueue(p._id, 'manual-while-paused', catchup); assert.equal(await store.runs.countDocuments({ active: true }), 1);
  } finally { await store.close(); }
});
test('undated/updated-only observations and blocked/partial sources never fake freshness or baseline completion', async () => {
  const store = await testStore();
  try {
    const p = await prepared(store); const undated = listing(); delete undated.postedAt;
    const data = fixture([undated]); data.batches[0]!.status = 'partial'; await store.importFixture(p._id, data);
    await store.enqueue(p._id, 'partial', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    assert.equal(await store.items.countDocuments(), 0); assert.equal(await store.observations.countDocuments(), 1); assert.equal(await store.baselines.countDocuments(), 0);
    assert.equal((await store.reports.findOne())?.diagnostics.unknownPostingTime, 1);
    const blocked = fixture([]); blocked.batches[0]!.status = 'blocked'; await store.importFixture(p._id, blocked);
    await store.enqueue(p._id, 'blocked', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    assert.equal(await store.baselines.countDocuments(), 0);
    await store.importFixture(p._id, fixture([])); await store.enqueue(p._id, 'complete-empty', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    assert.equal(await store.baselines.countDocuments(), 1);
  } finally { await store.close(); }
});
test('profile settings changes preserve dedup; identical IDs across employers are independent', async () => {
  const store = await testStore();
  try {
    const input = profileInput(); input.sources.push({ ...input.sources[0]!, id: 'other', employer: 'Other', origin: 'https://other.example.com' });
    const p = await store.createProfile(input, NOW); const data = fixture(); data.batches.push({ sourceId: 'other', status: 'complete', listings: [listing({ sourceId: 'other', sourceUrl: 'https://other.example.com/careers/J-100' })] });
    data.batches[0]!.listings.push(listing()); await store.importFixture(p._id, data);
    await store.enqueue(p._id, 'two-employers', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick(); assert.equal(await store.items.countDocuments(), 2);
    await store.updateSchedule(p._id, { enabled: false, intervalMinutes: 360 }, NOW); await store.enqueue(p._id, 'settings-edit', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    assert.equal(await store.items.countDocuments(), 2);
    const newProfile = await store.createProfile(input, NOW); await store.importFixture(newProfile._id, data); await store.enqueue(newProfile._id, 'new-profile', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    assert.equal(await store.items.countDocuments(), 4);
  } finally { await store.close(); }
});