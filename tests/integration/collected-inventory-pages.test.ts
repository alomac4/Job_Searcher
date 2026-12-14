import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { OWNER_PAGE_BYTES } from '../../packages/storage/src/owner-reports.js';
import { NOW, testStore, TOKEN } from '../helpers.js';
import { inventoryInput } from '../inventory-fixture.js';
import { seedCollectedInventory } from '../client-lifecycle-fixture.js';

test('collected inventory pages preserve byte-bounded whole descriptions and reject foreign cursors/oversized records', async () => {
  const store = await testStore(); const profile = await store.createProfile(inventoryInput(), NOW); const otherInput = inventoryInput(); otherInput.sources[0]!.origin = 'https://other.example.com'; otherInput.sources[0]!.live!.entryUrl = 'https://other.example.com/careers'; const other = await store.createProfile(otherInput, NOW); const description = '完整😀'.repeat(21000);
  try {
    const { service, run, rows } = await seedCollectedInventory(store, profile, 13, description); const foreign = await seedCollectedInventory(store, other, 1);
    const seen: string[] = []; let cursor = '';
    do { const page = await service.page(run._id, cursor); assert.ok(Buffer.byteLength(JSON.stringify(page)) <= OWNER_PAGE_BYTES); assert.ok(page.jobs.length < 100);
      for (const job of page.jobs) { assert.equal(job.listing.description, description); seen.push(job._id); } cursor = page.nextCursor ?? '';
    } while (cursor);
    assert.deepEqual(seen, rows.map(row => row._id)); await assert.rejects(service.page(run._id, foreign.rows[0]!._id), /does not belong/); await assert.rejects(service.page(run._id, '../bad'), /does not belong/);
    await service.jobs.updateOne({ _id: rows[0]!._id }, { $set: { 'listing.description': '界'.repeat(600000) } }); await assert.rejects(service.page(run._id), /nothing was truncated or skipped/);
  } finally { await store.close(); }
});
test('collected inventory browser replaces pages instead of appending and can prepare a job past 200 records', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(inventoryInput(), NOW); const { rows } = await seedCollectedInventory(store, profile, 225);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage(); const external: string[] = [];
  await page.route('**/*', route => { if (!route.request().url().startsWith(`${address}/`)) { external.push(route.request().url()); return route.abort(); } return route.continue(); });
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click(); await page.getByLabel('Search profile', { exact: true }).selectOption(profile._id); await page.getByRole('button', { name: 'Public inventory', exact: true }).click();
    await page.getByRole('button', { name: 'View collected inventory', exact: true }).click(); const panel = page.getByRole('region', { name: 'Collected inventory', exact: true });
    await panel.getByRole('heading', { name: rows[0]!.listing.title, exact: true }).waitFor(); assert.equal(await panel.locator('.job').count(), 100);
    await panel.getByRole('button', { name: 'Load more inventory jobs', exact: true }).click(); await panel.getByRole('heading', { name: rows[100]!.listing.title, exact: true }).waitFor(); assert.equal(await panel.locator('.job').count(), 100);
    await panel.getByRole('button', { name: 'Load more inventory jobs', exact: true }).click(); await panel.getByRole('heading', { name: rows[200]!.listing.title, exact: true }).waitFor(); assert.equal(await panel.locator('.job').count(), 25);
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await panel.getByRole('button', { name: 'Prepare application contacts', exact: true }).first().click(); const application = page.getByRole('region', { name: 'Manual application preparation', exact: true }); await application.getByText('No saved application contacts.', { exact: false }).waitFor(); assert.match(await application.innerText(), new RegExp(rows[200]!.listing.employerJobId)); assert.deepEqual(external, []);
  } finally { await browser.close(); await app.close(); await store.close(); }
});