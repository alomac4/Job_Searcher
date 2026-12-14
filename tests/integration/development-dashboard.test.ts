import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { NOW, profileInput, testStore, TOKEN } from '../helpers.js';
test('M4/M5 browser review, encryption, green region confirmation, candidate import and disconnect', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage(); const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  try {
    let releaseResume: () => void = () => {}; const resumeGate = new Promise<void>(resolve => { releaseResume = resolve; });
    let resumeRequested: () => void = () => {}; const requested = new Promise<void>(resolve => { resumeRequested = resolve; });
    await page.route(`**/api/v1/profiles/${p._id}/resume`, async route => { if (route.request().method() === 'GET') { resumeRequested(); await resumeGate; } await route.continue(); });
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace' }).click();
    await page.locator('select').first().selectOption(p._id); await page.getByRole('button', { name: 'Resume & skills', exact: true }).click();
    await requested;
    try {
      assert.equal(await page.getByLabel('Reviewed resume text').isDisabled(), true); assert.equal(await page.getByRole('button', { name: 'Save reviewed resume', exact: true }).isDisabled(), true);
      assert.equal(await page.getByLabel('Import resume (PDF or DOCX, 1 MB)').isDisabled(), true);
    } finally { releaseResume(); }
    await page.getByLabel('Reviewed resume text').fill('Synthetic developer with TypeScript and React experience.'); await page.getByLabel('Confirmed skills (comma separated)').fill('TypeScript, React'); await page.getByLabel('Use confirmed skills').check(); await page.getByRole('button', { name: 'Save reviewed resume', exact: true }).click();
    await page.getByText('Reviewed resume saved locally', { exact: false }).waitFor(); assert.equal(JSON.stringify(await store.db.collection('resumes').findOne()).includes('Synthetic developer'), false);
    await page.getByRole('button', { name: 'Employer research', exact: true }).click();
    await page.getByRole('button', { name: 'Preview DFW test: 50 miles from Arlington, Texas', exact: true }).click();
    assert.equal(await page.getByLabel('I confirm these exact').isChecked(), false); assert.equal(await store.db.collection('researchProjects').countDocuments(), 0);
    await page.getByRole('button', { name: 'Remove DFW test: 50 miles from Arlington City Hall (not entire metro)', exact: true }).click();
    await page.getByLabel('Region name', { exact: true }).fill('Synthetic Chicago radius'); await page.getByLabel('Latitude', { exact: true }).fill('41.88'); await page.getByLabel('Longitude', { exact: true }).fill('-87.63'); await page.getByRole('button', { name: 'Add radius region', exact: true }).click();
    await page.getByRole('img', { name: 'Map of intended search regions', exact: false }).waitFor(); assert.equal(await store.db.collection('researchProjects').countDocuments(), 0);
    await page.getByLabel('I confirm these exact').check(); await page.getByRole('button', { name: 'Save confirmed research area', exact: true }).click(); await page.getByText('Confirmed research scope saved', { exact: false }).waitFor(); assert.equal(await store.db.collection('researchProjects').countDocuments(), 1);
    await page.getByText('Import a permitted business dataset', { exact: false }).click(); await page.getByLabel('Business candidate JSON').fill(JSON.stringify([{ name: 'Synthetic map employer', website: 'https://synthetic.example.com', point: [-87.63, 41.88], provenance: 'Synthetic browser test dataset' }])); await page.getByRole('button', { name: 'Import business candidates', exact: true }).click(); await page.getByRole('heading', { name: 'Synthetic map employer', exact: true }).waitFor();
    assert.equal(await store.db.collection('researchCandidates').countDocuments({ status: 'needs-approval' }), 1); assert.equal((await store.profile(p._id)).sources.length, 1);
    await page.getByRole('button', { name: 'Use this confirmed area for job location matching', exact: true }).click(); await page.getByText('Confirmed map applied', { exact: false }).waitFor(); assert.equal((await store.profile(p._id)).searchArea?.confirmed, true); assert.equal((await store.profile(p._id)).schedule.enabled, false);
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await page.screenshot({ path: '.local/M4-M5-mobile-research.png', fullPage: true });
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click(); await page.getByLabel('Owner API token').waitFor(); assert.equal(await page.getByLabel('Reviewed resume text').count(), 0); assert.deepEqual(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })), { local: {}, session: {} }); assert.deepEqual(errors, []);
  } finally { await browser.close(); await app.close(); await store.close(); }
});