import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { ApplicationProfiles } from '../../packages/talent/src/application-profiles.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { InventoryService } from '../../packages/research/src/inventory.js';
import { InventoryReports } from '../../packages/research/src/inventory-reports.js';
import { fixture, NOW, TOKEN, profileInput, testStore } from '../helpers.js';
import { inventoryInput, options, posting, response, resolvePublic } from '../inventory-fixture.js';

async function connect(page: Page, address: string, profile: string) {
  await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click();
  await page.getByLabel('Search profile', { exact: true }).selectOption(profile);
}
async function chooseJob(page: Page) {
  await page.getByRole('button', { name: 'Jobs', exact: true }).click(); await page.getByRole('button', { name: 'Prepare application contacts', exact: true }).first().click();
  const panel = page.getByRole('region', { name: 'Manual application preparation', exact: true }); await panel.getByText('Saved contact revision:', { exact: false }).waitFor(); return panel;
}
test('manual application workspace fetches metadata only until selected confirmation, copies one value and never opens an employer page', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); const contacts = new ApplicationProfiles(store, TOKEN);
  const fields = { firstName: 'Unselected secret name', email: 'selected-private@example.com', phone: '+1 312-555-0100' }; await contacts.save(p._id, fields, true, null, NOW);
  await store.importFixture(p._id, fixture()); await store.enqueue(p._id, 'manual-workspace', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  const external: string[] = []; const errors: string[] = []; const contactRequests: string[] = []; const requests: { method: string; body: unknown }[] = [];
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { (window as unknown as { syntheticCopies: string[] }).syntheticCopies.push(value); } } }); (window as unknown as { syntheticCopies: string[] }).syntheticCopies = []; });
  await page.route('**/*', route => { if (!route.request().url().startsWith(`${address}/`)) { external.push(route.request().url()); return route.abort(); } return route.continue(); });
  page.on('pageerror', e => errors.push(e.message)); page.on('request', req => { if (req.url().includes('/application-profile')) { contactRequests.push(req.url()); if (req.method() !== 'GET') requests.push({ method: req.method(), body: req.postDataJSON() }); } });
  try {
    await connect(page, address, p._id); const panel = await chooseJob(page); assert.equal(contactRequests.length, 1); assert.ok(contactRequests[0]!.endsWith('/metadata'));
    assert.doesNotMatch(await panel.innerText(), /selected-private|Unselected secret/); assert.equal(await page.locator('iframe').count(), 0);
    const prepare = panel.getByRole('button', { name: 'Review selected contact values', exact: true }); assert.equal(await prepare.isDisabled(), true);
    await panel.getByLabel('Review Email', { exact: true }).check(); assert.equal(await prepare.isDisabled(), true);
    await panel.getByLabel('I understand and want to load only selected contact values into this local review', { exact: true }).check(); await prepare.click();
    await panel.getByText(`Email: ${fields.email}`, { exact: true }).waitFor(); assert.equal(requests.length, 1); assert.deepEqual(requests[0]!.body, { selection: ['email'], expectedRevision: (await contacts.metadata(p._id)).revision, confirmed: true });
    assert.doesNotMatch(await panel.innerText(), /Unselected secret|312-555/); const copy = panel.getByRole('button', { name: 'Copy reviewed Email', exact: true }); assert.equal(await copy.isDisabled(), true);
    await panel.getByLabel('I approve one selected value being copied to my system clipboard', { exact: true }).check(); await copy.click(); await panel.getByText('One selected value was copied.', { exact: false }).waitFor();
    assert.equal(await panel.getByRole('region', { name: 'Selected contact value review', exact: true }).count(), 0);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { syntheticCopies: string[] }).syntheticCopies), [fields.email]);
    assert.deepEqual(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })), { local: {}, session: {} });
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual((await contacts.read(p._id)).fields, fields); assert.equal((await store.profile(p._id)).schedule.enabled, false);
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click(); assert.equal(await panel.count(), 0); assert.deepEqual(external, []); assert.deepEqual(errors, []);
  } finally { await browser.close(); await app.close(); await store.close(); }
});
test('selected review refuses stale saved contacts, expires, and clipboard denial consumes approval without fallback', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); const contacts = new ApplicationProfiles(store, TOKEN); let saved = await contacts.save(p._id, { email: 'first@example.com' }, true, null, NOW);
  await store.importFixture(p._id, fixture()); await store.enqueue(p._id, 'manual-stale', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  await page.addInitScript(() => { (window as unknown as { copyAttempts: number }).copyAttempts = 0; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { (window as unknown as { copyAttempts: number }).copyAttempts++; throw Error('Synthetic clipboard failure'); } } }); });
  await page.clock.install();
  try {
    await connect(page, address, p._id); const panel = await chooseJob(page);
    const review = async () => { await panel.getByLabel('Review Email', { exact: true }).check(); await panel.getByLabel('I understand and want to load only selected contact values into this local review', { exact: true }).check(); await panel.getByRole('button', { name: 'Review selected contact values', exact: true }).click(); };
    saved = await contacts.save(p._id, { email: 'second@example.com' }, true, saved.revision, NOW); await review(); await panel.getByRole('alert').filter({ hasText: /changed/ }).waitFor(); assert.equal(await panel.getByText('second@example.com', { exact: false }).count(), 0);
    await panel.getByRole('button', { name: 'Reload contact revision and discard review', exact: true }).click(); await panel.getByText(`Saved contact revision: ${saved.revision}`, { exact: false }).waitFor();
    await review(); await panel.getByText('Email: second@example.com', { exact: true }).waitFor(); await page.clock.fastForward(120001);
    await panel.getByText('Contact review expired.', { exact: false }).waitFor(); assert.equal(await panel.getByRole('button', { name: 'Copy reviewed Email', exact: true }).count(), 0);
    await review(); await panel.getByText('Email: second@example.com', { exact: true }).waitFor(); await panel.getByLabel('I approve one selected value being copied to my system clipboard', { exact: true }).check(); await panel.getByRole('button', { name: 'Copy reviewed Email', exact: true }).click();
    await panel.getByRole('alert').filter({ hasText: /refused or uncertain/ }).waitFor(); assert.equal(await page.evaluate(() => (window as unknown as { copyAttempts: number }).copyAttempts), 1);
    assert.equal(await panel.getByRole('button', { name: 'Copy reviewed Email', exact: true }).count(), 0);
  } finally { await browser.close(); await app.close(); await store.close(); }
});
test('late selected-value response is discarded on profile switch and navigation, with no cross-profile private rendering', { timeout: 60000 }, async () => {
  const store = await testStore(); const first = await store.createProfile({ ...profileInput(), name: 'First review' }, NOW); const second = await store.createProfile({ ...profileInput(), name: 'Second review' }, NOW);
  const contacts = new ApplicationProfiles(store, TOKEN); await contacts.save(first._id, { email: 'late-private@example.com' }, true, null, NOW);
  await store.importFixture(first._id, fixture()); await store.enqueue(first._id, 'late-review', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let arrived!: () => void; const requested = new Promise<void>(resolve => { arrived = resolve; });
  await page.route(`**/api/v1/profiles/${first._id}/application-profile/selected`, async route => { const result = await route.fetch(); arrived(); await gate; await route.fulfill({ response: result }).catch(() => {}); });
  try {
    await connect(page, address, first._id); const panel = await chooseJob(page); await panel.getByLabel('Review Email', { exact: true }).check(); await panel.getByLabel('I understand and want to load only selected contact values into this local review', { exact: true }).check(); await panel.getByRole('button', { name: 'Review selected contact values', exact: true }).click(); await requested;
    await page.getByLabel('Search profile', { exact: true }).selectOption(second._id); await page.getByText('Select “Prepare application contacts”', { exact: false }).waitFor();
    release(); await page.getByRole('button', { name: 'Overview', exact: true }).click(); await page.getByRole('button', { name: 'Applications', exact: true }).click();
    assert.equal(await page.getByText('late-private@example.com', { exact: false }).count(), 0); assert.equal(await page.getByRole('region', { name: 'Selected contact value review', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click(); assert.equal(await panel.count(), 0);
  } finally { release(); await browser.close(); await app.close(); await store.close(); }
});
test('public inventory report prepares its application destination locally with metadata-only contacts and preserved receipt', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, () => NOW);
  await new ApplicationProfiles(store, TOKEN).save(p._id, { email: 'not-loaded@example.com' }, true, null, NOW); const run = await inventory.authorize(p._id, options());
  await inventory.tick({ resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers' })) }); assert.equal((await inventory.get(run._id)).status, 'complete-observed');
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage(); const external: string[] = []; const selected: string[] = [];
  await page.route('**/*', route => { const url = route.request().url(); if (!url.startsWith(`${address}/`)) { external.push(url); return route.abort(); } if (url.includes('/application-profile/selected')) selected.push(url); return route.continue(); });
  try {
    await connect(page, address, p._id); await page.getByRole('button', { name: 'Public inventory', exact: true }).click(); await page.locator('.report-row').first().click(); await page.getByText('Authenticated browser acknowledged rendering', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Prepare application contacts', exact: true }).click(); const panel = page.getByRole('region', { name: 'Manual application preparation', exact: true });
    await panel.getByText('Saved contact revision:', { exact: false }).waitFor(); assert.match(await panel.innerText(), /Employer job ID: J-2/); assert.doesNotMatch(await panel.innerText(), /not-loaded@example.com/);
    assert.ok((await new InventoryReports(store).reports.findOne())?.browserReceiptAt); assert.deepEqual(selected, []); assert.deepEqual(external, []);
  } finally { await browser.close(); await app.close(); await store.close(); }
});

test('manual review uses actual permitted Chromium clipboard only after user confirmation, and hides reviewed values on pagehide', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); const contacts = new ApplicationProfiles(store, TOKEN);
  await contacts.save(p._id, { email: 'synthetic-real-clipboard@example.com' }, true, null, NOW); await store.importFixture(p._id, fixture()); await store.enqueue(p._id, 'real-clipboard', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const context = await browser.newContext(); await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: address }); const page = await context.newPage();
  try {
    await connect(page, address, p._id); const panel = await chooseJob(page);
    const review = async () => { await panel.getByLabel('Review Email', { exact: true }).check(); await panel.getByLabel('I understand and want to load only selected contact values into this local review', { exact: true }).check(); await panel.getByRole('button', { name: 'Review selected contact values', exact: true }).click(); await panel.getByText('Email: synthetic-real-clipboard@example.com', { exact: true }).waitFor(); };
    await review(); await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); assert.equal(await panel.getByRole('region', { name: 'Selected contact value review', exact: true }).count(), 0);
    assert.equal(await panel.getByLabel('I understand and want to load only selected contact values into this local review', { exact: true }).isChecked(), false);
    await review(); await panel.getByLabel('I approve one selected value being copied to my system clipboard', { exact: true }).check(); await panel.getByRole('button', { name: 'Copy reviewed Email', exact: true }).click();
    await panel.getByText('One selected value was copied.', { exact: false }).waitFor();
    // Test-only read after this browser writes a synthetic value, under explicit
    // context permission. Product code never reads prior/current clipboard data.
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'synthetic-real-clipboard@example.com');
  } finally { await browser.close(); await app.close(); await store.close(); }
});

