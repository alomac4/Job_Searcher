import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { InventoryService } from '../../packages/research/src/inventory.js';
import { InventoryReports } from '../../packages/research/src/inventory-reports.js';
import { NOW, testStore } from '../helpers.js';
import { inventoryInput, options, posting, response, resolvePublic } from '../inventory-fixture.js';

test('inventory traverses beyond a bounded batch, survives service restart, collects nonmatches first, then delivers full deduplicated reports', async () => {
  const store = await testStore(); let time = Date.parse(NOW); const clock = () => new Date(time).toISOString();
  const directory = await mkdtemp(path.join(tmpdir(), 'job-monitor-inventory-'));
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, clock);
    const run = await inventory.authorize(profile._id, options({ intervalMinutes: 5 }));
    assert.equal((await inventory.authorize(profile._id, options({ intervalMinutes: 5 })))._id, run._id);
    await assert.rejects(inventory.authorize(profile._id, options({ intervalMinutes: 5, maxRequests: 2 })), /Request key/);
    let requests = 0;
    const hooks = { resolve: resolvePublic, dispatch: async (url: URL) => {
      requests++; const detail = /J-(\d+)/.exec(url.pathname);
      if (detail) return response(posting(Number(detail[1])));
      const n = Number(url.searchParams.get('page') ?? 0);
      return response(`<a href="/careers/jobs/J-${n}">Job</a>${n < 11 ? `<a rel="next" href="/careers?page=${n + 1}">Next</a>` : ''}`);
    } };
    await inventory.tick(hooks); assert.equal(requests, 8); assert.equal((await inventory.get(run._id)).status, 'in-progress');
    assert.equal(await new InventoryReports(store, clock).reports.countDocuments(), 0);
    assert.ok((await inventory.page(run._id)).jobs.every(job => job.match === null));
    for (let i = 0; i < 10 && (await inventory.get(run._id)).status !== 'complete-observed'; i++) { time += 6000; await new InventoryService(store, clock).tick(hooks); }
    const done = await inventory.get(run._id); assert.equal(done.status, 'complete-observed'); assert.equal(done.uniqueJobs, 12); assert.equal(requests, 24);
    const all = await inventory.page(run._id); assert.equal(all.jobs.length, 12); assert.equal(all.jobs.filter(job => job.match?.status === 'not-matching').length, 6);
    const reports = new InventoryReports(store, clock); const report = await reports.reports.findOne(); assert.equal(report?.newJobCount, 6); assert.equal(report?.needsReviewCount, 0);
    assert.equal(await reports.items.countDocuments(), 6); assert.equal(await reports.deliver(directory), true); assert.equal(await reports.deliver(directory), false);
    const saved = await reports.reports.findOne(); assert.ok(saved?.file); const bytes = await readFile(path.join(directory, saved.file.name));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), saved.file.sha256); assert.equal(saved.file.bytes, bytes.length);
    const lines = bytes.toString().trim().split('\n').map(line => JSON.parse(line)); assert.equal(lines.length, 7);
    assert.match(lines[1].listing.description, /Complete closing notice/); assert.equal(lines[1].analysis.skills.some((skill: { skill: string }) => skill.skill === 'TypeScript'), true);
    assert.match(lines[1].freshness, /unknown/i); assert.equal(lines[1].listing.postedAt, undefined);
    assert.equal((await readdir(directory)).length, 1);
    time += 300_001;
    for (let i = 0; i < 10; i++) { await new InventoryService(store, clock).tick(hooks); time += 6000; if ((await inventory.get(run._id)).status === 'complete-observed') break; }
    assert.equal((await inventory.get(run._id)).cycle, 2); assert.equal(await reports.items.countDocuments(), 6);
    assert.equal((await reports.reports.findOne({ cycle: 2 }))?.newJobCount, 0);
  } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
});

