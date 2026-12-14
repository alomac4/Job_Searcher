import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { ApplicationProfiles } from '../../packages/talent/src/application-profiles.js';
import { ResumeService } from '../../packages/talent/src/resumes.js';
import { NOW, TOKEN, profileInput, testStore } from '../helpers.js';

test('browser explicitly reviews contact candidates, saves encrypted contacts and clears on disconnect without external requests', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); const profiles = new ApplicationProfiles(store, TOKEN);
  const resumes = new ResumeService(store, TOKEN); const resume = await resumes.save(p._id, { text: 'Synthetic resume contact@example.com\n+1 312-555-0100\nhttps://portfolio.example.com', confirmedSkills: [], useForMatching: false }, null, NOW);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  const external: string[] = []; const errors: string[] = []; const writes: string[] = [];
  await page.route('**/*', route => { if (!route.request().url().startsWith(`${address}/`)) { external.push(route.request().url()); return route.abort(); } return route.continue(); });
  page.on('pageerror', e => errors.push(e.message)); page.on('request', request => { if (request.method() !== 'GET') writes.push(request.url()); });
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace' }).click();
    await page.getByLabel('Search profile', { exact: true }).selectOption(p._id); await page.getByRole('button', { name: 'Resume & skills', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Application contact profile', exact: true });
    await panel.getByLabel('Application First name', { exact: true }).fill('Synthetic Owner');
    const save = panel.getByRole('button', { name: 'Save reviewed application contacts', exact: true }); assert.equal(await save.isDisabled(), true);
    await panel.getByRole('button', { name: 'Review resume contact candidates for application profile', exact: true }).click();
    await panel.getByRole('button', { name: 'Use email candidate in application draft', exact: true }).click(); assert.equal(await panel.getByLabel('Application Email', { exact: true }).inputValue(), 'contact@example.com');
    assert.equal(await profiles.rows.countDocuments(), 0); assert.deepEqual(writes, []);
    const confirmation = panel.getByLabel('I reviewed these contact fields and want to save them locally', { exact: true }); await confirmation.check();
    await panel.getByLabel('Application City', { exact: true }).fill('Chicago'); assert.equal(await confirmation.isChecked(), false); await confirmation.check(); await save.click();
    await panel.getByText('Reviewed application contacts saved locally.', { exact: false }).waitFor(); assert.equal(writes.length, 1); assert.match(writes[0]!, /application-profile$/);
    assert.deepEqual((await profiles.read(p._id)).fields, { firstName: 'Synthetic Owner', email: 'contact@example.com', city: 'Chicago' });
    await page.getByLabel('Reviewed resume text', { exact: true }).fill('Unsaved edited resume'); assert.equal(await panel.getByRole('button', { name: 'Use email candidate in application draft', exact: true }).count(), 0);
    await panel.getByLabel('Application First name', { exact: true }).fill('Discarded draft'); await panel.getByRole('button', { name: 'Reload application contacts and discard draft', exact: true }).click();
    await page.waitForFunction(() => (document.querySelector('[aria-label="Application First name"]') as HTMLInputElement)?.value === 'Synthetic Owner');
    assert.deepEqual(await resumes.read(p._id), resume);
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })), { local: {}, session: {} });
    await panel.getByRole('button', { name: 'Delete saved application contacts', exact: true }).click(); await panel.getByText('Saved application contacts deleted.', { exact: false }).waitFor(); assert.equal(await profiles.rows.countDocuments(), 0);
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click(); assert.equal(await page.getByRole('region', { name: 'Application contact profile', exact: true }).count(), 0);
    assert.deepEqual(external, []); assert.deepEqual(errors, []);
  } finally { await browser.close(); await app.close(); await store.close(); }
});

