import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Route } from 'playwright';
import { profile, TOKEN } from '../helpers.js';

// Exercise the built renderer without a database, model, private config or listener.
test('built resume workspace refuses hidden mounting and hidden responses before a visibility event', { timeout: 60000 }, async () => {
  const browser = await chromium.launch(); const page = await browser.newPage(); const origin = 'http://127.0.0.1:30991';
  const profiles = [profile(), { ...profile(), _id: 'second-synthetic-profile', name: 'Second profile' }];
  const privateReads: string[] = []; const external: string[] = []; const errors: string[] = [];
  let finishProfile: (() => void) | undefined; let profileArrived!: () => void;
  const profileRequested = new Promise<void>(resolve => { profileArrived = resolve; });
  let finishResume: (() => void) | undefined; let resumeArrived!: () => void;
  const resumeRequested = new Promise<void>(resolve => { resumeArrived = resolve; });
  let delayResume = false;
  const json = (route: Route, value: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(value) });
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { external.push(url.origin); return route.abort(); }
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: await readFile('dist/web/index.html') });
    if (/^\/assets\/[a-zA-Z0-9_.-]+\.(?:js|css)$/.test(url.pathname)) return route.fulfill({ contentType: url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css', body: await readFile(path.join('dist/web', url.pathname.slice(1))) });
    const endpoint = url.pathname.replace('/api/v1', '');
    if (endpoint === '/profiles') return json(route, { profiles });
    const selected = profiles.find(p => endpoint === `/profiles/${p._id}`);
    if (selected) {
      if (selected === profiles[1] && !finishProfile) { await new Promise<void>(resolve => { finishProfile = resolve; profileArrived(); }); }
      return json(route, selected);
    }
    if (endpoint.endsWith('/reports')) return json(route, { reports: [] });
    if (endpoint.endsWith('/runs')) return json(route, { runs: [] });
    if (endpoint.endsWith('/source-health')) return json(route, { sources: [], alerts: [] });
    privateReads.push(endpoint);
    if (endpoint.endsWith('/application-profile')) return json(route, { fields: {}, revision: null, updatedAt: null });
    if (endpoint.endsWith('/resume')) {
      if (delayResume) { delayResume = false; await new Promise<void>(resolve => { finishResume = resolve; resumeArrived(); }); }
      return json(route, { resume: { text: 'Synthetic private resume', confirmedSkills: [], useForMatching: false }, revision: 'synthetic-revision' });
    }
    errors.push(`Unexpected synthetic endpoint ${endpoint}`); return route.abort();
  });
  const visibility = async (value: 'visible' | 'hidden', event = true) => page.evaluate(({ value, event }) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value });
    if (event) document.dispatchEvent(new Event('visibilitychange'));
  }, { value, event });
  try {
    await page.goto(origin); await page.getByLabel('Owner API token').fill(TOKEN); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click();
    await page.getByLabel('Search profile', { exact: true }).selectOption(profiles[0]!._id); await page.getByRole('button', { name: 'Resume & skills', exact: true }).click();
    await page.getByLabel('Reviewed resume text', { exact: true }).fill('Visible draft'); privateReads.length = 0;
    await page.getByLabel('Search profile', { exact: true }).selectOption(profiles[1]!._id); await profileRequested; await visibility('hidden'); finishProfile!();
    const locked = page.getByRole('region', { name: 'Locked resume workspace', exact: true }); await locked.waitFor(); assert.equal(privateReads.length, 0);
    await locked.getByRole('button').click(); assert.equal(privateReads.length, 0); await visibility('visible'); assert.equal(await locked.count(), 1);
    delayResume = true; await locked.getByRole('button').click(); await resumeRequested;
    await visibility('hidden', false); finishResume!(); await locked.waitFor();
    assert.equal(await page.getByLabel('Reviewed resume text', { exact: true }).count(), 0); assert.equal(privateReads.some(endpoint => endpoint.endsWith('/resume/revisions')), false);
    await visibility('visible'); assert.equal(await locked.count(), 1); await locked.getByRole('button').click();
    await page.waitForFunction(() => (document.querySelector('[aria-label="Reviewed resume text"]') as HTMLTextAreaElement)?.value === 'Synthetic private resume');
    assert.equal(await page.getByLabel('Allow this page to contact my local Ollama service for the actions I request', { exact: true }).isChecked(), false);
    assert.deepEqual(external, []); assert.deepEqual(errors, []);
  } finally { finishProfile?.(); finishResume?.(); await browser.close(); }
});