test('inventory total budget pauses without losing pagination or pretending complete; consent and concurrent worker lease are enforced', async () => {
  const store = await testStore(); let time = Date.parse(NOW); const clock = () => new Date(time).toISOString();
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, clock);
    await assert.rejects(inventory.authorize(profile._id, options({ consent: false })));
    const run = await inventory.authorize(profile._id, options({ maxRequests: 1 })); let requests = 0;
    let release!: () => void; const wait = new Promise<void>(resolve => { release = resolve; }); let reached!: () => void; const started = new Promise<void>(resolve => { reached = resolve; });
    const first = inventory.tick({ resolve: resolvePublic, dispatch: async () => { requests++; reached(); await wait; return response('<a rel="next" href="/careers?page=2">Next</a>'); } });
    await started; assert.equal(await new InventoryService(store, clock).tick(), false); release(); await first;
    assert.equal(requests, 1); assert.equal((await inventory.get(run._id)).status, 'paused'); assert.equal((await inventory.get(run._id)).remainingUrls, 1);
    time += 6000; assert.equal(await inventory.tick(), false); await assert.rejects(inventory.control(run._id, 'resume'), /budget/);
    assert.equal(await store.db.collection('inventoryReports').countDocuments(), 0);
    await inventory.control(run._id, 'cancel'); assert.equal((await inventory.get(run._id)).status, 'cancelled');
  } finally { await store.close(); }
});

test('failed detail retries survive restart and explicit retry recovers blocked description without silently discarding inventory', async () => {
  const store = await testStore(); let time = Date.parse(NOW); const clock = () => new Date(time).toISOString();
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, clock); const run = await inventory.authorize(profile._id, options()); let fail = true;
    const hooks = { resolve: resolvePublic, backoff: async () => {}, dispatch: async (url: URL) => {
      if (url.pathname === '/careers') return response('<a href="/careers/jobs/J-2">Job</a>');
      return fail ? { ...response('unavailable'), status: 403 } : response(posting(2));
    } };
    for (let i = 0; i < 3; i++) { await new InventoryService(store, clock).tick(hooks); time += 31_000; }
    assert.equal((await inventory.get(run._id)).status, 'blocked'); assert.equal((await inventory.issues(run._id)).length, 1);
    fail = false; await inventory.control(run._id, 'retry'); await inventory.tick(hooks);
    assert.equal((await inventory.get(run._id)).status, 'complete-observed'); assert.equal(await inventory.jobs.countDocuments(), 1);
  } finally { await store.close(); }
});

test('unapproved ATS links block honest coverage; explicit tenant delegation enables full public JSON without credentials', async () => {
  const store = await testStore(); let time = Date.parse(NOW); const clock = () => new Date(time).toISOString();
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, clock);
    const dispatched: string[] = []; const hooks = { resolve: resolvePublic, dispatch: async (url: URL) => {
      dispatched.push(url.href);
      if (url.origin === 'https://acme.example.com') return response('<a href="https://job-boards.greenhouse.io/acme">All open positions</a>');
      return response(JSON.stringify({ jobs: [{ id: 123, title: 'Software Engineer', content: '&lt;p&gt;Full TypeScript SQL qualifications.&lt;/p&gt;', absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/123', location: { name: 'Chicago' } }], meta: { total: 1 } }), 'application/json');
    } };
    const blocked = await inventory.authorize(profile._id, options()); await inventory.tick(hooks); assert.equal((await inventory.get(blocked._id)).status, 'blocked');
    assert.equal(dispatched.length, 1); await inventory.control(blocked._id, 'cancel');
    const allowed = await inventory.authorize(profile._id, options({ requestKey: 'delegated', delegated: [{ origin: 'https://boards-api.greenhouse.io', path: '/v1/boards/acme/jobs', evidence: 'Official careers link fixture' }] }));
    time += 6000; await inventory.tick(hooks); assert.equal((await inventory.get(allowed._id)).status, 'complete-observed');
    assert.equal(dispatched.filter(url => url.includes('boards-api.greenhouse.io')).length, 1);
    assert.equal((await new InventoryReports(store).reports.findOne())?.needsReviewCount, 1);
    assert.ok(dispatched.every(url => !url.includes('/apply') && !url.includes('login')));
  } finally { await store.close(); }
});