test('late historical report response cannot render foreign jobs or mark receipt after profile switch', { timeout: 60000 }, async () => {
  const store = await testStore(); const first = await store.createProfile({ ...profileInput(), name: 'First report scope' }, NOW); const second = await store.createProfile({ ...profileInput(), name: 'Second report scope' }, NOW);
  await store.importFixture(first._id, fixture()); await store.enqueue(first._id, 'late-report', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick(); const report = await store.reports.findOne({ profileId: first._id }); assert.ok(report);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let arrived!: () => void; const requested = new Promise<void>(resolve => { arrived = resolve; }); let finished!: () => void; const done = new Promise<void>(resolve => { finished = resolve; });
  await page.route(`**/api/v1/reports/${report._id}`, async route => { const result = await route.fetch(); arrived(); await gate; try { await route.fulfill({ response: result }); } finally { finished(); } });
  try {
    await connect(page, address, first._id); await page.getByRole('button', { name: 'Reports', exact: true }).click(); await page.locator('.report-row').first().click(); await requested;
    await page.getByLabel('Search profile', { exact: true }).selectOption(second._id); await page.getByText('No reports yet.', { exact: true }).waitFor(); release(); await done;
    await page.getByRole('button', { name: 'Applications', exact: true }).click(); await page.getByRole('button', { name: 'Reports', exact: true }).click();
    assert.equal(await page.getByRole('region', { name: 'Report details', exact: true }).count(), 0); assert.equal(await page.getByRole('button', { name: 'Prepare application contacts', exact: true }).count(), 0);
    assert.equal((await store.reports.findOne({ _id: report._id }))?.readAt, null);
  } finally { release(); await browser.close(); await app.close(); await store.close(); }
});

test('saved-contact edits after selected review prevent clipboard dispatch and consume the old review', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); const contacts = new ApplicationProfiles(store, TOKEN); const saved = await contacts.save(p._id, { email: 'before-copy@example.com' }, true, null, NOW);
  await store.importFixture(p._id, fixture()); await store.enqueue(p._id, 'copy-revision', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  await page.addInitScript(() => { (window as unknown as { copyAttempts: number }).copyAttempts = 0; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { (window as unknown as { copyAttempts: number }).copyAttempts++; } } }); });
  try {
    await connect(page, address, p._id); const panel = await chooseJob(page); await panel.getByLabel('Review Email', { exact: true }).check(); await panel.getByLabel('I understand and want to load only selected contact values into this local review', { exact: true }).check(); await panel.getByRole('button', { name: 'Review selected contact values', exact: true }).click(); await panel.getByText('Email: before-copy@example.com', { exact: true }).waitFor();
    await contacts.save(p._id, { email: 'new-value@example.com' }, true, saved.revision, NOW);
    await panel.getByLabel('I approve one selected value being copied to my system clipboard', { exact: true }).check(); await panel.getByRole('button', { name: 'Copy reviewed Email', exact: true }).click(); await panel.getByRole('alert').filter({ hasText: /changed or were deleted/ }).waitFor();
    assert.equal(await page.evaluate(() => (window as unknown as { copyAttempts: number }).copyAttempts), 0); assert.equal(await panel.getByRole('region', { name: 'Selected contact value review', exact: true }).count(), 0);
  } finally { await browser.close(); await app.close(); await store.close(); }
});

