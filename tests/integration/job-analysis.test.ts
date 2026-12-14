import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { ResumeService } from '../../packages/talent/src/resumes.js';
import { OWNER_PAGE_BYTES } from '../../packages/storage/src/owner-reports.js';
import { NOW, profileInput, testStore, TOKEN } from '../helpers.js';
import { seedCollectedInventory, seedObservations } from '../client-lifecycle-fixture.js';
import { inventoryInput } from '../inventory-fixture.js';

const headers = { authorization: `Bearer ${TOKEN}` };
async function connect(page: Page, address: string, profileId: string) {
  await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click(); await page.getByLabel('Search profile', { exact: true }).selectOption(profileId); await page.getByRole('button', { name: 'Resume & skills', exact: true }).click();
}
test('analysis traverses observations and unreported collected jobs beyond 200 with literal scoped search, bounded DTOs and no writes', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(inventoryInput(), NOW); const other = await store.createProfile(profileInput(), NOW);
  const observations = await seedObservations(store, profile, 237); const foreign = await seedObservations(store, other, 1); const { service, run, rows } = await seedCollectedInventory(store, profile, 237);
  const title = 'C++ [remote] (.*)'; const chosen = observations.slice(201); const collected = rows.slice(201);
  await store.observations.updateMany({ _id: { $in: chosen.map(row => row._id) } }, { $set: { 'listing.title': title } });
  await service.jobs.updateMany({ _id: { $in: collected.map(row => row._id) } }, { $set: { 'listing.title': title, cycle: 0 } });
  const resumes = new ResumeService(store, TOKEN); const saved = await resumes.save(profile._id, { text: 'Private resume private@example.com', confirmedSkills: ['TypeScript'], useForMatching: false }, null, NOW);
  const app = await buildApp(store, TOKEN, () => NOW);
  try {
    for (const [url, ids] of [[`/api/v1/profiles/${profile._id}/analysis`, observations.map(row => row._id)], [`/api/v1/inventory/${run._id}/analysis`, rows.map(row => row._id).reverse()]] as const) {
      const found: string[] = []; let cursor = '';
      do {
        const response = await app.inject({ url: url + (cursor ? `?before=${cursor}` : ''), headers }); assert.equal(response.statusCode, 200, response.body); const data = response.json();
        assert.equal(data.statistics.denominator, 237); assert.equal(data.partial, false); assert.equal(data.resumeRevision, saved.revision); assert.ok(response.rawPayload.length < OWNER_PAGE_BYTES);
        assert.ok(data.jobs.length <= 20); assert.ok(data.jobs.every((job: { fit: string }) => job.fit === 'matching-disabled'));
        assert.equal(response.body.includes('private@example.com'), false); assert.equal(response.body.includes('fetchedEvidence'), false); found.push(...data.jobs.map((job: { id: string }) => job.id)); cursor = data.nextCursor ?? '';
      } while (cursor);
      assert.deepEqual(found, ids);
      const first = (await app.inject({ url: `${url}?title=${encodeURIComponent(title.toLowerCase())}`, headers })).json();
      assert.equal(first.statistics.denominator, 36); assert.equal(first.jobsShown, 20); assert.ok(first.jobs.every((job: { title: string }) => job.title === title));
      if (url.includes('/inventory/')) assert.ok(first.jobs.every((job: { currentlyObserved: boolean }) => job.currentlyObserved === false));
      const second = (await app.inject({ url: `${url}?title=${encodeURIComponent(title)}&before=${first.nextCursor}`, headers })).json(); assert.equal(second.jobsShown, 16); assert.equal(second.nextCursor, null);
      assert.equal((await app.inject({ url: `${url}?title=missing-title`, headers })).json().statistics.denominator, 0);
      for (const query of ['title=a&title=b', 'title=%00', 'title=' + 'x'.repeat(101), 'extra=true', 'before=invalid%2Fcursor']) assert.equal((await app.inject({ url: `${url}?${query}`, headers })).statusCode, 400);
      assert.equal((await app.inject({ url: `${url}?before=${foreign[0]!._id}`, headers })).statusCode, 404);
      assert.equal((await app.inject({ url })).statusCode, 401); assert.equal((await app.inject({ url, headers: { ...headers, origin: 'https://other.example' } })).statusCode, 403);
    }
    const recommendation = `/api/v1/inventory/${run._id}/resume-recommendations?jobId=${collected[0]!._id}`;
    const result = await app.inject({ url: recommendation, headers }); assert.equal(result.statusCode, 200); assert.equal(result.json().resumeRevision, saved.revision); assert.equal(result.body.includes('private@example.com'), false);
    assert.equal((await app.inject({ url: `/api/v1/inventory/${run._id}/resume-recommendations?jobId=${observations[0]!._id}`, headers })).statusCode, 404);
    assert.equal((await app.inject({ url: recommendation + '&extra=true', headers })).statusCode, 400);
    assert.equal((await app.inject({ url: '/api/v1/inventory/missing/analysis', headers })).statusCode, 404);
    assert.deepEqual(await resumes.read(profile._id), saved); assert.deepEqual(await store.profile(profile._id), profile);
    for (const name of ['reports', 'inventoryReports', 'reportItems', 'inventoryReportItems', 'analysisCache', 'outbox', 'deliveries', 'semanticChunks']) assert.equal(await store.db.collection(name).countDocuments(), 0);
  } finally { await app.close(); await store.close(); }
});

