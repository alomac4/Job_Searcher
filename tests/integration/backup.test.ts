import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BSON, type Document } from 'mongodb';
import { BACKUP_COLLECTIONS, createBackup, decodeBackup, inspectBackup, restoreBackup } from '../../packages/storage/src/backup.js';
import { Store } from '../../packages/storage/src/index.js';
import { ResumeService } from '../../packages/talent/src/resumes.js';
import { ApplicationProfiles } from '../../packages/talent/src/application-profiles.js';
import { InventoryService } from '../../packages/research/src/inventory.js';
import { InventoryReports } from '../../packages/research/src/inventory-reports.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { ResearchService } from '../../packages/research/src/index.js';
import { NOW, TOKEN, prepared, testStore } from '../helpers.js';
import { inventoryInput, options, posting, resolvePublic, response } from '../inventory-fixture.js';

test('encrypted backup restores reports, deduplication, BSON and encrypted personal data with all external work inert', { timeout: 60000 }, async () => {
  let store = await testStore(); const key = randomBytes(32);
  try {
    const profile = await prepared(store); await store.enqueue(profile._id, 'backup-completed', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    await store.updateSchedule(profile._id, { enabled: true, intervalMinutes: 60 }, NOW); const queued = await store.enqueue(profile._id, 'backup-pending', NOW);
    const resumeService = new ResumeService(store, TOKEN); const first = await resumeService.save(profile._id, { text: 'Synthetic private resume first', confirmedSkills: ['TypeScript'], useForMatching: true }, null, NOW);
    const resume = await resumeService.save(profile._id, { text: 'Synthetic private resume second', confirmedSkills: ['TypeScript'], useForMatching: false }, first.revision, NOW);
    const contacts = await new ApplicationProfiles(store, TOKEN).save(profile._id, { firstName: 'Synthetic Private Owner', email: 'private@example.com' }, true, null, NOW);
    const inventoryProfile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, () => NOW); const run = await inventory.authorize(inventoryProfile._id, options());
    await inventory.tick({ resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers' })) });
    const reports = new InventoryReports(store, () => NOW); const inventoryReport = await reports.reports.findOne(); assert.ok(inventoryReport);
    await reports.reports.updateOne({ _id: inventoryReport._id }, { $set: { delivery: 'file-ready', browserReceiptAt: NOW, file: { name: 'historical.jsonl', bytes: 123, sha256: 'a'.repeat(64), createdAt: NOW } } });
    const research = new ResearchService(store); const project = await research.create(profile._id, { regions: [{ name: 'Synthetic backup area', kind: 'radius', center: [-87.63, 41.88], radiusKm: 2 }], exclusions: [], remoteCountry: 'US', confirmed: true, provenance: 'Synthetic backup' }, NOW);
    await research.projects.updateOne({ _id: project._id }, { $set: { status: 'running', leaseToken: 'old-worker-token', leaseUntil: '2099-01-01T00:00:00.000Z' } });
    await store.db.collection<Document & { _id: string }>('researchCache').insertOne({ _id: 'bson-fixture', at: new Date(NOW), binary: Buffer.from('synthetic bytes') });
    await store.db.collection<Document & { _id: string }>('employerPilots').insertOne({ _id: 'interrupted', profileId: profile._id, status: 'running', requests: [{ url: 'synthetic-only', attempt: 1 }] });
    await store.db.collection<Document & { _id: string }>('employerPilotLocks').insertOne({ _id: 'public-employer-pilot', pilotId: 'interrupted', startedAt: NOW });
    const bytes = await createBackup(store, key, TOKEN, NOW); const inspection = inspectBackup(bytes, key);
    assert.equal(inspection.counts.profiles, 2); assert.equal(bytes.includes(Buffer.from('private@example.com')), false); assert.equal(bytes.includes(Buffer.from(TOKEN)), false);
    assert.equal((await store.profile(profile._id)).schedule.enabled, true); assert.equal((await inventory.get(run._id)).status, 'complete-observed');
    await assert.rejects(restoreBackup(store, bytes, key, TOKEN, true), /not empty/);
    for (const name of BACKUP_COLLECTIONS) await store.db.collection(name).deleteMany({});
    await assert.rejects(restoreBackup(store, bytes, key, `${TOKEN}-wrong`, true), /original owner token/);
    await assert.rejects(restoreBackup(store, bytes, key, TOKEN, false), /confirm/);
    const result = await restoreBackup(store, bytes, key, TOKEN, true, NOW); assert.equal(result.employerRequestsPerformed, 0); assert.ok(result.restoredDocuments > 10);
    await store.close(); store = await Store.connect(process.env.TEST_MONGO_URI!, 'job_monitor_tests');
    assert.deepEqual(await new ResumeService(store, TOKEN).read(profile._id), resume); assert.equal((await new ResumeService(store, TOKEN).readRevision(profile._id, first.revision)).resume.text, first.resume.text);
    assert.deepEqual(await new ApplicationProfiles(store, TOKEN).read(profile._id), contacts);
    assert.equal((await store.profile(profile._id)).schedule.enabled, false); assert.equal((await store.profile(profile._id)).nextRunAt, null);
    assert.equal((await store.runs.findOne({ _id: queued._id }))?.status, 'cancelled'); assert.equal(await store.runs.countDocuments({ active: true }), 0);
    assert.equal((await new InventoryService(store).get(run._id)).status, 'paused'); assert.equal(await new InventoryService(store, () => NOW).tick({ dispatch: async () => { throw new Error('Must not request employer'); } }), false);
    assert.equal((await new ResearchService(store).project(project._id)).status, 'paused'); assert.equal((await store.db.collection('employerPilots').findOne({ _id: 'interrupted' as never }))?.status, 'failed');
    assert.equal(await store.claimDelivery(NOW), null); assert.equal(await store.scheduleDue('2099-01-01T00:00:00.000Z'), 0);
    const recoveredReport = await new InventoryReports(store).reports.findOne(); assert.equal(recoveredReport?.delivery, 'pending'); assert.equal(recoveredReport?.file, undefined); assert.equal(recoveredReport?.browserReceiptAt, undefined);
    const bson = await store.db.collection('researchCache').findOne({ _id: 'bson-fixture' as never }); assert.ok(bson?.at instanceof Date); assert.ok(bson?.binary instanceof BSON.Binary);
    await store.enqueue(profile._id, 'explicit-offline-after-restore', NOW); const next = await store.claim(NOW); assert.ok(next); await store.commit(next, NOW);
    assert.equal(await store.items.countDocuments(), 1); assert.equal((await store.reports.findOne({ runId: next._id }))?.newJobCount, 0);
  } finally { key.fill(0); await store.close(); }
});

test('backup snapshots remain consistent across later writes and reject unknown collections without silent omissions', async () => {
  const store = await testStore(); const key = randomBytes(32);
  try {
    const p = await prepared(store); const original = store.db.collection.bind(store.db); let mutated = false;
    store.db.collection = ((...args: Parameters<typeof original>) => {
      const collection = original(...args);
      if (args[0] === 'fixtures') {
        const find = collection.find.bind(collection);
        collection.find = ((...findArgs: Parameters<typeof find>) => {
          const cursor = find(...findArgs); const iterate = cursor[Symbol.asyncIterator].bind(cursor);
          cursor[Symbol.asyncIterator] = async function* () {
            if (!mutated) {
              mutated = true; await store.profiles.updateOne({ _id: p._id }, { $set: { name: 'Changed after snapshot' } });
              await store.fixtures.updateOne({ _id: p._id }, { $set: { fixture: { kind: 'synthetic-employer-direct', batches: [{ sourceId: 'acme', status: 'blocked', listings: [], reason: 'Changed after snapshot' }] } } });
            }
            yield* iterate();
          };
          return cursor;
        }) as typeof find;
      }
      return collection;
    }) as typeof original;
    const bytes = await createBackup(store, key, TOKEN, NOW); store.db.collection = original;
    assert.equal(mutated, true); const decoded = decodeBackup(bytes, key);
    assert.equal(decoded.collections.profiles[0]!.name, p.name); assert.equal((await store.profile(p._id)).name, 'Changed after snapshot');
    assert.equal(decoded.collections.fixtures[0]!.fixture.batches[0].status, 'complete'); assert.equal((await store.fixtures.findOne({ _id: p._id }))?.fixture.batches[0]?.status, 'blocked');
    await store.db.collection('unknownRecoveryFixture').insertOne({ marker: true });
    try { await assert.rejects(createBackup(store, key, TOKEN), /Unknown database collection/); } finally { await store.db.collection('unknownRecoveryFixture').drop(); }
  } finally { await store.close(); }
});

test('backup refuses unreadable personal data rather than binding an incorrect current token into the archive', async () => {
  const store = await testStore(); const key = randomBytes(32);
  try {
    const p = await prepared(store); await new ApplicationProfiles(store, TOKEN).save(p._id, { firstName: 'Original encrypted owner' }, true, null, NOW);
    await assert.rejects(createBackup(store, key, `${TOKEN}-wrong`, NOW), /Personal data is unreadable/);
    assert.equal((await new ApplicationProfiles(store, TOKEN).read(p._id)).fields?.firstName, 'Original encrypted owner');
  } finally { await store.close(); }
});

test('restore transaction rolls back every collection when insertion fails late in recovery', async () => {
  const store = await testStore(); const key = randomBytes(32);
  try {
    const p = await prepared(store); await store.enqueue(p._id, 'unique', NOW); const bytes = await createBackup(store, key, TOKEN, NOW);
    for (const name of BACKUP_COLLECTIONS) await store.db.collection(name).deleteMany({});
    // Inject a late insert failure without modifying the authenticated archive.
    const original = store.db.collection.bind(store.db);
    store.db.collection = ((...args: Parameters<typeof original>) => { const collection = original(...args);
      if (args[0] === 'runs') collection.insertMany = async () => { throw new Error('synthetic recovery failure'); };
      return collection;
    }) as typeof original;
    await assert.rejects(restoreBackup(store, bytes, key, TOKEN, true), /synthetic recovery failure/); store.db.collection = original;
    for (const name of BACKUP_COLLECTIONS) assert.equal(await store.db.collection(name).countDocuments(), 0);
  } finally { await store.close(); }
});

test('offline backup CLI creates, inspects, refuses overwrite/nonempty targets and restores a synthetic archive without exposing secrets', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'job-monitor-backup-cli-')); const store = await testStore();
  const keyFile = path.join(directory, 'backup.key'); const archiveFile = path.join(directory, 'archive.jmb');
  const invoke = (...args: string[]) => spawnSync(process.execPath, [path.resolve('scripts/backup.mjs'), ...args], { encoding: 'utf8', timeout: 15000,
    env: { ...process.env, JOB_MONITOR_TOKEN: TOKEN, MONGO_URI: 'mongodb://127.0.0.1:1/never-production', MONGO_DB: 'job_monitor_tests' } });
  try {
    const p = await prepared(store);
    const generated = invoke('keygen', '--key', keyFile); assert.equal(generated.status, 0, generated.stderr);
    const again = invoke('keygen', '--key', keyFile); assert.equal(again.status, 1);
    const create = ['create', '--key', keyFile, '--file', archiveFile, '--target', 'job_monitor_tests', '--confirm-offline'];
    assert.equal(invoke(...create.slice(0, -1)).status, 1); const created = invoke(...create); assert.equal(created.status, 0, created.stderr);
    const original = await readFile(archiveFile); assert.equal(invoke(...create).status, 1); assert.deepEqual(await readFile(archiveFile), original);
    const inspected = invoke('inspect', '--key', keyFile, '--file', archiveFile); assert.equal(inspected.status, 0); assert.equal(JSON.parse(inspected.stdout).counts.profiles, 1);
    const restore = ['restore', '--key', keyFile, '--file', archiveFile, '--target', 'job_monitor_tests', '--confirm-empty-offline-target'];
    assert.equal(invoke(...restore).status, 1); assert.equal((await store.profile(p._id)).name, p.name);
    for (const name of BACKUP_COLLECTIONS) await store.db.collection(name).deleteMany({});
    const restored = invoke(...restore); assert.equal(restored.status, 0, restored.stderr); assert.equal(JSON.parse(restored.stdout).employerRequestsPerformed, 0);
    assert.equal((await store.profile(p._id)).schedule.enabled, false);
    const keyHex = (await readFile(keyFile)).toString('hex');
    for (const result of [generated, again, created, inspected, restored]) {
      assert.equal(`${result.stdout}${result.stderr}`.includes(TOKEN), false); assert.equal(`${result.stdout}${result.stderr}`.includes(keyHex), false);
    }
  } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
});