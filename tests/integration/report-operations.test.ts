import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildApp } from '../../apps/server/src/app.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { OwnerReports, OWNER_PAGE_BYTES } from '../../packages/storage/src/owner-reports.js';
import { DeliveryOperations } from '../../packages/storage/src/delivery-operations.js';
import { InventoryReports } from '../../packages/research/src/inventory-reports.js';
import { hash } from '../../packages/domain/src/index.js';
import { randomBytes } from 'node:crypto';
import { BACKUP_COLLECTIONS, createBackup, restoreBackup } from '../../packages/storage/src/backup.js';
import { fixture, NOW, profileInput, testStore, TOKEN } from '../helpers.js';
import { seedInventoryReport, seedReport } from '../report-operations-fixture.js';
import type { InventoryReport } from '../../packages/research/src/inventory-reports.js';

const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` };
test('owner histories traverse beyond 100 stable tied-time summaries, reject cross-profile/family cursors and hide building inventory', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const profile = await store.createProfile(profileInput(), NOW); const other = await store.createProfile(profileInput(), NOW);
    const legacy = await seedReport(store, profile, 'template', 0, 0); const inventory = await seedInventoryReport(store, profile, 'template-inventory', 0);
    await store.reports.insertMany(Array.from({ length: 106 }, (_, i) => ({ ...legacy, _id: hash(`legacy-${i}`), runId: `legacy-run-${i}` })));
    await store.db.collection<InventoryReport>('inventoryReports').insertMany(Array.from({ length: 106 }, (_, i) => ({ ...inventory, _id: hash(`inventory-${i}`) })));
    const building = { ...inventory, _id: hash('building-hidden'), status: 'building' as const }; await store.db.collection<InventoryReport>('inventoryReports').insertOne(building);
    const foreign = await seedReport(store, other, 'foreign', 0, 0);
    for (const route of ['reports', 'inventory-report-history']) {
      const seen: string[] = []; let cursor: string | null = null;
      do { const url: string = `/api/v1/profiles/${profile._id}/${route}${cursor ? `?before=${cursor}` : ''}`; const result = await app.inject({ method: 'GET', headers, url }); assert.equal(result.statusCode, 200); assert.ok(Buffer.byteLength(result.body) <= OWNER_PAGE_BYTES); const page = result.json() as { reports: { _id: string }[]; nextCursor: string | null }; seen.push(...page.reports.map(row => row._id)); cursor = page.nextCursor; } while (cursor);
      assert.equal(seen.length, 107); assert.equal(new Set(seen).size, 107); assert.deepEqual(seen, [...seen].sort().reverse());
      for (const before of [foreign._id, route === 'reports' ? inventory._id : legacy._id, building._id]) assert.equal((await app.inject({ method: 'GET', headers, url: `/api/v1/profiles/${profile._id}/${route}?before=${before}` })).statusCode, 404);
    }
    assert.equal((await store.reports.findOne({ _id: legacy._id }))?.readAt, null);
  } finally { await app.close(); await store.close(); }
});
test('owner legacy detail/export retains more than former 4000/200 limits with independent scoped cursors and original discovery snapshots', { timeout: 60000 }, async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const profile = await store.createProfile(profileInput(), NOW); const report = await seedReport(store, profile, 'large', 4001, 201); const other = await seedReport(store, profile, 'other', 1, 1);
    const reader = new OwnerReports(store); const jobs = new Set<string>(); const discoveries = new Set<string>(); let after: string | undefined; let discoveriesAfter: string | undefined;
    do { const page = await reader.legacy(report._id, after); assert.ok(Buffer.byteLength(JSON.stringify(page)) <= OWNER_PAGE_BYTES); for (const row of page.jobs) { assert.equal(jobs.has(row._id), false); jobs.add(row._id); } after = page.nextJobsCursor ?? undefined; } while (after);
    do { const page = await reader.legacy(report._id, undefined, discoveriesAfter); for (const row of page.discovered) { assert.match(row.listing.title, /large first observed/); discoveries.add(row._id); } discoveriesAfter = page.nextDiscoveriesCursor ?? undefined; } while (discoveriesAfter);
    assert.equal(jobs.size, 4001); assert.equal(discoveries.size, 201);
    const otherItem = await store.items.findOne({ reportId: other._id }); const otherObservation = await store.observations.findOne({ discoveredReportId: other._id }); assert.ok(otherItem); assert.ok(otherObservation);
    for (const query of [`after=${otherItem._id}`, `discoveriesAfter=${otherObservation._id}`, `after=${[...discoveries][0]}`]) assert.equal((await app.inject({ method: 'GET', headers, url: `/api/v1/reports/${report._id}?${query}` })).statusCode, 404);
    const exported = await app.inject({ method: 'GET', headers, url: `/api/v1/reports/${report._id}/export` }); assert.equal(exported.statusCode, 200); assert.match(String(exported.headers['content-type']), /ndjson/);
    const lines = exported.body.trim().split('\n').map(line => JSON.parse(line)); assert.equal(lines.length, 4203); assert.equal(lines.filter(row => row.type === 'verified-job').length, 4001); assert.equal(lines.filter(row => row.type === 'first-observed').length, 201);
    assert.doesNotMatch(exported.body, /Changed observation must not replace snapshot/); assert.equal((await store.reports.findOne({ _id: report._id }))?.readAt, null);
  } finally { await app.close(); await store.close(); }
});
test('owner pages bound multibyte complete records, refuse oversized records explicitly and still export complete stored data', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const profile = await store.createProfile(profileInput(), NOW); const report = await seedReport(store, profile, 'byte-page', 21, 0);
    await store.items.updateMany({ reportId: report._id }, { $set: { description: '界'.repeat(100000) } });
    const first = await app.inject({ method: 'GET', headers, url: `/api/v1/reports/${report._id}` }); assert.equal(first.statusCode, 200); assert.equal(first.json().jobs.length, 2); assert.ok(first.json().nextJobsCursor); assert.equal(first.json().jobs[0].description.length, 100000);
    const inventory = await seedInventoryReport(store, profile, 'inventory-byte', 12); await store.db.collection('inventoryReportItems').updateMany({ reportId: inventory._id }, { $set: { 'listing.description': '界'.repeat(100000) } });
    const inventoryPage = await app.inject({ method: 'GET', headers, url: `/api/v1/inventory-reports/${inventory._id}` }); assert.equal(inventoryPage.statusCode, 200); assert.ok(inventoryPage.json().nextCursor); assert.ok(Buffer.byteLength(inventoryPage.body) <= OWNER_PAGE_BYTES);
    const foreign = await seedInventoryReport(store, profile, 'foreign-cursor', 1); const item = await store.db.collection('inventoryReportItems').findOne({ reportId: foreign._id }); assert.ok(item);
    assert.equal((await app.inject({ method: 'GET', headers, url: `/api/v1/inventory-reports/${inventory._id}?after=${item._id}` })).statusCode, 404);
    await store.items.updateMany({ reportId: report._id }, { $set: { description: 'x'.repeat(750 * 1024) } });
    const refused = await app.inject({ method: 'GET', headers, url: `/api/v1/reports/${report._id}` }); assert.equal(refused.statusCode, 409); assert.match(refused.body, /JSONL export/);
    let count = 0; for await (const line of new OwnerReports(store).exportLegacy(report._id)) { if (JSON.parse(line).type === 'verified-job') { count++; assert.equal(JSON.parse(line).job.description.length, 750 * 1024); } } assert.equal(count, 21);
  } finally { await app.close(); await store.close(); }
});
test('delivery status is scoped sanitized local metadata, excludes tokens/profile/text and separates file/browser receipts', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const profile = await store.createProfile({ ...profileInput(), name: 'Private profile name' }, NOW); const other = await store.createProfile(profileInput(), NOW);
    const legacy = await seedReport(store, profile, 'delivery-status'); const foreign = await seedReport(store, other, 'foreign-delivery'); const inventory = await seedInventoryReport(store, profile);
    await store.outbox.insertOne({ _id: legacy._id, reportId: legacy._id, profileId: profile._id, jobCount: 1, attempts: 5, status: 'failed', leaseToken: 'Never disclose lease', leaseUntil: null, availableAt: NOW });
    await store.db.collection<InventoryReport>('inventoryReports').updateOne({ _id: inventory._id }, { $set: { delivery: 'pending', deliveryError: 'Secret raw disk path and credential', deliveryAttempts: 2, deliveryRetryAt: NOW, browserReceiptAt: NOW } });
    for (const family of ['legacy', 'inventory']) { const result = await app.inject({ method: 'GET', headers, url: `/api/v1/profiles/${profile._id}/delivery-status?family=${family}` }); assert.equal(result.statusCode, 200); const data = result.json(); assert.equal(data.rows.length, 1); assert.equal(data.externalDeliveryConfigured, false); assert.equal(data.rows[0].canRetry, true); assert.equal(data.rows[0].receiptAt, null); assert.doesNotMatch(result.body, /Never disclose|Secret raw|Private profile name|Build reliable|leaseToken|deliveryToken/); assert.equal(result.body.includes(foreign._id), false); }
    assert.equal((await app.inject({ method: 'GET', headers, url: `/api/v1/profiles/${profile._id}/delivery-status?family=inventory` })).json().rows[0].browserReceiptAt, NOW);
  } finally { await app.close(); await store.close(); }
});
test('confirmed revision-fenced legacy retry rejects stale/concurrent approvals and cannot rebuild reports or retry successful/active sinks', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const profile = await store.createProfile(profileInput(), NOW); await store.importFixture(profile._id, fixture()); await store.enqueue(profile._id, 'delivery-failure', NOW);
    await new MonitoringWorker(store, { clock: () => NOW, deliver: async () => { throw Error('Synthetic sink failure'); } }).tick();
    const report = await store.reports.findOne(); assert.ok(report); await store.outbox.updateOne({ _id: report._id }, { $set: { attempts: 5, status: 'failed' } });
    const payload = { family: 'legacy', reportId: report._id, expectedAttempts: 5, expectedRecoveryRevision: 0, confirmed: true };
    const replies = await Promise.all([1, 2].map(() => app.inject({ method: 'POST', headers, url: `/api/v1/profiles/${profile._id}/delivery-retry`, payload }))); assert.deepEqual(replies.map(row => row.statusCode).sort(), [200, 409]);
    assert.equal((await store.outbox.findOne())?.recoveryRevision, 1); assert.equal((await store.outbox.findOne())?.attempts, 0); assert.equal(await store.reports.countDocuments(), 1); assert.equal(await store.deliveries.countDocuments(), 0);
    await new MonitoringWorker(store, { clock: () => NOW }).tick(); assert.equal(await store.deliveries.countDocuments(), 1); assert.equal((await store.outbox.findOne())?.status, 'sent'); assert.equal(await store.reports.countDocuments(), 1); assert.equal(await store.items.countDocuments(), 1);
    assert.equal((await app.inject({ method: 'POST', headers, url: `/api/v1/profiles/${profile._id}/delivery-retry`, payload: { ...payload, expectedAttempts: 1, expectedRecoveryRevision: 1 } })).statusCode, 409);
    await store.outbox.updateOne({ _id: report._id }, { $set: { attempts: 5, status: 'failed' } }); assert.equal((await app.inject({ method: 'POST', headers, url: `/api/v1/profiles/${profile._id}/delivery-retry`, payload })).statusCode, 409);
    assert.equal((await app.inject({ method: 'POST', headers, url: `/api/v1/profiles/${profile._id}/delivery-retry`, payload: { ...payload, expectedRecoveryRevision: 1 } })).statusCode, 200);
  } finally { await app.close(); await store.close(); }
});
test('inventory early retry preserves attempt history, waits for explicit worker and fences active/file-ready/building reports', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW); const directory = await mkdtemp(path.join(tmpdir(), 'job-monitor-operations-delivery-'));
  try {
    const profile = await store.createProfile(profileInput(), NOW); const report = await seedInventoryReport(store, profile); const reports = new InventoryReports(store, () => NOW);
    await reports.reports.updateOne({ _id: report._id }, { $set: { deliveryError: 'Synthetic write failure', deliveryAttempts: 3, deliveryRetryAt: '2099-01-01T00:00:00.000Z' } });
    const payload = { family: 'inventory', reportId: report._id, expectedAttempts: 3, expectedRecoveryRevision: 0, confirmed: true };
    assert.equal((await app.inject({ method: 'POST', headers, url: `/api/v1/profiles/${profile._id}/delivery-retry`, payload })).statusCode, 200); assert.equal((await reports.reports.findOne())?.deliveryAttempts, 3); assert.equal((await reports.reports.findOne())?.file, undefined);
    assert.equal((await app.inject({ method: 'POST', headers, url: `/api/v1/profiles/${profile._id}/delivery-retry`, payload })).statusCode, 409);
    assert.equal(await reports.deliver(directory), true); const saved = await reports.reports.findOne(); assert.ok(saved?.file); assert.equal(saved.deliveryAttempts, 4); assert.match(await readFile(path.join(directory, saved.file.name), 'utf8'), /Synthetic inventory report/);
    assert.equal((await app.inject({ method: 'POST', headers, url: `/api/v1/profiles/${profile._id}/delivery-retry`, payload: { ...payload, expectedAttempts: 4, expectedRecoveryRevision: 1 } })).statusCode, 409);
    await reports.reports.updateOne({ _id: report._id }, { $set: { delivery: 'pending', deliveryError: 'Failed', deliveryUntil: '2099-01-01T00:00:00.000Z' } });
    assert.equal((await new DeliveryOperations(store, () => NOW).page(profile._id, 'inventory')).rows[0]?.canRetry, false);
    await assert.rejects(new DeliveryOperations(store, () => NOW).retry(profile._id, { ...payload, family: 'inventory', expectedAttempts: 4, expectedRecoveryRevision: 1, confirmed: true }), /changed|retryable/);
  } finally { await app.close(); await store.close(); await rm(directory, { recursive: true, force: true }); }
});
test('report operations keep owner Host/origin/auth protection and reject extra/query/forged confirmation and cross-profile retries', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const profile = await store.createProfile(profileInput(), NOW); const other = await store.createProfile(profileInput(), NOW); const report = await seedReport(store, other, 'foreign-retry', 0, 0);
    const base = `/api/v1/profiles/${profile._id}`; const payload = { family: 'legacy', reportId: report._id, expectedAttempts: 5, expectedRecoveryRevision: 0, confirmed: true };
    for (const url of [`${base}/reports`, `${base}/inventory-report-history`, `${base}/delivery-status?family=legacy`, `/api/v1/reports/${report._id}/export`]) {
      assert.equal((await app.inject({ method: 'GET', url, headers: { host: headers.host } })).statusCode, 401);
      assert.equal((await app.inject({ method: 'GET', url, headers: { ...headers, host: 'evil.example' } })).statusCode, 403);
      assert.equal((await app.inject({ method: 'GET', url, headers: { ...headers, origin: 'https://evil.example' } })).statusCode, 403);
    }
    for (const url of [`${base}/reports?surprise=1`, `${base}/reports?before=../bad`, `${base}/delivery-status`, `${base}/delivery-status?family=email`, `/api/v1/reports/${report._id}?after=bad.dot`, `/api/v1/reports/${report._id}/export?path=secret`]) assert.equal((await app.inject({ method: 'GET', url, headers })).statusCode, 400);
    for (const body of [{ ...payload, confirmed: false }, { ...payload, expectedAttempts: '5' }, { ...payload, surprise: true }, { ...payload, expectedRecoveryRevision: -1 }]) assert.equal((await app.inject({ method: 'POST', headers, url: `${base}/delivery-retry`, payload: body })).statusCode, 400);
    assert.equal((await app.inject({ method: 'POST', headers, url: `${base}/delivery-retry`, payload })).statusCode, 404); assert.equal(await store.outbox.countDocuments(), 0);
  } finally { await app.close(); await store.close(); }
});

test('local record receipt and completion fence expired/replaced leases, null tokens and old recovery generations', async () => {
  const store = await testStore();
  try {
    const profile = await store.createProfile(profileInput(), NOW); const report = await seedReport(store, profile, 'lease-fence', 0, 0);
    await store.outbox.insertOne({ _id: report._id, reportId: report._id, profileId: profile._id, jobCount: 0, attempts: 0, status: 'pending', availableAt: NOW, leaseToken: null, leaseUntil: null });
    const stale = await store.claimDelivery(NOW); assert.ok(stale); const later = '2026-10-25T22:02:00.000Z';
    await assert.rejects(store.recordDelivery(stale, later), /lease/); await store.finishDelivery(stale, later, true); assert.equal((await store.outbox.findOne())?.status, 'sending'); assert.equal(await store.deliveries.countDocuments(), 0);
    const current = await store.claimDelivery(later); assert.ok(current); await assert.rejects(store.recordDelivery(stale, NOW), /lease/); await store.finishDelivery(stale, NOW, true); assert.equal((await store.outbox.findOne())?.leaseToken, current.leaseToken);
    await assert.rejects(store.recordDelivery({ ...current, leaseToken: null }, later), /lease/); await store.recordDelivery(current, later); await store.finishDelivery(current, later, true); assert.equal(await store.deliveries.countDocuments(), 1);
    await store.outbox.updateOne({ _id: report._id }, { $set: { status: 'failed', attempts: 5 } }); await new DeliveryOperations(store, () => later).retry(profile._id, { family: 'legacy', reportId: report._id, expectedAttempts: 5, expectedRecoveryRevision: 0, confirmed: true });
    await assert.rejects(store.recordDelivery(current, later), /lease/); await store.finishDelivery(current, later, true); assert.equal((await store.outbox.findOne())?.status, 'pending'); assert.equal(await store.deliveries.countDocuments(), 1);
  } finally { await store.close(); }
});
test('offline restore advances delivery recovery generations and requires fresh explicit retry without changing backup-v1 collections', async () => {
  const store = await testStore(); const key = randomBytes(32);
  try {
    const profile = await store.createProfile(profileInput(), NOW); const report = await seedReport(store, profile, 'recovered-retry', 0, 0); const inventory = await seedInventoryReport(store, profile, 'recovered-inventory', 0);
    await store.outbox.insertOne({ _id: report._id, reportId: report._id, profileId: profile._id, jobCount: 0, attempts: 5, status: 'failed', availableAt: NOW, leaseToken: null, leaseUntil: null, recoveryRevision: 4 });
    await new InventoryReports(store).reports.updateOne({ _id: inventory._id }, { $set: { deliveryRecoveryRevision: 8, deliveryError: 'Past failure' } });
    const bytes = await createBackup(store, key, TOKEN, NOW); for (const name of BACKUP_COLLECTIONS) await store.db.collection(name).deleteMany({}); await restoreBackup(store, bytes, key, TOKEN, true, NOW);
    const delivery = new DeliveryOperations(store, () => NOW); await assert.rejects(delivery.retry(profile._id, { family: 'legacy', reportId: report._id, expectedAttempts: 5, expectedRecoveryRevision: 4, confirmed: true }), /changed/);
    assert.equal((await store.outbox.findOne())?.recoveryRevision, 5); assert.equal((await new InventoryReports(store).reports.findOne())?.deliveryRecoveryRevision, 9); assert.equal((await new InventoryReports(store).reports.findOne())?.deliveryError, undefined);
    assert.equal(await store.claimDelivery(NOW), null); await delivery.retry(profile._id, { family: 'legacy', reportId: report._id, expectedAttempts: 5, expectedRecoveryRevision: 5, confirmed: true }); assert.ok(await store.claimDelivery(NOW)); assert.equal((await store.profile(profile._id)).schedule.enabled, false);
  } finally { key.fill(0); await store.close(); }
});