test('pagehide during dispatched clipboard write rejects late success without recalling or automatically clearing that write', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); await new ApplicationProfiles(store, TOKEN).save(p._id, { email: 'dispatched@example.com' }, true, null, NOW);
  await store.importFixture(p._id, fixture()); await store.enqueue(p._id, 'copy-hide', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  await page.addInitScript(() => {
    const state = window as unknown as { copied: string[]; finishCopy: () => void }; state.copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (value: string) => { state.copied.push(value); return new Promise<void>(resolve => { state.finishCopy = resolve; }); } } });
  });
  try {
    await connect(page, address, p._id); const panel = await chooseJob(page); await panel.getByLabel('Review Email', { exact: true }).check(); await panel.getByLabel('I understand and want to load only selected contact values into this local review', { exact: true }).check(); await panel.getByRole('button', { name: 'Review selected contact values', exact: true }).click(); await panel.getByText('Email: dispatched@example.com', { exact: true }).waitFor();
    await panel.getByLabel('I approve one selected value being copied to my system clipboard', { exact: true }).check(); await panel.getByRole('button', { name: 'Copy reviewed Email', exact: true }).click();
    await page.waitForFunction(() => (window as unknown as { copied: string[] }).copied.length === 1);
    await page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); (window as unknown as { finishCopy: () => void }).finishCopy(); });
    await panel.getByRole('alert').filter({ hasText: /changed or closed/ }).waitFor(); assert.equal(await panel.getByText('One selected value was copied.', { exact: false }).count(), 0);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { copied: string[] }).copied), ['dispatched@example.com']); assert.equal(await panel.getByRole('button', { name: 'Copy reviewed Email', exact: true }).count(), 0);
  } finally { await browser.close(); await app.close(); await store.close(); }
});