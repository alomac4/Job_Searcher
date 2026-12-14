import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { NOW, profileInput, testStore, TOKEN } from '../helpers.js';

test('local connection API rejects missing consent, unapproved endpoint overrides and unauthorized callers', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` }; const url = '/api/v1/providers/local/connection-check';
  try {
    assert.equal((await app.inject({ method: 'POST', url, headers: { host: headers.host }, payload: { model: 'synthetic', consent: true } })).statusCode, 401);
    for (const payload of [{ model: 'synthetic', consent: false }, { model: 'synthetic' }, { model: 'synthetic', consent: true, endpoint: 'https://remote.example' }, { model: 'https://remote.example', consent: true }, { model: 'synthetic', consent: true, provider: 'remote' }, { model: 'synthetic', consent: false, provider: 'llama-cpp' }]) {
      assert.equal((await app.inject({ method: 'POST', url, headers, payload })).statusCode, 400);
    }
    assert.equal((await app.inject({ method: 'POST', url, headers: { ...headers, origin: 'https://remote.example' }, payload: { model: 'synthetic', consent: true } })).statusCode, 403);
    assert.equal(await store.runs.countDocuments(), 0);
  } finally { await app.close(); await store.close(); }
});
test('browser explicitly selects local model and performs synthetic check, with no automatic probe or personal payload', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const app = await buildApp(store, TOKEN, () => NOW);
  const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  const calls: { url: string; body: unknown }[] = []; const errors: string[] = []; const external: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const request = route.request();
    if (!request.url().startsWith(`${address}/`)) { external.push(request.url()); return route.abort(); }
    if (request.url().includes('/providers/local/')) {
      calls.push({ url: request.url(), body: request.postDataJSON() });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(request.url().endsWith('/models') ? { models: ['qwen3.6:27b'] } : { status: 'connected-synthetic-verified', syntheticOnly: true, personalDataSent: false, fallback: false }) });
    }
    return route.continue();
  });
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click();
    await page.getByLabel('Search profile', { exact: true }).selectOption(profile._id); await page.getByRole('button', { name: 'Resume & skills', exact: true }).click();
    const check = page.getByRole('button', { name: 'Test local connection with synthetic text', exact: true });
    assert.equal(await check.isDisabled(), true); assert.equal(calls.length, 0);
    await page.getByLabel('Allow this page to contact my local Ollama service for the actions I request', { exact: true }).check();
    await page.getByRole('button', { name: 'List installed local models', exact: true }).click(); await page.getByLabel('Local model', { exact: true }).selectOption('qwen3.6:27b');
    await check.click(); await page.getByText('"connected-synthetic-verified"', { exact: false }).waitFor();
    assert.equal(calls.length, 2); assert.deepEqual(calls[1]!.body, { model: 'qwen3.6:27b', consent: true, provider: 'ollama' });
    await page.getByLabel('Allow this page to contact my local Ollama service for the actions I request', { exact: true }).uncheck(); assert.equal(await check.isDisabled(), true);
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(external, []); assert.deepEqual(errors, []); assert.deepEqual(await store.profile(profile._id), profile);
  } finally { await browser.close(); await app.close(); await store.close(); }
});