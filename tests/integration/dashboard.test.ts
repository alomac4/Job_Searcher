import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { fixture, listing, NOW, profileInput, testStore, TOKEN } from '../helpers.js';

test('M3 real browser local workflow: onboarding, source approval, run/report, schedule, mobile and token isolation', { timeout: 60000 }, async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch();
  const context = await browser.newContext(); const page = await context.newPage(); const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace' }).click();
    await page.getByLabel('Search name', { exact: true }).fill('Browser acceptance search');
    await page.getByLabel('Job title terms').fill('engineer'); await page.getByLabel('Cities').fill('Chicago');
    await page.getByLabel('Required keywords').fill('typescript');
    await page.getByLabel('Approved employer sources').fill(JSON.stringify(profileInput().sources));
    await page.getByLabel('I verified employer ownership').check(); await page.getByRole('button', { name: 'Save search', exact: true }).click();
    await page.getByRole('button', { name: 'Run scan now' }).waitFor();
    const p = await store.profiles.findOne(); assert.ok(p); assert.equal(p.schedule.enabled, false);
    const unknown = listing({ employerJobId: 'J-uncertain', title: '<img src=x onerror=alert(1)> Software Engineer' }); delete unknown.postedAt; delete unknown.publicationEvidence;
    await store.importFixture(p._id, fixture([listing(), unknown]));
    await page.getByRole('button', { name: 'Run scan now' }).click();
    await page.getByRole('button', { name: 'Cancel scan' }).waitFor();
    await new MonitoringWorker(store, { clock: () => NOW }).tick();
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.getByRole('button', { name: 'Run scan now' }).click(); await page.getByRole('button', { name: 'Cancel scan' }).click();
    await page.getByRole('button', { name: 'Run scan now' }).waitFor();
    assert.equal(await store.runs.countDocuments({ status: 'cancelled' }), 1);
    await page.getByRole('button', { name: 'Reports', exact: true }).click();
    await page.locator('.report-row').first().click();
    await page.getByRole('heading', { name: 'Verified-publication matches' }).waitFor();
    assert.equal(await page.locator('.job').count(), 3);
    assert.equal(await page.locator('.job img').count(), 0);
    assert.equal(await page.getByText('<img src=x onerror=alert(1)> Software Engineer', { exact: true }).count(), 1);
    assert.equal((await store.reports.findOne())?.newJobCount, 1); assert.equal((await store.reports.findOne())?.discoveredJobCount, 2);
    await page.screenshot({ path: '.local/M3-desktop-report.png', fullPage: true });
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await page.getByLabel('Enable automatic scans').check(); await page.getByLabel('Interval minutes').fill('360');
    await page.getByRole('button', { name: 'Save schedule' }).click();
    await page.getByText('Your chosen interval is longer', { exact: false }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.screenshot({ path: '.local/M3-mobile-overview.png', fullPage: true });
    await page.getByLabel('Schedule type').selectOption('clock'); await page.getByLabel('IANA timezone').fill('America/Chicago'); await page.getByLabel('Times (HH:mm').fill('09:00, 17:00');
    await page.getByRole('button', { name: 'Save schedule' }).click(); await page.getByText('Wall-clock slots can leave gaps', { exact: false }).waitFor();
    assert.equal((await store.profile(p._id)).schedule.wallClock?.timezone, 'America/Chicago');
    assert.deepEqual(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })), { local: {}, session: {} });
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await page.getByLabel('Owner API token').waitFor(); assert.equal(await page.getByLabel('Owner API token').inputValue(), '');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await app.close(); await store.close(); }
});

test('M3 Host/Origin/auth/CSP boundary and settings preserve existing report deduplication', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW); const headers = { authorization: `Bearer ${TOKEN}`, host: '127.0.0.1:3000' };
  try {
    assert.equal((await app.inject({ method: 'GET', url: '/', headers: { host: 'evil.example.com' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/profiles', headers: { ...headers, origin: 'http://127.0.0.1:4000' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/profiles', headers: { ...headers, origin: 'http://127.0.0.1:3000', 'sec-fetch-site': 'same-origin' } })).statusCode, 200);
    const home = await app.inject({ method: 'GET', url: '/', headers: { host: '127.0.0.1:3000' } }); assert.equal(home.statusCode, 200); assert.match(String(home.headers['content-security-policy']), /frame-ancestors 'none'/); assert.equal(home.body.includes(TOKEN), false);
    const p = await store.createProfile(profileInput(), NOW); await store.importFixture(p._id, fixture()); await store.enqueue(p._id, 'first', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    const changed = await app.inject({ method: 'PUT', url: `/api/v1/profiles/${p._id}`, headers, payload: { ...profileInput(), name: 'Edited search' } }); assert.equal(changed.statusCode, 200); assert.equal(changed.json().revision, 2);
    await store.enqueue(p._id, 'second', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    assert.equal(await store.items.countDocuments(), 1); assert.equal(await store.observations.countDocuments(), 1);
    const second = await store.reports.findOne({ runId: (await store.runs.findOne({ idempotencyKey: 'second' }))!._id }); assert.equal(second?.newJobCount, 0); assert.equal(second?.discoveredJobCount, 0);
  } finally { await app.close(); await store.close(); }
});