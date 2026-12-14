import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { ResumeService } from '../../packages/talent/src/resumes.js';
import { NOW, profileInput, testStore, TOKEN } from '../helpers.js';

async function connect(page: Page, address: string, profileId: string) {
  await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click(); await page.getByLabel('Search profile', { exact: true }).selectOption(profileId); await page.getByRole('button', { name: 'Resume & skills', exact: true }).click();
}
const gate = () => { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };

test('a resume workspace mounted during a hidden profile load stays locked until visible explicit reload', { timeout: 60000 }, async () => {
  const store = await testStore(); const first = await store.createProfile(profileInput(), NOW); const secondInput = profileInput(); secondInput.name = 'Second synthetic profile'; const second = await store.createProfile(secondInput, NOW);
  await new ResumeService(store, TOKEN).save(second._id, { text: 'Hidden profile private resume', confirmedSkills: [], useForMatching: false }, null, NOW);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  const requested = gate(), release = gate(); const privateReads: string[] = [];
  await page.route(`**/api/v1/profiles/${second._id}`, async route => { const response = await route.fetch(); requested.release(); await release.promise; await route.fulfill({ response }); });
  page.on('request', request => { if (request.url().includes(`/profiles/${second._id}/`) && /\/(?:resume|application-profile)(?:[/?]|$)/.test(request.url())) privateReads.push(request.url()); });
  try {
    await connect(page, address, first._id); await page.getByLabel('Reviewed resume text', { exact: true }).fill('First profile local draft');
    await page.getByLabel('Search profile', { exact: true }).selectOption(second._id); await requested.promise;
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
    release.release(); const locked = page.getByRole('region', { name: 'Locked resume workspace', exact: true }); await locked.waitFor();
    assert.equal(privateReads.length, 0); assert.equal(await page.getByLabel('Reviewed resume text', { exact: true }).count(), 0);
    await locked.getByRole('button').click(); assert.equal(privateReads.length, 0);
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
    assert.equal(await locked.count(), 1); assert.equal(privateReads.length, 0);
    await locked.getByRole('button').click(); await page.waitForFunction(() => (document.querySelector('[aria-label="Reviewed resume text"]') as HTMLTextAreaElement)?.value === 'Hidden profile private resume');
    assert.ok(privateReads.some(url => url.endsWith('/resume'))); assert.ok(privateReads.some(url => url.endsWith('/application-profile')));
  } finally { release.release(); await browser.close(); await app.close(); await store.close(); }
});

test('resume hide unmounts drafts, decrypted revisions and candidates and resets provider consent without storage writes', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const resumes = new ResumeService(store, TOKEN);
  const first = await resumes.save(profile._id, { text: 'Older private TypeScript resume', confirmedSkills: ['TypeScript'], useForMatching: false }, null, NOW);
  const saved = await resumes.save(profile._id, { text: 'Current resume private@example.com', confirmedSkills: [], useForMatching: false }, first.revision, NOW);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage(); const external: string[] = []; const writes: string[] = [];
  await page.route('**/*', route => { if (!route.request().url().startsWith(address + '/')) { external.push(route.request().url()); return route.abort(); } return route.continue(); }); page.on('request', request => { if (request.method() !== 'GET') writes.push(request.url()); });
  try {
    await connect(page, address, profile._id); await page.getByLabel('Reviewed resume text', { exact: true }).fill('Unsaved private@example.com');
    await page.getByRole('button', { name: 'List saved resume revisions', exact: true }).click(); await page.getByLabel('Previous resume revision', { exact: true }).selectOption(first.revision); await page.getByRole('button', { name: 'Compare previous version with draft', exact: true }).click(); await page.getByLabel('Previous saved resume text', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Review literal contact field suggestions', exact: true }).click(); await page.getByText('1 unconfirmed contact candidates', { exact: false }).waitFor();
    await page.getByLabel('Allow this page to contact my local Ollama service for the actions I request', { exact: true }).check();
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
    const locked = page.getByRole('region', { name: 'Locked resume workspace', exact: true }); await locked.waitFor(); assert.equal(await page.getByLabel('Reviewed resume text', { exact: true }).count(), 0); assert.equal(await page.getByLabel('Previous saved resume text', { exact: true }).count(), 0); assert.equal((await page.locator('body').innerText()).includes('private@example.com'), false);
    await locked.getByRole('button').click(); assert.equal(await locked.count(), 1);
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' }); document.dispatchEvent(new Event('visibilitychange')); }); assert.equal(await locked.count(), 1);
    await locked.getByRole('button').click(); await page.waitForFunction(() => (document.querySelector('[aria-label="Reviewed resume text"]') as HTMLTextAreaElement)?.value === 'Current resume private@example.com');
    assert.equal(await page.getByLabel('Allow this page to contact my local Ollama service for the actions I request', { exact: true }).isChecked(), false); assert.equal(await page.getByLabel('Previous saved resume text', { exact: true }).count(), 0); assert.deepEqual(await resumes.read(profile._id), saved); assert.deepEqual(external, []); assert.deepEqual(writes, []);
    assert.deepEqual(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })), { local: {}, session: {} });
  } finally { await browser.close(); await app.close(); await store.close(); }
});

