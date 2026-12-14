import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { NOW, profileInput, testStore, TOKEN } from '../helpers.js';
const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` };
test('ChatGPT preparation API is authenticated/read-only; forged consent cannot enable account or model actions', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW); try {
    const url = '/api/v1/providers/chatgpt/preparation'; const before = (await store.db.listCollections().toArray()).map(c => c.name).sort();
    assert.equal((await app.inject({ url, headers: { host: headers.host } })).statusCode, 401);
    const result = await app.inject({ url, headers }); assert.equal(result.statusCode, 200); assert.equal(result.json().accountConnected, false); assert.equal(result.json().signInEnabled, false);
    assert.equal(result.json().sdkReview.revision, '0a36fefeb913055c8c7a1a29b63d82b96b2e841a'); assert.equal(result.json().sdkReview.hostIdTransmissionEnabled, false); assert.equal(result.json().sdkInstalled, false);
    assert.ok(result.json().blockers.some((b: string) => b.includes('durable cross-process disconnect fence')));
    assert.equal((await app.inject({ url: `${url}?consent=true`, headers })).statusCode, 400);
    for (const action of ['sign-in', 'models', 'synthetic-verification', 'disconnect']) {
      const actionUrl = `/api/v1/providers/chatgpt/${action}`;
      assert.equal((await app.inject({ method: 'POST', url: actionUrl, headers, payload: {} })).statusCode, 409);
      assert.equal((await app.inject({ method: 'POST', url: actionUrl, headers, payload: { consent: true, token: 'fake' } })).statusCode, 400);
      assert.equal((await app.inject({ method: 'POST', url: actionUrl, headers: { ...headers, origin: 'https://untrusted.example.com' }, payload: {} })).statusCode, 403);
    }
    assert.deepEqual((await store.db.listCollections().toArray()).map(c => c.name).sort(), before);
    assert.equal(await store.profiles.countDocuments(), 0); assert.equal(await store.runs.countDocuments(), 0);
  } finally { await app.close(); await store.close(); }
});
test('browser reviews ChatGPT registration preparation with no writes, external request, popup, sign-in or personal transmission', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); const app = await buildApp(store, TOKEN, () => NOW); const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const browser = await chromium.launch(); const page = await browser.newPage(); const external: string[] = []; const writes: string[] = []; const errors: string[] = []; let popups = 0;
  await page.route('**/*', route => { if (!route.request().url().startsWith(`${address}/`)) { external.push(route.request().url()); return route.abort(); } return route.continue(); });
  page.on('request', req => { if (req.method() !== 'GET') writes.push(req.url()); }); page.on('pageerror', e => errors.push(e.message)); page.on('popup', () => popups++);
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click(); await page.getByLabel('Search profile', { exact: true }).selectOption(p._id); await page.getByRole('button', { name: 'Resume & skills', exact: true }).click();
    await page.getByRole('button', { name: 'Review local ChatGPT connection preparation', exact: true }).click(); const panel = page.getByRole('region', { name: 'ChatGPT connector preparation', exact: true });
    await panel.getByText('preparation-only-not-connected', { exact: false }).waitFor(); assert.equal(await panel.getByRole('button', { name: 'Continue with ChatGPT — separate sign-in approval required', exact: true }).isDisabled(), true);
    await panel.getByRole('heading', { name: 'Pinned SDK source review — not integration', exact: true }).waitFor();
    assert.match(await panel.innerText(), /0a36fefeb913055c8c7a1a29b63d82b96b2e841a/); assert.match(await panel.innerText(), /Host-ID transmission remains disabled/);
    assert.match(await panel.innerText(), /durable cross-process disconnect fence/);
    assert.equal(await panel.getByRole('button', { name: 'Verify with synthetic subscription request — not authorized', exact: true }).isDisabled(), true); assert.equal(await panel.locator('a').count(), 0);
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await panel.screenshot({ path: '.local/chatgpt-preparation-mobile.png' });
    assert.deepEqual(external, []); assert.deepEqual(writes, []); assert.deepEqual(errors, []); assert.equal(popups, 0); assert.deepEqual(await store.profile(p._id), p);
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click(); assert.equal(await page.getByRole('region', { name: 'ChatGPT connector preparation' }).count(), 0);
  } finally { await browser.close(); await app.close(); await store.close(); }
});