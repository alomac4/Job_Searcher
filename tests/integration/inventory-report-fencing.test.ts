import test from 'node:test';
import assert from 'node:assert/strict';
import { InventoryService } from '../../packages/research/src/inventory.js';
import { InventoryReports } from '../../packages/research/src/inventory-reports.js';
import { hash } from '../../packages/domain/src/index.js';
import { NOW, testStore } from '../helpers.js';
import { inventoryInput, options, posting, response, resolvePublic } from '../inventory-fixture.js';

test('report builder rejects queued/incomplete inventory before creating any report record', async () => {
  const store = await testStore();
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, () => NOW);
    const run = await inventory.authorize(profile._id, options()); const reports = new InventoryReports(store, () => NOW);
    await assert.rejects(reports.build(run), /complete|frontier|ownership/i);
    assert.equal(await reports.reports.countDocuments(), 0); assert.equal(await reports.items.countDocuments(), 0);
    await assert.rejects(reports.build({ ...run, status: 'complete-observed' }), /complete|frontier|ownership/i);
    assert.equal(await reports.reports.countDocuments(), 0);
  } finally { await store.close(); }
});
test('stale report builders cannot create reports for old generations or changed employer configurations', async () => {
  const store = await testStore();
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, () => NOW);
    const run = await inventory.authorize(profile._id, options());
    await inventory.tick({ resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers' })) });
    const completed = await inventory.get(run._id); assert.equal(completed.status, 'complete-observed');
    const reports = new InventoryReports(store, () => NOW); await reports.reports.deleteMany({}); await reports.items.deleteMany({});
    await inventory.runs.updateOne({ _id: run._id }, { $set: { cycle: 2 } });
    await assert.rejects(reports.build(completed), /ownership/i); assert.equal(await reports.reports.countDocuments(), 0);
    await inventory.runs.updateOne({ _id: run._id }, { $set: { cycle: completed.cycle } });
    await store.profiles.updateOne({ _id: profile._id }, { $set: { 'sources.0.approved': false } });
    await assert.rejects(reports.build(completed), /configuration/i); assert.equal(await reports.reports.countDocuments(), 0);
  } finally { await store.close(); }
});
test('report completion rechecks the durable frontier even when caller claims complete', async () => {
  const store = await testStore();
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, () => NOW);
    const run = await inventory.authorize(profile._id, options());
    await inventory.tick({ resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers' })) });
    const completed = await inventory.get(run._id); const reports = new InventoryReports(store, () => NOW);
    await reports.reports.deleteMany({}); await reports.items.deleteMany({});
    await inventory.frontier.updateOne({ runId: run._id }, { $set: { status: 'blocked' } });
    await assert.rejects(reports.build(completed), /frontier/i); assert.equal(await reports.reports.countDocuments(), 0);
  } finally { await store.close(); }
});
test('pause/cancel revokes expired worker tokens so a late finalizer cannot undo owner control', async () => {
  const store = await testStore();
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, () => NOW);
    const run = await inventory.authorize(profile._id, options()); const stale = 'expired-worker-token';
    await inventory.runs.updateOne({ _id: run._id }, { $set: { status: 'in-progress', leaseToken: stale, leaseUntil: '2000-01-01T00:00:00.000Z' } });
    await inventory.control(run._id, 'pause');
    const late = await inventory.runs.updateOne({ _id: run._id, leaseToken: stale }, { $set: { status: 'complete-observed' } });
    assert.equal(late.matchedCount, 0); assert.equal((await inventory.get(run._id)).status, 'paused');
    assert.equal((await inventory.get(run._id)).leaseToken, null);
  } finally { await store.close(); }
});

test('cancelling an interrupted building report releases unpublished identities without deleting delivered history', async () => {
  const store = await testStore();
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, () => NOW);
    const run = await inventory.authorize(profile._id, options()); const reports = new InventoryReports(store, () => NOW);
    // Reproduce the durable state left by interruption before ready publication.
    const reportCollection = reports.reports;
    const workerReports = new InventoryReports(store, () => NOW);
    await inventory.tick({ resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers' })) });
    const ready = await workerReports.reports.findOne(); assert.ok(ready);
    const historicalReportId = 'historical-ready-report';
    await reportCollection.insertOne({ ...ready, _id: historicalReportId });
    await reports.reports.updateOne({ _id: ready._id }, { $set: { status: 'building' } });
    assert.equal(await reports.items.countDocuments({ reportId: ready._id }), 1);
    await inventory.control(run._id, 'cancel');
    assert.equal(await reports.reports.countDocuments({ _id: ready._id }), 0); assert.equal(await reports.items.countDocuments({ reportId: ready._id }), 0);
    assert.equal(await reports.reports.countDocuments({ _id: historicalReportId, status: 'ready' }), 1);
    const replacement = await inventory.authorize(profile._id, options({ requestKey: 'replacement-after-cancel' }));
    await inventory.tick({ resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers' })) });
    const result = await reports.reports.findOne({ _id: hash(JSON.stringify([replacement._id, replacement.cycle])) });
    assert.equal(result?.newJobCount, 1);
  } finally { await store.close(); }
});

test('interrupted report finalization stays unexportable and undeliverable, then resumes idempotently', async () => {
  const store = await testStore();
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, () => NOW);
    const run = await inventory.authorize(profile._id, options());
    await inventory.tick({ resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers' })) });
    const complete = await inventory.get(run._id); const reports = new InventoryReports(store, () => NOW);
    await reports.items.deleteMany({}); await reports.reports.deleteMany({});
    const original = reports.reports.updateOne.bind(reports.reports); let interrupted = false;
    reports.reports.updateOne = ((...args: Parameters<typeof original>) => {
      const update = args[1] as { $set?: { status?: string } };
      if (!interrupted && update.$set?.status === 'ready') { interrupted = true; return Promise.reject(new Error('synthetic finalization interruption')); }
      return original(...args);
    }) as typeof original;
    await assert.rejects(reports.build(complete), /interruption/);
    const partial = await reports.reports.findOne(); assert.ok(partial); assert.equal(partial.status, 'building');
    assert.equal(await reports.items.countDocuments({ reportId: partial._id }), 1);
    await assert.rejects(reports.export(partial._id).next(), /Ready/); assert.equal(await reports.deliver(), false);
    reports.reports.updateOne = original;
    assert.equal((await reports.build(complete))?.newJobCount, 1); assert.equal((await reports.build(complete))?.newJobCount, 1);
    assert.equal(await reports.reports.countDocuments(), 1); assert.equal(await reports.items.countDocuments(), 1);
  } finally { await store.close(); }
});