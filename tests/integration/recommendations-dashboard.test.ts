import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { ResumeService } from '../../packages/talent/src/resumes.js';
import { fixture, listing, NOW, profileInput, testStore, TOKEN } from '../helpers.js';
test('browser reviews draft contact fields and saved-revision recommendations without models, transmissions or implicit saves', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW);
  await store.importFixture(p._id, fixture([listing({ description: 'TypeScript React Docker' })])); await store.enqueue(p._id, 'recommendations-ui', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
  const resumes = new ResumeService(store, TOKEN); const saved = await resumes.save(p._id, { text: 'Synthetic TypeScript resume\ncontact@example.com\n+1 312-555-0100\nhttps://portfolio.example.com', confirmedSkills: ['TypeScript', 'React'], useForMatching: false }, null, NOW);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage(); const external: string[] = []; const errors: string[] = []; const writes: string[] = [];
  await page.route('**/*', route => { if (!route.request().url().startsWith(`${address}/`)) { external.push(route.request().url()); return route.abort(); } return route.continue(); });
  page.on('pageerror', e => errors.push(e.message)); page.on('request', req => { if (req.method() !== 'GET') writes.push(req.url()); });
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace' }).click(); await page.getByLabel('Search profile', { exact: true }).selectOption(p._id); await page.getByRole('button', { name: 'Resume & skills', exact: true }).click();
    await page.getByRole('button', { name: 'Review literal contact field suggestions', exact: true }).click(); await page.getByText('3 unconfirmed contact candidates', { exact: false }).waitFor();
    await page.getByLabel('Reviewed resume text', { exact: true }).fill('Unsaved draft without contacts'); assert.equal(await page.getByText('3 unconfirmed contact candidates', { exact: false }).count(), 0);
    await page.getByRole('button', { name: 'Analyse observed jobs', exact: true }).click(); await page.getByText('Observed range:', { exact: false }).waitFor();
    await page.locator('summary').filter({ hasText: /^Software Engineer/ }).click(); await page.getByRole('button', { name: 'Review evidence-linked resume recommendations', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Resume recommendations', exact: true }); await panel.getByText('React · confirmed-not-mentioned', { exact: true }).waitFor();
    assert.equal((await panel.innerText()).includes('contact@example.com'), false); assert.ok((await panel.innerText()).includes(saved.revision));
    assert.equal(await page.getByLabel('Reviewed resume text', { exact: true }).inputValue(), 'Unsaved draft without contacts'); assert.deepEqual(await resumes.read(p._id), saved);
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await page.screenshot({ path: '.local/recommendations-mobile.png', fullPage: true });
    assert.deepEqual(writes, []); assert.deepEqual(external, []); assert.deepEqual(errors, []); await page.getByRole('button', { name: 'Disconnect', exact: true }).click(); assert.equal(await page.getByRole('region', { name: 'Resume recommendations' }).count(), 0);
  } finally { await browser.close(); await app.close(); await store.close(); }
});