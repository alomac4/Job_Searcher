import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { buildApp } from '../../apps/server/src/app.js';
import { NOW, profileInput, testStore, TOKEN } from '../helpers.js';

test('llama.cpp routes reject unknown providers/endpoints and embedding fallback before dispatch', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` };
  try {
    for (const payload of [{ consent: false, provider: 'llama-cpp' }, { consent: true, provider: 'remote' }, { consent: true, provider: 'llama-cpp', endpoint: 'http://remote.example' }]) {
      assert.equal((await app.inject({ method: 'POST', url: '/api/v1/providers/local/models', headers, payload })).statusCode, 400);
    }
    for (const url of ['/api/v1/providers/local/embedding-spike', '/api/v1/profiles/synthetic/semantic-index', '/api/v1/profiles/synthetic/semantic-search']) {
      assert.equal((await app.inject({ method: 'POST', url, headers, payload: { consent: true, provider: 'llama-cpp', model: 'synthetic', ...(url.endsWith('semantic-search') ? { query: 'synthetic' } : {}) } })).statusCode, 400);
    }
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/providers/local/models', headers: { host: headers.host }, payload: { consent: true, provider: 'llama-cpp' } })).statusCode, 401);
  } finally { await app.close(); await store.close(); }
});
test('browser explicitly opts into Qwen3.8 llama.cpp, resets consent/model/output on provider switch and disables embeddings', { timeout: 60000 }, async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const app = await buildApp(store, TOKEN, () => NOW);
  const address = await app.listen({ host: '127.0.0.1', port: 0 }); const browser = await chromium.launch(); const page = await browser.newPage();
  const calls: { url: string; body: unknown }[] = []; const errors: string[] = []; const external: string[] = []; const name = 'Qwen3.8-27B-UD-Q4_K_S.gguf';
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const request = route.request(); if (!request.url().startsWith(`${address}/`)) { external.push(request.url()); return route.abort(); }
    if (request.url().includes('/providers/local/')) {
      calls.push({ url: request.url(), body: request.postDataJSON() });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(request.url().endsWith('/models') ? { models: [name] } : { status: 'connected-synthetic-verified', endpoint: '127.0.0.1:8020', provider: 'llama-cpp' }) });
    }
    return route.continue();
  });
  try {
    await page.goto(address); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click();
    await page.getByLabel('Search profile', { exact: true }).selectOption(profile._id); await page.getByRole('button', { name: 'Resume & skills', exact: true }).click();
    await page.getByLabel('Local provider', { exact: true }).selectOption('llama-cpp'); assert.equal(calls.length, 0);
    const consent = page.getByLabel('Allow this page to contact my local llama.cpp service for the actions I request', { exact: true });
    const check = page.getByRole('button', { name: 'Test local connection with synthetic text', exact: true });
    assert.equal(await check.isDisabled(), true); await consent.check();
    await page.getByRole('button', { name: 'List installed local models', exact: true }).click(); await page.getByLabel('Local model', { exact: true }).selectOption(name);
    await check.click(); await page.getByText('"connected-synthetic-verified"', { exact: false }).waitFor();
    assert.deepEqual(calls.map(c => c.body), [{ consent: true, provider: 'llama-cpp' }, { model: name, consent: true, provider: 'llama-cpp' }]);
    assert.equal(await page.getByRole('button', { name: 'Test embeddings with synthetic text', exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: 'Index next local embedding batch', exact: true }).isDisabled(), true);
    await page.getByLabel('Local provider', { exact: true }).selectOption('ollama');
    assert.equal(await page.getByLabel('Local model', { exact: true }).inputValue(), ''); assert.equal(await check.isDisabled(), true);
    assert.equal(await page.getByLabel('Allow this page to contact my local Ollama service for the actions I request', { exact: true }).isChecked(), false);
    assert.equal(await page.getByText('"connected-synthetic-verified"', { exact: false }).count(), 0); assert.equal(calls.length, 2);
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(external, []); assert.deepEqual(errors, []); assert.deepEqual(await store.profile(profile._id), profile);
  } finally { await browser.close(); await app.close(); await store.close(); }
});