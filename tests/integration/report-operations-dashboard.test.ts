import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { readFile } from 'node:fs/promises';
import { buildApp } from '../../apps/server/src/app.js';
import { hash } from '../../packages/domain/src/index.js';
import { NOW, profileInput, testStore, TOKEN } from '../helpers.js';
import { seedInventoryReport, seedReport } from '../report-operations-fixture.js';

async function connect(page: Page, address: string, profileId: string) {
  await page.goto(address); await page.getByLabel('Owner API token', { exact: true }).fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click();
  await page.getByLabel('Search profile', { exact: true }).selectOption(profileId);
}
test('owner report browser traverses detail/history pages, downloads actual complete JSONL without URL tokens and stays responsive', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const report = await seedReport(store, profile, 'browser-pages', 25, 23);
  await store.reports.insertMany(Array.from({ length: 52 }, (_, i) => ({ ...report, _id: hash(`older-browser-${i}`), runId: `older-browser-run-${i}`, newJobCount: 0, discoveredJobCount: 0, createdAt: '2026-10-24T22:00:00.000Z' })));
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage({ acceptDownloads: true });
  const external: string[] = []; const errors: string[] = []; const tokenUrls: string[] = [];
  await page.route('**/*', route => { const url = route.request().url(); if (url.includes(TOKEN)) tokenUrls.push(url); if (!url.startsWith(`${address}/`)) { external.push(url); return route.abort(); } return route.continue(); }); page.on('pageerror', e => errors.push(e.message));
  try {
    await connect(page, address, profile._id); await page.getByRole('button', { name: 'Reports', exact: true }).click(); await page.locator('.report-row').first().click();
    const detail = page.getByRole('region', { name: 'Report details', exact: true }); await detail.getByRole('heading', { name: 'Verified-publication matches', exact: true }).waitFor();
    assert.equal(await detail.locator('.job').count(), 40); await detail.getByText('Authenticated browser acknowledged rendering a report page', { exact: false }).waitFor();
    const first = await detail.locator('.job h3').first().innerText(); await detail.getByRole('button', { name: 'Next verified jobs page', exact: true }).click(); await page.waitForFunction(() => document.querySelectorAll('[aria-label="Report details"] .job').length === 25);
    assert.notEqual(await detail.locator('.job h3').first().innerText(), first); assert.equal(await detail.getByRole('button', { name: 'Next verified jobs page', exact: true }).count(), 0);
    await detail.getByRole('button', { name: 'Next first-observed page', exact: true }).click(); await page.waitForFunction(() => document.querySelectorAll('[aria-label="Report details"] .job').length === 8);
    const downloaded = page.waitForEvent('download'); await detail.getByRole('button', { name: 'Download complete legacy JSONL', exact: true }).click(); const file = await downloaded; const filename = await file.path(); assert.ok(filename);
    const lines = (await readFile(filename, 'utf8')).trim().split('\n').map(line => JSON.parse(line)); assert.equal(lines.length, 49); assert.equal(lines.filter(row => row.type === 'verified-job').length, 25); assert.equal(lines.filter(row => row.type === 'first-observed').length, 23); assert.ok(file.suggestedFilename().includes(report._id));
    await page.getByRole('button', { name: 'Older report history', exact: true }).click(); await page.waitForFunction(() => document.querySelectorAll('.report-row').length === 3); assert.equal(await detail.count(), 0);
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })), { local: {}, session: {} }); assert.deepEqual(tokenUrls, []); assert.deepEqual(external, []); assert.deepEqual(errors, []);
  } finally { await browser.close(); await app.close(); await store.close(); }
});
test('inventory browser uses older history, replaces bounded detail pages and downloads full original report without exporting private owner credentials', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const report = await seedInventoryReport(store, profile, 'inventory-browser-pages', 105);
  await store.db.collection<{ _id: string }>('inventoryReports').insertMany(Array.from({ length: 52 }, (_, i) => ({ ...report, _id: hash(`old-inventory-browser-${i}`), createdAt: '2026-10-24T22:00:00.000Z' })));
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage({ acceptDownloads: true }); const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  try {
    await connect(page, address, profile._id); await page.getByRole('button', { name: 'Public inventory', exact: true }).click(); await page.locator('.report-row').first().click();
    const detail = page.getByRole('region', { name: 'Inventory report details', exact: true }); await detail.locator('.job').first().waitFor(); assert.equal(await detail.locator('.job').count(), 100);
    await detail.getByRole('button', { name: 'Load more report jobs', exact: true }).click(); await page.waitForFunction(() => document.querySelectorAll('[aria-label="Inventory report details"] .job').length === 5);
    const downloaded = page.waitForEvent('download'); await detail.getByRole('button', { name: 'Download complete inventory JSONL', exact: true }).click(); const file = await downloaded; const filename = await file.path(); assert.ok(filename); const data = await readFile(filename, 'utf8'); assert.equal(data.trim().split('\n').length, 106); assert.equal(data.includes(TOKEN), false);
    await page.getByRole('button', { name: 'Older inventory report history', exact: true }).click(); await page.waitForFunction(() => document.querySelectorAll('.report-row').length === 3);
    await page.getByRole('button', { name: 'Newest inventory reports', exact: true }).click(); await page.waitForFunction(() => document.querySelectorAll('.report-row').length === 50); assert.deepEqual(errors, []);
  } finally { await browser.close(); await app.close(); await store.close(); }
});
test('delivery browser requires fresh local-only confirmation, clears it on hide/family change and reports stale retry conflicts without repeated dispatch', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const report = await seedReport(store, profile, 'failed-browser', 1, 0); await seedInventoryReport(store, profile);
  await store.outbox.insertOne({ _id: report._id, reportId: report._id, profileId: profile._id, jobCount: 1, attempts: 5, status: 'failed', availableAt: NOW, leaseToken: null, leaseUntil: null });
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage(); const writes: unknown[] = [];
  page.on('request', req => { if (req.url().endsWith('/delivery-retry')) writes.push(req.postDataJSON()); });
  try {
    await connect(page, address, profile._id); await page.getByRole('button', { name: 'Delivery', exact: true }).click(); const panel = page.getByRole('region', { name: 'Local delivery operations', exact: true }); const review = panel.getByRole('button', { name: `Review local retry ${report._id}`, exact: true });
    await review.click(); const consent = panel.getByLabel("I approve retrying only this report's local delivery at the displayed revision", { exact: true }); const submit = panel.getByRole('button', { name: 'Queue confirmed local retry', exact: true }); assert.equal(await submit.isDisabled(), true); await consent.check();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await panel.getByRole('region', { name: 'Confirm local delivery retry', exact: true }).waitFor({ state: 'detached' }); assert.equal(writes.length, 0);
    await review.click(); assert.equal(await consent.isChecked(), false); await consent.check(); await panel.getByLabel('Delivery report family', { exact: true }).selectOption('inventory'); await panel.getByText('local-jsonl-file', { exact: false }).waitFor(); assert.equal(await submit.count(), 0);
    await panel.getByLabel('Delivery report family', { exact: true }).selectOption('legacy'); await review.click(); await consent.check(); await store.outbox.updateOne({ _id: report._id }, { $set: { recoveryRevision: 1 } });
    await submit.click(); await panel.getByRole('alert').filter({ hasText: /changed or is not retryable/ }).waitFor(); assert.equal(writes.length, 1); assert.equal((await store.outbox.findOne())?.status, 'failed');
    await panel.getByRole('button', { name: 'Refresh delivery status', exact: true }).click(); await review.click(); await consent.check(); await submit.click(); await panel.getByRole('status').filter({ hasText: /Local-only delivery retry queued/ }).waitFor(); assert.equal(writes.length, 2);
    assert.deepEqual(writes[1], { family: 'legacy', reportId: report._id, expectedAttempts: 5, expectedRecoveryRevision: 1, confirmed: true }); assert.equal((await store.outbox.findOne())?.status, 'pending'); assert.equal(await store.deliveries.countDocuments(), 0); assert.equal(await store.reports.countDocuments(), 1); assert.equal((await store.profile(profile._id)).schedule.enabled, false);
  } finally { await browser.close(); await app.close(); await store.close(); }
});
test('late delivery-status response is discarded after profile switch, and export failure creates no browser download', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile({ ...profileInput(), name: 'First delivery scope' }, NOW); const other = await store.createProfile({ ...profileInput(), name: 'Second delivery scope' }, NOW); const report = await seedReport(store, profile, 'late-delivery', 1, 0);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let arrived!: () => void; const requested = new Promise<void>(resolve => { arrived = resolve; }); let finished!: () => void; const done = new Promise<void>(resolve => { finished = resolve; }); const downloads: string[] = []; page.on('download', file => downloads.push(file.suggestedFilename()));
  await page.route(`**/api/v1/profiles/${profile._id}/delivery-status?family=legacy`, async route => { const response = await route.fetch(); arrived(); await gate; try { await route.fulfill({ response }); } finally { finished(); } });
  try {
    await connect(page, address, profile._id); await page.getByRole('button', { name: 'Delivery', exact: true }).click(); await requested; await page.getByLabel('Search profile', { exact: true }).selectOption(other._id); await page.getByText('No delivery reports in this family.', { exact: true }).waitFor(); release(); await done;
    const panel = page.getByRole('region', { name: 'Local delivery operations', exact: true }); assert.equal((await panel.innerText()).includes(report._id), false); await page.unroute(`**/api/v1/profiles/${profile._id}/delivery-status?family=legacy`);
    await page.getByLabel('Search profile', { exact: true }).selectOption(profile._id); await panel.getByRole('button', { name: `Download full JSONL ${report._id}`, exact: true }).waitFor();
    await page.route(`**/api/v1/reports/${report._id}/export`, route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic export failure' }) }));
    await panel.getByRole('button', { name: `Download full JSONL ${report._id}`, exact: true }).click(); await panel.getByRole('alert').filter({ hasText: /No partial download/ }).waitFor(); assert.deepEqual(downloads, []); assert.equal((await store.reports.findOne({ _id: report._id }))?.readAt, null);
  } finally { release(); await browser.close(); await app.close(); await store.close(); }
});
test('late report page after hiding cannot render or acknowledge it; a report download is aborted on tab change', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const report = await seedReport(store, profile, 'hidden-page', 1, 0);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let arrived!: () => void; const requested = new Promise<void>(resolve => { arrived = resolve; }); let finished!: () => void; const done = new Promise<void>(resolve => { finished = resolve; }); const downloads: string[] = []; page.on('download', file => downloads.push(file.suggestedFilename()));
  await page.route(`**/api/v1/reports/${report._id}`, async route => { const response = await route.fetch(); arrived(); await gate; try { await route.fulfill({ response }); } finally { finished(); } });
  try {
    await connect(page, address, profile._id); await page.getByRole('button', { name: 'Reports', exact: true }).click(); await page.locator('.report-row').first().click(); await requested; await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); release(); await done;
    assert.equal(await page.getByRole('region', { name: 'Report details', exact: true }).count(), 0); assert.equal((await store.reports.findOne({ _id: report._id }))?.readAt, null); await page.unroute(`**/api/v1/reports/${report._id}`);
    await page.locator('.report-row').first().click(); await page.getByRole('button', { name: 'Download complete legacy JSONL', exact: true }).waitFor();
    let releaseExport!: () => void; const exportGate = new Promise<void>(resolve => { releaseExport = resolve; }); let arrivedExport!: () => void; const exportRequested = new Promise<void>(resolve => { arrivedExport = resolve; }); let exportFinished!: () => void; const exportDone = new Promise<void>(resolve => { exportFinished = resolve; });
    await page.route(`**/api/v1/reports/${report._id}/export`, async route => { const response = await route.fetch(); arrivedExport(); await exportGate; try { await route.fulfill({ response }); } catch { /* aborted request on scope change */ } finally { exportFinished(); } });
    await page.getByRole('button', { name: 'Download complete legacy JSONL', exact: true }).click(); await exportRequested; await page.getByRole('button', { name: 'Jobs', exact: true }).click(); releaseExport(); await exportDone;
    assert.deepEqual(downloads, []); assert.equal(await page.getByRole('region', { name: 'Report history', exact: true }).count(), 0);
  } finally { release(); await browser.close(); await app.close(); await store.close(); }
});