test('browser stale contact saves retain draft and require reload rather than overwriting another revision', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); const profiles = new ApplicationProfiles(store, TOKEN);
  const initial = await profiles.save(p._id, { firstName: 'Original' }, true, null, NOW);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace' }).click();
    await page.getByLabel('Search profile', { exact: true }).selectOption(p._id); await page.getByRole('button', { name: 'Resume & skills', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Application contact profile', exact: true }); await panel.getByLabel('Application First name', { exact: true }).fill('My draft');
    await profiles.save(p._id, { firstName: 'Newer saved name' }, true, initial.revision, NOW);
    await panel.getByLabel('I reviewed these contact fields and want to save them locally', { exact: true }).check(); await panel.getByRole('button', { name: 'Save reviewed application contacts', exact: true }).click();
    await panel.getByRole('alert').filter({ hasText: /changed/ }).waitFor(); assert.equal(await panel.getByLabel('Application First name', { exact: true }).inputValue(), 'My draft');
    assert.equal((await profiles.read(p._id)).fields?.firstName, 'Newer saved name');
    await panel.getByRole('button', { name: 'Reload application contacts and discard draft', exact: true }).click();
    await page.waitForFunction(() => (document.querySelector('[aria-label="Application First name"]') as HTMLInputElement)?.value === 'Newer saved name');
  } finally { await browser.close(); await app.close(); await store.close(); }
});

test('browser blocks editing during contact loading and after unreadable data until explicit recovery', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); const profiles = new ApplicationProfiles(store, `${TOKEN}-old`);
  const saved = await profiles.save(p._id, { firstName: 'Unreadable synthetic contact' }, true, null, NOW);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let requested!: () => void; const arrived = new Promise<void>(resolve => { requested = resolve; });
  await page.route(`**/api/v1/profiles/${p._id}/application-profile`, async route => { if (route.request().method() === 'GET') { requested(); await gate; } await route.continue(); });
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace' }).click();
    await page.getByLabel('Search profile', { exact: true }).selectOption(p._id); await page.getByRole('button', { name: 'Resume & skills', exact: true }).click(); await arrived;
    const panel = page.getByRole('region', { name: 'Application contact profile', exact: true }); assert.equal(await panel.getByLabel('Application First name', { exact: true }).isDisabled(), true);
    assert.equal(await panel.getByRole('button', { name: 'Save reviewed application contacts', exact: true }).isDisabled(), true); release();
    await panel.getByRole('alert').filter({ hasText: /Cannot read/ }).waitFor(); assert.equal(await panel.getByLabel('Application First name', { exact: true }).isDisabled(), true);
    assert.equal((await profiles.metadata(p._id)).revision, saved.revision);
    await panel.getByRole('button', { name: 'Delete saved application contacts', exact: true }).click(); await panel.getByText('Saved application contacts deleted.', { exact: false }).waitFor();
    await panel.getByLabel('Application First name', { exact: true }).fill('Recovered synthetic contact'); assert.equal(await profiles.rows.countDocuments(), 0);
  } finally { release(); await browser.close(); await app.close(); await store.close(); }
});

test('late application contact response cannot cross a profile switch', { timeout: 60000 }, async () => {
  const store = await testStore(); const first = await store.createProfile({ ...profileInput(), name: 'First contacts' }, NOW); const second = await store.createProfile({ ...profileInput(), name: 'Second contacts' }, NOW);
  const profiles = new ApplicationProfiles(store, TOKEN); await profiles.save(first._id, { firstName: 'First private contact' }, true, null, NOW); await profiles.save(second._id, { firstName: 'Second private contact' }, true, null, NOW);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); let requested!: () => void; const arrived = new Promise<void>(resolve => { requested = resolve; }); let finished!: () => void; const done = new Promise<void>(resolve => { finished = resolve; });
  await page.route(`**/api/v1/profiles/${first._id}/application-profile`, async route => { const result = await route.fetch(); requested(); await gate; try { await route.fulfill({ response: result }); } finally { finished(); } });
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace' }).click();
    await page.getByLabel('Search profile', { exact: true }).selectOption(first._id); await page.getByRole('button', { name: 'Resume & skills', exact: true }).click(); await arrived;
    await page.getByLabel('Search profile', { exact: true }).selectOption(second._id);
    const panel = page.getByRole('region', { name: 'Application contact profile', exact: true });
    await page.waitForFunction(() => (document.querySelector('[aria-label="Application First name"]') as HTMLInputElement)?.value === 'Second private contact');
    const response = page.waitForResponse(result => result.url().endsWith(`/profiles/${first._id}/application-profile`)); release(); await done; await response;
    assert.equal(await panel.getByLabel('Application First name', { exact: true }).inputValue(), 'Second private contact');
    assert.equal(await panel.getByText('First private contact', { exact: true }).count(), 0);
    assert.equal((await profiles.read(first._id)).fields?.firstName, 'First private contact');
  } finally { release(); await browser.close(); await app.close(); await store.close(); }
});