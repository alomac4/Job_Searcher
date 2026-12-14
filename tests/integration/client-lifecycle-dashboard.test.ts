import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { ApplicationProfiles } from '../../packages/talent/src/application-profiles.js';
import { NOW, TOKEN, profileInput, testStore } from '../helpers.js';
import { seedObservations } from '../client-lifecycle-fixture.js';

async function connect(page: Page, address: string, profileId: string) {
  await page.goto(address); await page.getByLabel('Owner API token', { exact: true }).fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click(); await page.getByLabel('Search profile', { exact: true }).selectOption(profileId);
}
test('large observation browser pages stay bounded beyond 200 jobs and integrate contact editing/return with fresh selected-only review', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const rows = await seedObservations(store, profile, 237);
  const contacts = new ApplicationProfiles(store, TOKEN); await contacts.save(profile._id, { email: 'old-private@example.com', firstName: 'Unselected private name' }, true, null, NOW);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  const errors: string[] = []; const external: string[] = []; const requests: unknown[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => { if (!route.request().url().startsWith(`${address}/`)) { external.push(route.request().url()); return route.abort(); } if (route.request().url().endsWith('/selected')) requests.push(route.request().postDataJSON()); return route.continue(); });
  try {
    await connect(page, address, profile._id); await page.getByRole('button', { name: 'Jobs', exact: true }).click(); const jobs = page.getByRole('region', { name: 'Observed job navigation', exact: true });
    for (let i = 0; i < 11; i++) { await jobs.getByRole('heading', { name: rows[i * 20]!.listing.title, exact: true }).waitFor(); assert.equal(await jobs.locator('.job').count(), 20); await jobs.getByRole('button', { name: 'Older observed jobs', exact: true }).click(); }
    await jobs.getByRole('heading', { name: rows[220]!.listing.title, exact: true }).waitFor(); assert.equal(await jobs.locator('.job').count(), 17); assert.equal(await jobs.getByRole('button', { name: 'Older observed jobs', exact: true }).count(), 0);
    await jobs.getByRole('button', { name: 'Previous observed jobs page', exact: true }).click(); await jobs.getByRole('heading', { name: rows[200]!.listing.title, exact: true }).waitFor(); assert.equal(await jobs.locator('.job').count(), 20);
    await jobs.getByRole('button', { name: 'Prepare application contacts', exact: true }).first().click(); const panel = page.getByRole('region', { name: 'Manual application preparation', exact: true }); await panel.getByText('Saved contact revision:', { exact: false }).waitFor();
    assert.match(await panel.innerText(), new RegExp(rows[200]!.listing.employerJobId)); assert.doesNotMatch(await panel.innerText(), /old-private|Unselected private/); assert.deepEqual(requests, []);
    await panel.getByLabel('Review Email', { exact: true }).check(); await panel.getByLabel('I understand and want to load only selected contact values into this local review', { exact: true }).check(); await panel.getByRole('button', { name: 'Review selected contact values', exact: true }).click(); await panel.getByText('Email: old-private@example.com', { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Edit saved application contacts', exact: true }).click(); const editor = page.getByRole('region', { name: 'Application contact profile', exact: true }); await editor.getByLabel('Application Email', { exact: true }).fill('new-private@example.com'); await editor.getByLabel('I reviewed these contact fields and want to save them locally', { exact: true }).check(); await editor.getByRole('button', { name: 'Save reviewed application contacts', exact: true }).click(); await editor.getByText('Reviewed application contacts saved locally.', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Return to application preparation', exact: true }).click(); await panel.getByText('Saved contact revision:', { exact: false }).waitFor(); assert.match(await panel.innerText(), new RegExp(rows[200]!.listing.employerJobId)); assert.doesNotMatch(await panel.innerText(), /old-private|new-private|Unselected private/);
    assert.equal(await panel.getByLabel('Review Email', { exact: true }).isChecked(), false); assert.equal(await panel.getByLabel('I understand and want to load only selected contact values into this local review', { exact: true }).isChecked(), false);
    await panel.getByLabel('Review Email', { exact: true }).check(); await panel.getByLabel('I understand and want to load only selected contact values into this local review', { exact: true }).check(); await panel.getByRole('button', { name: 'Review selected contact values', exact: true }).click(); await panel.getByText('Email: new-private@example.com', { exact: true }).waitFor(); assert.doesNotMatch(await panel.innerText(), /Unselected private/);
    assert.equal(requests.length, 2); for (const request of requests) assert.deepEqual((request as { selection: string[] }).selection, ['email']);
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })), { local: {}, session: {} }); assert.deepEqual(external, []); assert.deepEqual(errors, []);
  } finally { await browser.close(); await app.close(); await store.close(); }
});