test('late failed resume read after hide and explicit reload cannot replace a fresh draft or dispatch fallback metadata', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); await new ResumeService(store, TOKEN).save(profile._id, { text: 'Saved private resume', confirmedSkills: [], useForMatching: false }, null, NOW);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage(); const requested = gate(), release = gate(), finished = gate(); let reads = 0; let metadata = 0;
  page.on('request', request => { if (request.url().endsWith('/resume/revisions')) metadata++; });
  await page.route(`**/api/v1/profiles/${profile._id}/resume`, async route => {
    if (++reads !== 1) return route.continue(); requested.release(); await release.promise;
    try { await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'Old private failure' }) }); } finally { finished.release(); }
  });
  try {
    await connect(page, address, profile._id); await requested.promise; await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await page.getByRole('button', { name: 'Reload resume workspace after hiding', exact: true }).click();
    await page.getByLabel('Reviewed resume text', { exact: true }).fill('New unsaved private draft'); const response = page.waitForResponse(result => result.url().endsWith(`/profiles/${profile._id}/resume`) && result.status() === 400); release.release(); await finished.promise; await response;
    assert.equal(await page.getByLabel('Reviewed resume text', { exact: true }).inputValue(), 'New unsaved private draft'); assert.equal(await page.getByText('Old private failure', { exact: true }).count(), 0); assert.equal(metadata, 0); assert.equal(reads, 2);
  } finally { release.release(); await browser.close(); await app.close(); await store.close(); }
});

test('already accepted resume save remains persisted but its delayed response cannot revive a locked or reloaded workspace', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const resumes = new ResumeService(store, TOKEN);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage(); const requested = gate(), release = gate(), finished = gate();
  await page.route(`**/api/v1/profiles/${profile._id}/resume`, async route => {
    if (route.request().method() !== 'PUT') return route.continue(); const response = await route.fetch(); requested.release(); await release.promise; try { await route.fulfill({ response }); } finally { finished.release(); }
  });
  try {
    await connect(page, address, profile._id); await page.getByLabel('Reviewed resume text', { exact: true }).fill('Accepted private save'); await page.getByRole('button', { name: 'Save reviewed resume', exact: true }).click(); await requested.promise;
    assert.equal((await resumes.read(profile._id)).resume?.text, 'Accepted private save'); await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await page.getByRole('region', { name: 'Locked resume workspace', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Reload resume workspace after hiding', exact: true }).click(); await page.getByLabel('Reviewed resume text', { exact: true }).fill('Newer unsaved draft'); release.release(); await finished.promise;
    assert.equal(await page.getByLabel('Reviewed resume text', { exact: true }).inputValue(), 'Newer unsaved draft'); assert.equal(await page.getByText('Reviewed resume saved locally', { exact: false }).count(), 0); assert.equal((await resumes.read(profile._id)).resume?.text, 'Accepted private save');
  } finally { release.release(); await browser.close(); await app.close(); await store.close(); }
});

test('file extraction waiting on browser file reading cannot dispatch personal data after hide and reload', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage(); const extraction: string[] = [];
  page.on('request', request => { if (request.url().endsWith('/resume/extract')) extraction.push(request.url()); });
  try {
    await connect(page, address, profile._id); await page.getByLabel('Reviewed resume text', { exact: true }).fill('New local draft');
    await page.evaluate(() => {
      const state = window as unknown as { releaseFile: () => void; readingFile: boolean };
      File.prototype.arrayBuffer = function () { state.readingFile = true; return new Promise<ArrayBuffer>(resolve => { state.releaseFile = () => resolve(new Uint8Array([37, 80, 68, 70]).buffer); }); };
    });
    await page.getByLabel('Import resume (PDF or DOCX, 1 MB)', { exact: true }).setInputFiles({ name: 'synthetic.pdf', mimeType: 'application/pdf', buffer: Buffer.from('synthetic-not-a-real-personal-document') });
    await page.waitForFunction(() => (window as unknown as { readingFile: boolean }).readingFile); await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await page.getByRole('button', { name: 'Reload resume workspace after hiding', exact: true }).click(); await page.getByLabel('Reviewed resume text', { exact: true }).fill('Fresh reloaded draft');
    await page.evaluate(() => (window as unknown as { releaseFile: () => void }).releaseFile()); assert.equal(await page.getByLabel('Reviewed resume text', { exact: true }).inputValue(), 'Fresh reloaded draft'); assert.deepEqual(extraction, []); assert.equal(await store.db.collection('resumes').countDocuments(), 0);
  } finally { await browser.close(); await app.close(); await store.close(); }
});
