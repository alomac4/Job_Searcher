import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { NOW, TOKEN, profileInput, testStore } from '../helpers.js';
test('browser pilot requires fresh consent, reuses request key and renders saved uncertainty without external requests', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const browser = await chromium.launch(); const page = await browser.newPage();
  const external: string[] = []; const errors: string[] = []; const payloads: { requestKey: string; employer: string; consent: boolean }[] = [];
  page.on('request', req => { if (!req.url().startsWith(address)) external.push(req.url()); }); page.on('pageerror', error => errors.push(error.message));
  let saved = false;
  await page.route(`**/profiles/${profile._id}/employer-pilots`, async route => {
    if (route.request().method() === 'POST') { payloads.push(route.request().postDataJSON()); saved = true; await route.fulfill({ json: { status: 'observed' } }); }
    else await route.fulfill({ json: { pilots: saved ? [{ _id: 'browser-synthetic-pilot', employer: 'amazon', status: 'observed', startedAt: NOW,
      requests: [{ url: 'https://www.amazon.jobs/en/search.json', attemptedAt: NOW, status: 200, bytes: 500, outcome: 'received', contentHash: 'synthetic' }], label: 'Synthetic saved pilot; no requests dispatched.',
      result: { reviews: [{ employerJobId: 'synthetic-1', title: 'Synthetic pilot engineer', sourceUrl: 'https://www.amazon.jobs/en/jobs/123', role: 'title-term-match', country: 'US-location-advertised', remote: 'unknown', freshness: 'date-only-or-unknown' }], receivedBytes: 500, duplicateObservations: 0, label: 'Partial observations, no qualification.' }
    }] : [] } });
  });
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click();
    await page.getByLabel('Search profile', { exact: true }).selectOption(profile._id);
    await page.getByRole('button', { name: 'Employer research', exact: true }).click();
    const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Bounded live employer pilot', exact: true }) });
    const run = panel.getByRole('button', { name: 'Run explicitly authorized public pilot', exact: true });
    assert.equal(await run.isDisabled(), true); assert.equal(payloads.length, 0);
    const consent = panel.getByRole('checkbox'); await consent.check(); await run.click();
    const same = panel.getByRole('button', { name: 'Check the same pilot request (no repeat dispatch)', exact: true }); await same.waitFor();
    await panel.getByText('amazon · observed', { exact: false }).waitFor();
    assert.equal(await panel.getByLabel('Named pilot employer').isDisabled(), true); await same.click();
    await panel.getByRole('button', { name: 'Refresh saved pilots (no employer requests)', exact: true }).click();
    assert.equal(payloads.length, 2); assert.equal(payloads[0]!.requestKey, payloads[1]!.requestKey); assert.equal(payloads[0]!.consent, true);
    await panel.locator('summary').click(); await panel.getByRole('heading', { name: 'Synthetic pilot engineer', exact: true }).waitFor();
    await panel.getByText('Remote: unknown', { exact: false }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await panel.getByRole('button', { name: 'Prepare a separate pilot (requires new consent)', exact: true }).click();
    assert.equal(await run.isDisabled(), true); assert.equal(await consent.isChecked(), false);
    assert.deepEqual(external, []); assert.deepEqual(errors, []); assert.deepEqual(await store.profile(profile._id), profile);
    assert.equal(await store.db.collection('employerPilots').countDocuments(), 0); assert.equal(await store.runs.countDocuments(), 0);
  } finally { await browser.close(); await app.close(); await store.close(); }
});