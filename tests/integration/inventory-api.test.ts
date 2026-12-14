import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../../apps/server/src/app.js';
import { InventoryService } from '../../packages/research/src/inventory.js';
import { InventoryReports } from '../../packages/research/src/inventory-reports.js';
import { NOW, TOKEN, testStore } from '../helpers.js';
import { inventoryInput, options, posting, response, resolvePublic } from '../inventory-fixture.js';
import { amazonInput, amazonPage } from '../amazon-fixture.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ResumeService } from '../../packages/talent/src/resumes.js';

test('inventory API is owner-only, rejects extra/unsafe authorizations, streams full export and records explicit browser receipt', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW); const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` };
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const endpoint = `/api/v1/profiles/${profile._id}/inventory`;
    assert.equal((await app.inject({ method: 'GET', url: endpoint, headers: { host: headers.host } })).statusCode, 401);
    for (const payload of [{ ...options(), consent: false }, { ...options(), surprise: true }, { ...options(), maxRequests: 0 },
      { ...options(), delegated: [{ origin: 'https://boards-api.greenhouse.io', path: '/', evidence: 'too broad' }] }]) {
      assert.equal((await app.inject({ method: 'POST', url: endpoint, headers, payload })).statusCode, 400);
    }
    const created = await app.inject({ method: 'POST', url: endpoint, headers, payload: options() }); assert.equal(created.statusCode, 202); const run = created.json();
    assert.equal((await app.inject({ method: 'POST', url: endpoint, headers, payload: options() })).json()._id, run._id);
    assert.equal((await app.inject({ method: 'POST', url: endpoint, headers, payload: options({ maxRequests: 10 }) })).statusCode, 409);
    const service = new InventoryService(store, () => NOW);
    await service.tick({ resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers' })) });
    const report = await new InventoryReports(store).reports.findOne(); assert.ok(report);
    const exported = await app.inject({ method: 'GET', url: `/api/v1/inventory-reports/${report._id}/export`, headers }); assert.equal(exported.statusCode, 200);
    assert.match(String(exported.headers['content-type']), /ndjson/); const lines = exported.body.trim().split('\n').map(line => JSON.parse(line)); assert.equal(lines.length, 2);
    assert.equal(lines[1].listing.employerJobId, 'J-2'); assert.match(lines[1].listing.description, /Complete closing notice/); assert.match(lines[1].fetchedEvidence.sha256, /^[a-f0-9]{64}$/);
    assert.equal(lines[1].analysis.suggestions.some((entry: { action: string }) => /genuinely/.test(entry.action)), true);
    assert.equal((await app.inject({ method: 'GET', url: `/api/v1/inventory-reports/${report._id}?after=unsafe`, headers })).statusCode, 400);
    assert.equal((await app.inject({ method: 'POST', url: `/api/v1/inventory-reports/${report._id}/receipt`, headers, payload: {} })).json().received, true);
    assert.equal((await app.inject({ method: 'GET', url: endpoint, headers })).json().reports.length, 1);
    assert.equal((await app.inject({ method: 'GET', url: `/api/v1/inventory/${run._id}`, headers })).json().jobs[0].match.status, 'matching');
  } finally { await app.close(); await store.close(); }
});

test('unfiltered Amazon inventory reconciles public total, resumes above 80 records and blocks overlapping/missing counts', async () => {
  const store = await testStore(); let time = Date.parse(NOW); const clock = () => new Date(time).toISOString();
  try {
    const input = amazonInput(); input.sources[0]!.live!.entryUrl = 'https://www.amazon.jobs/en/search.json?base_query=&offset=0&result_limit=10&sort=recent';
    const profile = await store.createProfile(input, NOW); const service = new InventoryService(store, clock); const run = await service.authorize(profile._id, options({ sourceId: 'amazon' }));
    const hooks = { resolve: resolvePublic, dispatch: async (url: URL) => response(amazonPage(Number(url.searchParams.get('offset')), 125), 'application/json') };
    await service.tick(hooks); assert.equal((await service.get(run._id)).status, 'in-progress'); assert.equal((await service.get(run._id)).uniqueJobs, 80);
    time += 6000; await new InventoryService(store, clock).tick(hooks); assert.equal((await service.get(run._id)).status, 'complete-observed'); assert.equal((await service.get(run._id)).uniqueJobs, 125);
    const first = await service.page(run._id); assert.equal(first.jobs.length, 100); assert.ok(first.nextCursor); assert.equal((await service.page(run._id, first.nextCursor)).jobs.length, 25);
    await service.control(run._id, 'cancel');
    const overlap = await service.authorize(profile._id, options({ sourceId: 'amazon', requestKey: 'overlap' }));
    await service.tick({ resolve: resolvePublic, dispatch: async () => response(amazonPage(0, 15, { jobs: JSON.parse(amazonPage(0, 10)).jobs }), 'application/json') });
    const blocked = await service.get(overlap._id); assert.equal(blocked.status, 'blocked'); assert.ok(blocked.warnings.includes('unique-job-count-does-not-match-advertised-count'));
  } finally { await store.close(); }
});

test('source edits and expired lease commits cannot silently authorize changed scope or overwrite recovered job content', async () => {
  const store = await testStore(); let time = Date.parse(NOW); const clock = () => new Date(time).toISOString();
  try {
    const input = inventoryInput(); const profile = await store.createProfile(input, NOW); const service = new InventoryService(store, clock); const run = await service.authorize(profile._id, options());
    let release!: () => void; let entered!: () => void; const waiting = new Promise<void>(resolve => { release = resolve; }); const started = new Promise<void>(resolve => { entered = resolve; });
    const old = service.tick({ resolve: resolvePublic, dispatch: async () => { entered(); await waiting; return response(posting(2, { url: '/careers', description: 'Stale TypeScript content' })); } });
    await started; time += 120001;
    await new InventoryService(store, clock).tick({ resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers', description: 'Recovered TypeScript description' })) });
    release(); await old; assert.equal((await service.jobs.findOne())?.listing.description, 'Recovered TypeScript description'); assert.equal((await service.get(run._id)).status, 'complete-observed');
    await service.control(run._id, 'cancel'); const changed = await service.authorize(profile._id, options({ requestKey: 'edited' }));
    await store.updateProfile(profile._id, { ...input, sources: [{ ...input.sources[0]!, employer: 'Changed configuration' }] }, clock()); let dispatched = 0;
    await service.tick({ resolve: resolvePublic, dispatch: async () => { dispatched++; return response(''); } }); assert.equal(dispatched, 0); assert.equal((await service.get(changed._id)).status, 'blocked');
  } finally { await store.close(); }
});

test('normal worker delivers actual full file with locally confirmed resume keywords; unknown location/date stay visible for review', async () => {
  const store = await testStore(); const directory = await mkdtemp(path.join(tmpdir(), 'job-monitor-worker-delivery-'));
  try {
    const profile = await store.createProfile(inventoryInput(), NOW);
    await new ResumeService(store, TOKEN).save(profile._id, { text: 'I built TypeScript services.', confirmedSkills: ['TypeScript'], useForMatching: true }, null, NOW);
    const inventory = new InventoryService(store, () => NOW); const run = await inventory.authorize(profile._id, options());
    const worker = new MonitoringWorker(store, { clock: () => NOW, ownerToken: TOKEN, inventoryDeliveryDirectory: directory,
      transport: { resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers', jobLocation: undefined, datePosted: '2026-10-25' })) } });
    await worker.tick(); const reports = new InventoryReports(store); const report = await reports.reports.findOne(); assert.equal(report?.delivery, 'file-ready'); assert.equal(report.needsReviewCount, 1);
    assert.equal((await inventory.get(run._id)).status, 'complete-observed'); assert.ok(report.file);
    const body = await readFile(path.join(directory, report.file.name), 'utf8'); const job = JSON.parse(body.trim().split('\n')[1]!);
    assert.equal(job.listing.country, 'Unknown'); assert.equal(job.listing.publicationObservation.precision, 'date-only'); assert.equal(job.listing.postedAt, undefined);
    assert.deepEqual(job.analysis.matched, ['TypeScript']); assert.equal(body.includes('I built TypeScript services.'), false);
    await worker.tick(); assert.equal(await reports.reports.countDocuments(), 1); assert.equal(await reports.items.countDocuments(), 1);
  } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
});

test('advertised counts survive an interrupted post-page batch so recovery cannot falsely complete mismatched inventory', async () => {
  const store = await testStore(); let time = Date.parse(NOW); const clock = () => new Date(time).toISOString();
  try {
    const input = amazonInput(); input.sources[0]!.live!.entryUrl = 'https://www.amazon.jobs/en/search.json?base_query=&offset=0&result_limit=10&sort=recent';
    const profile = await store.createProfile(input, NOW); const service = new InventoryService(store, clock);
    const run = await service.authorize(profile._id, options({ sourceId: 'amazon' }));
    const collection = service.runs; const original = collection.updateOne.bind(collection);
    let interrupted = false;
    collection.updateOne = ((...args: Parameters<typeof collection.updateOne>) => {
      const update = args[1] as { $set?: Record<string, unknown> };
      if (!interrupted && update.$set?.leaseToken === null) { interrupted = true; return Promise.reject(new Error('synthetic process interruption before final summary')); }
      return original(...args);
    }) as typeof collection.updateOne;
    await assert.rejects(service.tick({ resolve: resolvePublic, dispatch: async () => response(amazonPage(0, 15, { jobs: JSON.parse(amazonPage(0, 10)).jobs }), 'application/json') }), /interruption/);
    collection.updateOne = original;
    assert.equal((await service.get(run._id)).expectedCount, 15); time += 120001;
    await new InventoryService(store, clock).tick();
    const recovered = await service.get(run._id); assert.equal(recovered.status, 'blocked'); assert.ok(recovered.warnings.includes('unique-job-count-does-not-match-advertised-count'));
    assert.equal(await new InventoryReports(store).reports.countDocuments(), 0);
  } finally { await store.close(); }
});