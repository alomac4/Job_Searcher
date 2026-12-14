import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { NOW, profileInput, testStore, TOKEN } from '../helpers.js';
import { seedCollectedInventory, seedObservations } from '../client-lifecycle-fixture.js';
import { inventoryInput } from '../inventory-fixture.js';

test('collection title search traverses all matches beyond 200 records, treats regex literally and rejects invalid/foreign anchors', async () => {
  const store = await testStore(); const profile = await store.createProfile(inventoryInput(), NOW); const other = await store.createProfile(profileInput(), NOW);
  const observations = await seedObservations(store, profile, 260); const foreign = await seedObservations(store, other, 1); const { service, run, rows } = await seedCollectedInventory(store, profile, 260);
  const title = 'C++ [remote] (.*)'; const selected = observations.slice(201); const inventorySelected = rows.slice(121);
  await store.observations.updateMany({ _id: { $in: selected.map(row => row._id) } }, { $set: { 'listing.title': title } });
  await service.jobs.updateMany({ _id: { $in: inventorySelected.map(row => row._id) } }, { $set: { 'listing.title': title } });
  const app = await buildApp(store, TOKEN, () => NOW); const headers = { authorization: `Bearer ${TOKEN}` };
  try {
    for (const [url, property, ids, direction] of [[`/profiles/${profile._id}/observation-history`, 'observations', selected.map(row => row._id), 'before'], [`/inventory/${run._id}`, 'jobs', inventorySelected.map(row => row._id), 'after']] as const) {
      const found: string[] = []; let cursor = '';
      do {
        const result = await app.inject({ url: `/api/v1${url}?title=${encodeURIComponent(title)}${cursor ? `&${direction}=${cursor}` : ''}`, headers }); assert.equal(result.statusCode, 200, result.body);
        const page = result.json(); assert.equal(page.query, title); found.push(...page[property].map((row: { _id: string }) => row._id)); cursor = page.nextCursor ?? '';
      } while (cursor);
      assert.deepEqual(found, ids);
      for (const query of ['title=a&title=b', 'title=' + 'a'.repeat(101), 'title=%00', 'title=%0A', 'unknown=true']) assert.equal((await app.inject({ url: `/api/v1${url}?${query}`, headers })).statusCode, 400);
      assert.equal((await app.inject({ url: `/api/v1${url}?title=${encodeURIComponent(title)}&${direction}=${direction === 'before' ? observations[0]!._id : rows[0]!._id}`, headers })).statusCode, 404);
    }
    assert.equal((await app.inject({ url: `/api/v1/profiles/${profile._id}/observation-history?before=${foreign[0]!._id}`, headers })).statusCode, 404);
    assert.equal((await app.inject({ url: `/api/v1/inventory/${run._id}?title=remote` })).statusCode, 401);
    assert.equal((await store.profile(profile._id)).schedule.enabled, false); assert.equal(await store.reports.countDocuments(), 0);
  } finally { await app.close(); await store.close(); }
});

test('collected export includes all whole jobs, nonmatches, old cycles and oversized descriptions without report/receipt side effects', async () => {
  const store = await testStore(); const profile = await store.createProfile(inventoryInput(), NOW); const { service, run, rows } = await seedCollectedInventory(store, profile, 235);
  const description = '完整😀'.repeat(190000); await service.jobs.updateOne({ _id: rows[0]!._id }, { $set: { 'listing.description': description, 'listing.title': 'Unrelated position', cycle: 0 } });
  const app = await buildApp(store, TOKEN, () => NOW); const headers = { authorization: `Bearer ${TOKEN}` }; const url = `/api/v1/inventory/${run._id}/export`;
  try {
    const result = await app.inject({ url, headers }); assert.equal(result.statusCode, 200); assert.match(String(result.headers['content-type']), /application\/x-ndjson/);
    const records = result.body.trim().split('\n').map(line => JSON.parse(line)); assert.equal(records.length, 236); assert.equal(records[0].type, 'collected-inventory'); assert.match(records[0].label, /Not an atomic snapshot/);
    assert.deepEqual(records.slice(1).map(row => row.job._id), rows.map(row => row._id)); assert.equal(records[1].job.listing.description, description); assert.equal(records[1].currentlyObservedAtExportStart, false);
    for (const row of records.slice(1)) { assert.equal(row.type, 'collected-job'); assert.equal(row.job.runId, run._id); assert.equal(row.job.profileId, profile._id); }
    assert.equal((await app.inject({ url })).statusCode, 401); assert.equal((await app.inject({ url, headers: { ...headers, origin: 'https://other.example' } })).statusCode, 403);
    assert.equal((await app.inject({ url: url + '?title=Engineer', headers })).statusCode, 400); assert.equal((await app.inject({ url: '/api/v1/inventory/missing/export', headers })).statusCode, 404);
    assert.equal(await store.db.collection('inventoryReports').countDocuments(), 0); assert.equal(await store.deliveries.countDocuments(), 0); assert.equal((await service.get(run._id)).requests, 0);
  } finally { await app.close(); await store.close(); }
});