test('analysis statistics explicitly cap at 10,000 while analysis traversal and title search reach later records with oversized descriptions', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const rows = await seedObservations(store, profile, 10003);
  const target = rows[10002]!; const huge = 'No private resume here. '.repeat(90000) + ' Python';
  await store.observations.updateOne({ _id: target._id }, { $set: { 'listing.description': huge, 'listing.title': 'Later Python role' } });
  const app = await buildApp(store, TOKEN, () => NOW); const url = `/api/v1/profiles/${profile._id}/analysis`;
  try {
    const response = await app.inject({ url, headers }); assert.equal(response.statusCode, 200, response.body); const first = response.json(); assert.equal(first.partial, true); assert.equal(first.statisticsScanned, 10000); assert.equal(first.statistics.denominator, 10000);
    const last = (await app.inject({ url: `${url}?before=${rows[9999]!._id}`, headers })).json(); assert.equal(last.jobsShown, 3); assert.equal(last.nextCursor, null); assert.equal(last.jobs[2].id, target._id); assert.ok(last.jobs[2].skills.some((s: { skill: string }) => s.skill === 'Python'));
    const search = await app.inject({ url: `${url}?title=Later+Python`, headers }); assert.equal(search.statusCode, 200, search.body); assert.equal(search.json().partial, false); assert.equal(search.json().statistics.denominator, 1); assert.ok(search.rawPayload.length < 12000); assert.equal(search.body.includes(huge), false);
    assert.equal((await app.inject({ url: `${url}?title=Later+Python&before=${rows[0]!._id}`, headers })).statusCode, 404);
  } finally { await app.close(); await store.close(); }
});

