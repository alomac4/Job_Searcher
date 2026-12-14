import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { InventoryService } from '../../packages/research/src/inventory.js';
import { InventoryReports } from '../../packages/research/src/inventory-reports.js';
import { NOW, TOKEN, testStore } from '../helpers.js';
import { inventoryInput, options, posting, response, resolvePublic } from '../inventory-fixture.js';

test('isolated browser load-more and virtualized infinite scrolling retain all details across resumable rendering without writes', { timeout: 90000 }, async () => {
  const store = await testStore(); let time = Date.parse(NOW); const clock = () => new Date(time).toISOString();
  try {
    const input = inventoryInput(); input.sources[0]!.live!.adapter = 'browser-html';
    const profile = await store.createProfile(input, NOW); const inventory = new InventoryService(store, clock);
    const run = await inventory.authorize(profile._id, options({ dynamic: true })); const requested: string[] = [];
    const hooks = { resolve: resolvePublic, dispatch: async (url: URL) => {
      requested.push(url.href); const match = /J-(\d+)/.exec(url.pathname);
      if (match) return response(posting(Number(match[1])));
      return response(`<html><head></head><body><div id="jobs"><a href="/careers/jobs/J-0">Job zero</a></div><button type="button" id="more">Load more jobs</button><script>
        let n=0;const jobs=document.getElementById('jobs'),button=document.getElementById('more');
        button.onclick=()=>{n++;jobs.innerHTML='<a href="/careers/jobs/J-'+n+'">Job '+n+'</a>';if(n===5)button.remove()};
        fetch('/careers/apply/1').catch(()=>{});fetch('/careers/write',{method:'POST',body:'forbidden'}).catch(()=>{});
      </script></body></html>`);
    } };
    for (let i = 0; i < 10; i++) { await new InventoryService(store, clock).tick(hooks); time += 6000; if ((await inventory.get(run._id)).status === 'complete-observed') break; }
    const done = await inventory.get(run._id); assert.equal(done.status, 'complete-observed'); assert.equal(done.uniqueJobs, 6);
    assert.ok(requested.filter(url => url.endsWith('/careers')).length >= 2); assert.ok(requested.every(url => !/apply|write/.test(url)));
    assert.ok(done.warnings.includes('dynamic-stability-is-not-employer-inventory-proof'));
    await inventory.control(run._id, 'cancel');
    const scrollInput = inventoryInput(); scrollInput.sources[0]!.origin = 'https://scroll.example.com'; scrollInput.sources[0]!.live = { adapter: 'browser-html', entryUrl: 'https://scroll.example.com/careers', paths: ['/careers'] };
    const scrollProfile = await store.createProfile(scrollInput, NOW); const scroll = await inventory.authorize(scrollProfile._id, options({ dynamic: true, requestKey: 'scroll' }));
    const scrolling = { resolve: resolvePublic, dispatch: async (url: URL) => {
      const match = /J-(\d+)/.exec(url.pathname); if (match) return response(posting(Number(match[1]), { url: `/careers/jobs/J-${match[1]}` }));
      return response(`<html><head></head><body style="height:10000px"><div id="jobs"><a href="/careers/jobs/J-0">Job</a></div><script>let n=0;window.addEventListener('scroll',()=>{if(n<4){n++;document.getElementById('jobs').innerHTML='<a href="/careers/jobs/J-'+n+'">Job '+n+'</a>'}})</script></body></html>`);
    } };
    for (let i = 0; i < 10; i++) { await inventory.tick(scrolling); time += 6000; if ((await inventory.get(scroll._id)).status === 'complete-observed') break; }
    assert.equal((await inventory.get(scroll._id)).status, 'complete-observed'); assert.equal((await inventory.get(scroll._id)).uniqueJobs, 5);
  } finally { await store.close(); }
});

test('authenticated browser receives full inventory report and keywords, acknowledges rendering and preserves token/HTML isolation', { timeout: 60000 }, async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW); const browser = await chromium.launch();
  try {
    const profile = await store.createProfile(inventoryInput(), NOW); const inventory = new InventoryService(store, () => NOW);
    const run = await inventory.authorize(profile._id, options());
    await inventory.tick({ resolve: resolvePublic, dispatch: async () => response(posting(2, { url: '/careers', title: '<img src=x onerror=alert(1)> Software Engineer' })) });
    assert.equal((await inventory.get(run._id)).status, 'complete-observed');
    const reports = new InventoryReports(store); const report = await reports.reports.findOne(); assert.ok(report);
    const address = await app.listen({ host: '127.0.0.1', port: 0 }); const page = await browser.newPage(); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace' }).click();
    await page.getByLabel('Search profile', { exact: true }).selectOption(profile._id);
    await page.getByRole('button', { name: 'Public inventory', exact: true }).click(); await page.getByRole('heading', { name: 'Public job inventory' }).waitFor();
    await page.locator('.report-row').first().click(); await page.getByRole('heading', { name: 'Inventory report', exact: true }).waitFor();
    await page.getByText('Authenticated browser acknowledged rendering', { exact: false }).waitFor();
    await page.getByText('Full published description and evidence', { exact: true }).click(); await page.getByText('Evidence-based job keywords and resume suggestions', { exact: true }).click();
    assert.equal(await page.locator('.job img').count(), 0); assert.match(await page.locator('.job').innerText(), /Full TypeScript SQL role 2/);
    assert.match(await page.locator('.job').innerText(), /Unknown|unknown/); assert.match(await page.locator('.job').innerText(), /TypeScript/);
    assert.ok((await reports.reports.findOne())?.browserReceiptAt); assert.deepEqual(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })), { local: {}, session: {} });
    const authorization = page.getByRole('button', { name: 'Authorize public inventory', exact: true }); assert.equal(await authorization.isDisabled(), true);
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click(); await page.getByLabel('Owner API token').waitFor(); assert.equal(await page.getByRole('heading', { name: 'Inventory report', exact: true }).count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await app.close(); await store.close(); }
});