test('browser searches jobs beyond 200 in both collections and downloads unfiltered collected inventory', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(inventoryInput(), NOW); const observations = await seedObservations(store, profile, 240); const { service, rows } = await seedCollectedInventory(store, profile, 240);
  const title = 'Rare C++ [remote]'; await store.observations.updateOne({ _id: observations[230]!._id }, { $set: { 'listing.title': title } }); await service.jobs.updateOne({ _id: rows[230]!._id }, { $set: { 'listing.title': title } });
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage(); const external: string[] = []; const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message)); await page.route('**/*', route => { if (!route.request().url().startsWith(address + '/')) { external.push(route.request().url()); return route.abort(); } return route.continue(); });
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click(); await page.getByLabel('Search profile', { exact: true }).selectOption(profile._id);
    await page.getByRole('button', { name: 'Jobs', exact: true }).click(); const observed = page.getByRole('region', { name: 'Observed job navigation', exact: true });
    await observed.getByLabel('Filter observed job titles').fill(title); await observed.getByRole('button', { name: 'Search all observed job titles', exact: true }).click(); await observed.getByRole('heading', { name: title, exact: true }).waitFor(); assert.equal(await observed.locator('.job').count(), 1);
    const observedDownloading = page.waitForEvent('download'); await observed.getByRole('button', { name: 'Download all current observations JSONL', exact: true }).click(); const observedDownload = await observedDownloading; assert.equal(await observedDownload.failure(), null); const observedStream = await observedDownload.createReadStream(); assert.ok(observedStream); const observedChunks: Buffer[] = []; for await (const chunk of observedStream) observedChunks.push(Buffer.from(chunk)); assert.equal(Buffer.concat(observedChunks).toString().trim().split('\n').length, 241);
    await observed.getByLabel('Filter observed job titles').fill('unsent draft'); assert.equal(await observed.locator('.job').count(), 1);
    await observed.getByRole('button', { name: 'Clear observed title search', exact: true }).click(); await page.waitForFunction(() => document.querySelectorAll('[aria-label="Observed job navigation"] .job').length === 20);
    await page.getByRole('button', { name: 'Public inventory', exact: true }).click(); await page.getByRole('button', { name: 'View collected inventory', exact: true }).click(); const panel = page.getByRole('region', { name: 'Collected inventory', exact: true });
    await panel.getByLabel('Search collected job titles').fill(title); await panel.getByRole('button', { name: 'Search entire collected inventory', exact: true }).click(); await panel.getByRole('heading', { name: title, exact: true }).waitFor(); assert.equal(await panel.locator('.job').count(), 1);
    const downloading = page.waitForEvent('download'); await panel.getByRole('button', { name: 'Download all collected inventory JSONL', exact: true }).click(); const download = await downloading; assert.equal(await download.failure(), null);
    const stream = await download.createReadStream(); assert.ok(stream); const chunks: Buffer[] = []; for await (const chunk of stream) chunks.push(Buffer.from(chunk)); const records = Buffer.concat(chunks).toString().trim().split('\n').map(line => JSON.parse(line)); assert.equal(records.length, 241); assert.equal(records.filter(row => row.job?.listing.title === title).length, 1);
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); assert.deepEqual(external, []); assert.deepEqual(errors, []);
    assert.equal(await store.db.collection('inventoryReports').countDocuments(), 0);
    await service.jobs.updateOne({ _id: rows[0]!._id }, { $set: { 'listing.description': '界'.repeat(600000) } });
    await panel.getByRole('button', { name: 'Clear collected title search', exact: true }).click(); await page.getByRole('alert').filter({ hasText: /nothing was truncated or skipped/ }).waitFor();
    const oversizedDownload = page.waitForEvent('download'); await page.getByRole('button', { name: /^Download collected JSONL for / }).click(); const oversized = await oversizedDownload; assert.equal(await oversized.failure(), null);
    const oversizedStream = await oversized.createReadStream(); assert.ok(oversizedStream); const oversizedChunks: Buffer[] = []; for await (const chunk of oversizedStream) oversizedChunks.push(Buffer.from(chunk)); assert.equal(Buffer.concat(oversizedChunks).toString().trim().split('\n').length, 241);
  } finally { await browser.close(); await app.close(); await store.close(); }
});