test('browser skills review pages observations and collected inventory, reviews saved resume evidence and clears private state on hiding', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(inventoryInput(), NOW); const observations = await seedObservations(store, profile, 223); const { run, rows } = await seedCollectedInventory(store, profile, 223);
  await new ResumeService(store, TOKEN).save(profile._id, { text: 'Synthetic draft without React mention', confirmedSkills: ['TypeScript'], useForMatching: true }, null, NOW);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage(); const errors: string[] = []; const external: string[] = []; const writes: string[] = [];
  page.on('pageerror', error => errors.push(error.message)); page.on('request', request => { if (request.method() !== 'GET') writes.push(request.url()); });
  await page.route('**/*', route => { if (!route.request().url().startsWith(address + '/')) { external.push(route.request().url()); return route.abort(); } return route.continue(); });
  try {
    await connect(page, address, profile._id); await page.getByLabel('Reviewed resume text', { exact: true }).fill('Unsaved private draft'); await page.getByRole('button', { name: 'Analyse observed jobs', exact: true }).click();
    for (let i = 0; i < 11; i++) { await page.locator('summary').filter({ hasText: `${observations[i * 20]!.listing.title} ·` }).waitFor(); assert.equal(await page.locator('summary').filter({ hasText: / · confirmed-skill-overlap$/ }).count(), 20); await page.getByRole('button', { name: 'Next skills review jobs', exact: true }).click(); }
    await page.locator('summary').filter({ hasText: `${observations[220]!.listing.title} ·` }).waitFor(); assert.equal(await page.locator('summary').filter({ hasText: / · confirmed-skill-overlap$/ }).count(), 3);
    await page.getByRole('button', { name: 'List saved inventory for skills review', exact: true }).click(); await page.getByLabel('Skills review inventory', { exact: true }).selectOption(run._id); await page.getByRole('button', { name: 'Analyse selected collected inventory', exact: true }).click();
    await page.locator('summary').filter({ hasText: `${rows[222]!.listing.title} ·` }).waitFor(); await page.getByLabel('Filter skills review job titles', { exact: true }).fill(rows[201]!.listing.title); await page.getByRole('button', { name: 'Search all skills review job titles', exact: true }).click();
    const detail = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: `${rows[201]!.listing.title} ·` }) }); await detail.locator('summary').click(); await detail.getByRole('button', { name: 'Review evidence-linked resume recommendations', exact: true }).click();
    await page.getByRole('region', { name: 'Resume recommendations', exact: true }).waitFor(); assert.equal(await detail.getByRole('button', { name: 'Review with selected local model', exact: true }).count(), 0);
    assert.equal(await page.getByLabel('Reviewed resume text', { exact: true }).inputValue(), 'Unsaved private draft');
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await page.getByRole('region', { name: 'Locked resume workspace', exact: true }).waitFor(); assert.equal(await page.getByRole('region', { name: 'Resume recommendations', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Reload resume workspace after hiding', exact: true }).click(); await page.getByRole('button', { name: 'Analyse observed jobs', exact: true }).waitFor(); assert.equal(await page.getByLabel('Skills review inventory', { exact: true }).count(), 0); assert.equal(await page.getByRole('button', { name: 'Next skills review jobs', exact: true }).count(), 0);
    assert.deepEqual(errors, []); assert.deepEqual(external, []); assert.deepEqual(writes, []);
  } finally { await browser.close(); await app.close(); await store.close(); }
});

test('delayed analysis and recommendations cannot repopulate a hidden or reloaded resume workspace', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(inventoryInput(), NOW); await seedObservations(store, profile, 1);
  const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  let release!: () => void; let arrived!: () => void; let finished!: () => void;
  try {
    await connect(page, address, profile._id);
    for (const suffix of ['analysis', 'resume-recommendations?observationId=*']) {
      const gate = new Promise<void>(resolve => { release = resolve; }); const requested = new Promise<void>(resolve => { arrived = resolve; }); const done = new Promise<void>(resolve => { finished = resolve; });
      if (suffix !== 'analysis') { await page.getByRole('button', { name: 'Analyse observed jobs', exact: true }).click(); await page.locator('summary').filter({ hasText: /^Software Engineer/ }).click(); }
      const pattern = `**/api/v1/profiles/${profile._id}/${suffix}`;
      await page.route(pattern, async route => { const response = await route.fetch(); arrived(); await gate; try { await route.fulfill({ response }); } finally { finished(); } });
      await page.getByRole('button', { name: suffix === 'analysis' ? 'Analyse observed jobs' : 'Review evidence-linked resume recommendations', exact: true }).click(); await requested;
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await page.getByRole('button', { name: 'Reload resume workspace after hiding', exact: true }).click(); await page.getByLabel('Reviewed resume text', { exact: true }).fill('Newer private draft'); release(); await done;
      assert.equal(await page.getByText('Observed range:', { exact: false }).count(), 0); assert.equal(await page.getByRole('region', { name: 'Resume recommendations', exact: true }).count(), 0); assert.equal(await page.getByLabel('Reviewed resume text', { exact: true }).inputValue(), 'Newer private draft'); await page.unroute(pattern);
    }
  } finally { release?.(); await browser.close(); await app.close(); await store.close(); }
});