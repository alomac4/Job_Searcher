import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { InventoryService } from '../../packages/research/src/inventory.js';
import { InventoryReports } from '../../packages/research/src/inventory-reports.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { NOW, testStore, prepared } from '../helpers.js';
import { inventoryInput, options, posting, response, resolvePublic } from '../inventory-fixture.js';

test('inventory export bytes are immutable across delivery leases, file metadata and browser receipt changes', async () => {
  const store = await testStore(); const directory = await mkdtemp(path.join(tmpdir(), 'job-monitor-delivery-stable-'));
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, () => NOW);
    await inventory.authorize(profile._id, options()); await inventory.tick({ resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers' })) });
    const reports = new InventoryReports(store, () => NOW); const report = await reports.reports.findOne(); assert.ok(report);
    const exported = async () => { let bytes = ''; for await (const line of reports.export(report._id)) bytes += line; return bytes; };
    const before = await exported(); assert.equal(await reports.deliver(directory), true);
    const delivered = await reports.reports.findOne({ _id: report._id }); assert.ok(delivered?.file);
    const file = await readFile(path.join(directory, delivered.file.name), 'utf8');
    assert.equal(file, before); assert.equal(await exported(), before);
    await reports.reports.updateOne({ _id: report._id }, { $set: { browserReceiptAt: NOW } }); assert.equal(await exported(), before);
    assert.equal(file.includes('deliveryToken'), false); assert.equal(file.includes('inventoryReportFence'), false);
    assert.equal(createHash('sha256').update(file).digest('hex'), delivered.file.sha256);
  } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
});
test('failed local file delivery persists a visible bounded backoff and retries successfully without duplicate files', async () => {
  const store = await testStore(); const directory = await mkdtemp(path.join(tmpdir(), 'job-monitor-delivery-retry-')); let time = Date.parse(NOW); const clock = () => new Date(time).toISOString();
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, clock);
    await inventory.authorize(profile._id, options()); await inventory.tick({ resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers' })) });
    const reports = new InventoryReports(store, clock); const impossibleDirectory = path.join(directory, 'not-a-directory'); await writeFile(impossibleDirectory, 'fixture');
    await assert.rejects(reports.deliver(impossibleDirectory));
    const failed = await reports.reports.findOne(); assert.ok(failed); assert.equal(failed.delivery, 'pending');
    assert.equal(failed.deliveryAttempts, 1); assert.ok(failed.deliveryRetryAt! > clock()); assert.match(failed.deliveryError!, /local|file|delivery/i);
    assert.equal(await reports.deliver(directory), false); time += 30_001;
    assert.equal(await reports.deliver(directory), true); assert.equal(await reports.deliver(directory), false);
    const ready = await reports.reports.findOne(); assert.equal(ready?.deliveryAttempts, 2); assert.equal(ready?.deliveryError, undefined);
    assert.equal((await readdir(directory)).filter(name => name.endsWith('.jsonl')).length, 1);
  } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
});

test('inventory file delivery failure cannot starve queued monitoring work or its independent outbox', async () => {
  const store = await testStore(); const directory = await mkdtemp(path.join(tmpdir(), 'job-monitor-worker-delivery-'));
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, () => NOW);
    await inventory.authorize(profile._id, options()); await inventory.tick({ resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers' })) });
    const legacy = await prepared(store); await store.enqueue(legacy._id, 'independent-delivery-failure', NOW);
    const impossibleDirectory = path.join(directory, 'not-a-directory'); await writeFile(impossibleDirectory, 'fixture');
    const result = await new MonitoringWorker(store, { clock: () => NOW, inventoryDeliveryDirectory: impossibleDirectory }).tick();
    assert.deepEqual(result, { processed: 1, processingFailed: false, deliveryFailed: true });
    assert.equal((await store.runs.findOne({ profileId: legacy._id }))?.status, 'completed'); assert.equal(await store.deliveries.countDocuments(), 1);
    assert.equal((await new InventoryReports(store).reports.findOne())?.deliveryAttempts, 1);
    assert.deepEqual(await new MonitoringWorker(store, { clock: () => NOW, inventoryDeliveryDirectory: directory }).tick(), { processed: 0, processingFailed: false, deliveryFailed: false });
  } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
});