test('current observation export includes whole oversized unreported jobs, excludes discovery snapshots and remains owner/profile scoped', async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const other = await store.createProfile(profileInput(), NOW); const rows = await seedObservations(store, profile, 221); await seedObservations(store, other, 2);
  const description = '界'.repeat(600000); await store.observations.updateOne({ _id: rows[0]!._id }, { $set: { 'listing.description': description, discoveryListing: { ...rows[0]!.listing, description: 'Old private discovery snapshot not current' } } });
  const app = await buildApp(store, TOKEN, () => NOW); const headers = { authorization: `Bearer ${TOKEN}` }; const url = `/api/v1/profiles/${profile._id}/observation-history/export`;
  try {
    const result = await app.inject({ url, headers }); assert.equal(result.statusCode, 200); assert.match(String(result.headers['content-type']), /application\/x-ndjson/); const records = result.body.trim().split('\n').map(line => JSON.parse(line)); assert.equal(records.length, 222);
    assert.equal(records[0].type, 'observed-jobs'); assert.match(records[0].label, /not an atomic snapshot/); assert.deepEqual(records.slice(1).map(row => row.observation._id), rows.map(row => row._id)); assert.equal(records[1].observation.listing.description, description); assert.equal(result.body.includes('Old private discovery'), false);
    assert.equal((await app.inject({ url })).statusCode, 401); assert.equal((await app.inject({ url, headers: { ...headers, origin: 'https://other.example' } })).statusCode, 403); assert.equal((await app.inject({ url: url + '?title=Engineer', headers })).statusCode, 400); assert.equal((await app.inject({ url: '/api/v1/profiles/missing/observation-history/export', headers })).statusCode, 404); assert.equal(await store.reports.countDocuments(), 0);
  } finally { await app.close(); await store.close(); }
});

test('late collection searches cannot restore hidden details and hidden collected downloads never publish partial files', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(inventoryInput(), NOW); const { run } = await seedCollectedInventory(store, profile, 4);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage(); const downloads: string[] = []; page.on('download', download => downloads.push(download.suggestedFilename()));
  let release!: () => void; let arrived!: () => void; let finished!: () => void; let gate = new Promise<void>(resolve => { release = resolve; }); let requested = new Promise<void>(resolve => { arrived = resolve; }); let done = new Promise<void>(resolve => { finished = resolve; });
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click(); await page.getByLabel('Search profile', { exact: true }).selectOption(profile._id); await page.getByRole('button', { name: 'Public inventory', exact: true }).click();
    await page.getByRole('button', { name: 'View collected inventory', exact: true }).click(); const panel = page.getByRole('region', { name: 'Collected inventory', exact: true }); await panel.waitFor();
    await page.route(`**/api/v1/inventory/${run._id}?title=*`, async route => { const response = await route.fetch(); arrived(); await gate; try { await route.fulfill({ response }); } finally { finished(); } });
    await panel.getByLabel('Search collected job titles').fill('Engineer'); await panel.getByRole('button', { name: 'Search entire collected inventory', exact: true }).click(); await requested; await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); release(); await done; assert.equal(await panel.count(), 0);
    await page.getByRole('button', { name: 'View collected inventory', exact: true }).click(); await panel.waitFor(); assert.equal(await panel.getByLabel('Search collected job titles').inputValue(), '');
    gate = new Promise<void>(resolve => { release = resolve; }); requested = new Promise<void>(resolve => { arrived = resolve; }); done = new Promise<void>(resolve => { finished = resolve; });
    await page.route(`**/api/v1/inventory/${run._id}/export`, async route => { const response = await route.fetch(); arrived(); await gate; try { await route.fulfill({ response }); } catch { /* hide aborts fetch */ } finally { finished(); } });
    await panel.getByRole('button', { name: 'Download all collected inventory JSONL', exact: true }).click(); await requested; await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); release(); await done;
    await page.getByRole('button', { name: 'View collected inventory', exact: true }).click(); await panel.waitFor(); assert.deepEqual(downloads, []);
  } finally { release?.(); await browser.close(); await app.close(); await store.close(); }
});