test('hidden observation reads cannot render actionable jobs and stale profile responses stay out of a new profile', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const other = await store.createProfile(profileInput(), NOW); await seedObservations(store, profile, 1);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  let release!: () => void; let arrived!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); const requested = new Promise<void>(resolve => { arrived = resolve; }); let finished!: () => void; const done = new Promise<void>(resolve => { finished = resolve; });
  await page.route(`**/api/v1/profiles/${profile._id}/observation-history`, async route => { const response = await route.fetch(); arrived(); await gate; try { await route.fulfill({ response }); } finally { finished(); } });
  try {
    await connect(page, address, profile._id); await page.getByRole('button', { name: 'Jobs', exact: true }).click(); await requested; await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); release(); await done;
    const jobs = page.getByRole('region', { name: 'Observed job navigation', exact: true }); assert.equal(await jobs.locator('.job').count(), 0); await page.unroute(`**/api/v1/profiles/${profile._id}/observation-history`);
    await jobs.getByRole('button', { name: 'Newest observed jobs', exact: true }).click(); await jobs.locator('.job').waitFor();
    await page.getByLabel('Search profile', { exact: true }).selectOption(other._id); await jobs.getByText('No observed jobs yet.', { exact: false }).waitFor(); assert.equal(await jobs.locator('.job').count(), 0); assert.equal(await page.getByRole('button', { name: 'Prepare application contacts', exact: true }).count(), 0);
  } finally { release(); await browser.close(); await app.close(); await store.close(); }
});

test('contact editor locks on hide, fences pending reads and requires explicit reload without resuming save consent', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); await new ApplicationProfiles(store, TOKEN).save(profile._id, { email: 'editor-private@example.com' }, true, null, NOW);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  let release!: () => void; let arrived!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); const requested = new Promise<void>(resolve => { arrived = resolve; }); let finished!: () => void; const done = new Promise<void>(resolve => { finished = resolve; });
  await page.route(`**/api/v1/profiles/${profile._id}/application-profile`, async route => { const response = await route.fetch(); arrived(); await gate; try { await route.fulfill({ response }); } finally { finished(); } });
  try {
    await connect(page, address, profile._id); await page.getByRole('button', { name: 'Resume & skills', exact: true }).click(); await requested; await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); release(); await done;
    const editor = page.getByRole('region', { name: 'Application contact profile', exact: true }); await page.getByRole('region', { name: 'Locked resume workspace', exact: true }).waitFor(); assert.equal(await editor.count(), 0);
    await page.unroute(`**/api/v1/profiles/${profile._id}/application-profile`); await page.getByRole('button', { name: 'Reload resume workspace after hiding', exact: true }).click(); await page.waitForFunction(() => (document.querySelector('[aria-label="Application Email"]') as HTMLInputElement)?.value === 'editor-private@example.com');
    await editor.getByLabel('I reviewed these contact fields and want to save them locally', { exact: true }).check(); await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await page.getByRole('region', { name: 'Locked resume workspace', exact: true }).waitFor(); assert.equal(await editor.count(), 0);
    await page.getByRole('button', { name: 'Reload resume workspace after hiding', exact: true }).click(); await editor.getByLabel('Application Email', { exact: true }).waitFor(); assert.equal(await editor.getByLabel('I reviewed these contact fields and want to save them locally', { exact: true }).isChecked(), false);
    assert.equal((await new ApplicationProfiles(store, TOKEN).metadata(profile._id)).revision !== null, true);
  } finally { release(); await browser.close(); await app.close(); await store.close(); }
});

test('disconnect/reconnect with the same owner token cannot revive a delayed selected-contact response or clipboard approval', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); await seedObservations(store, profile, 1); await new ApplicationProfiles(store, TOKEN).save(profile._id, { email: 'late-private@example.com' }, true, null, NOW);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage(); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  let release!: () => void; let arrived!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); const requested = new Promise<void>(resolve => { arrived = resolve; }); let finished!: () => void; const done = new Promise<void>(resolve => { finished = resolve; });
  await page.route(`**/api/v1/profiles/${profile._id}/application-profile/selected`, async route => { const response = await route.fetch(); arrived(); await gate; try { await route.fulfill({ response }); } catch { /* The disconnected browser can abort before fulfillment. */ } finally { finished(); } });
  try {
    await connect(page, address, profile._id); await page.getByRole('button', { name: 'Jobs', exact: true }).click(); await page.getByRole('button', { name: 'Prepare application contacts', exact: true }).click(); const panel = page.getByRole('region', { name: 'Manual application preparation', exact: true }); await panel.getByText('Saved contact revision:', { exact: false }).waitFor();
    await panel.getByLabel('Review Email', { exact: true }).check(); await panel.getByLabel('I understand and want to load only selected contact values into this local review', { exact: true }).check(); await panel.getByRole('button', { name: 'Review selected contact values', exact: true }).click(); await requested;
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click(); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click(); await page.getByLabel('Search profile', { exact: true }).selectOption(profile._id); await panel.getByText('No contact values are loaded here until', { exact: false }).waitFor();
    release(); await done; assert.doesNotMatch(await panel.innerText(), /late-private/); assert.equal(await panel.getByRole('region', { name: 'Selected contact value review', exact: true }).count(), 0); assert.equal(await panel.getByRole('button', { name: 'Copy reviewed Email', exact: true }).count(), 0); assert.deepEqual(errors, []);
  } finally { release(); await browser.close(); await app.close(); await store.close(); }
});