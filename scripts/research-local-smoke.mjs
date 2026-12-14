// Read-only saved-candidate/API/browser check. Never approves origins or starts research.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { Store } from '../dist/packages/storage/src/index.js';
import { runtimeConfig } from '../dist/packages/domain/src/config.js';
import { ResearchService } from '../dist/packages/research/src/index.js';
import { buildApp } from '../dist/apps/server/src/app.js';
if (!process.argv.includes('--saved-data-only')) throw Error('Explicit --saved-data-only required. This script never imports, approves or fetches candidates.');
const profileId = process.argv.find(a => a.startsWith('--profile='))?.slice('--profile='.length);
if (!profileId) throw Error('Select an existing --profile=ID explicitly.');
const config = runtimeConfig(); const store = await Store.connect(config.uri, config.db); const research = new ResearchService(store);
let app; let browser;
try {
  const beforeProfile = JSON.stringify(await store.profile(profileId)); const start = performance.now(); const summary = await research.profileSummary(profileId); const summaryMs = Math.round(performance.now() - start);
  assert.ok(summary.totalCandidates > 0); const project = summary.projects[0]; assert.ok(project);
  const pageStart = performance.now(); const first = await research.overview(project.id); const firstPageMs = Math.round(performance.now() - pageStart); const candidate = first.candidates.find(c => c.website); assert.ok(candidate);
  const filterStart = performance.now(); const matches = await research.overview(project.id, '', { query: candidate.website }); const filteredMs = Math.round(performance.now() - filterStart);
  assert.ok(matches.candidates.some(c => c._id === candidate._id));
  app = await buildApp(store, config.token); const address = await app.listen({ host: '127.0.0.1', port: 0 }); browser = await chromium.launch(); const page = await browser.newPage(); const external = []; const errors = [];
  await page.route('**/*', route => { if (!route.request().url().startsWith(`${address}/`)) { external.push(route.request().url()); return route.abort(); } return route.continue(); });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(address); await page.getByLabel('Owner API token').fill(config.token); await page.getByRole('button', { name: 'Connect workspace', exact: true }).click(); await page.getByLabel('Search profile', { exact: true }).selectOption(profileId);
  await page.getByRole('button', { name: 'Employer research', exact: true }).click(); await page.getByRole('heading', { name: 'Saved candidate progress', exact: true }).waitFor();
  await page.getByText(`${summary.totalCandidates.toLocaleString()} candidate records across`, { exact: false }).waitFor(); await page.getByLabel('Saved research project').selectOption(project.id);
  await page.getByLabel('Candidate name or website', { exact: true }).fill(candidate.website); await page.getByRole('button', { name: 'Filter saved candidates', exact: true }).click(); await page.getByRole('heading', { name: candidate.name, exact: true }).waitFor();
  await page.getByText('matching saved candidate records.', { exact: false }).waitFor(); await page.screenshot({ path: '.local/saved-candidate-progress-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await page.screenshot({ path: '.local/saved-candidate-progress-mobile.png', fullPage: true });
  assert.deepEqual(external, []); assert.deepEqual(errors, []); assert.equal(JSON.stringify(await store.profile(profileId)), beforeProfile); assert.deepEqual(await research.profileSummary(profileId), summary);
  const evidence = { success: true, at: new Date().toISOString(), profileId, totalCandidates: summary.totalCandidates, projects: summary.totalProjects, counts: summary.counts, selectedProjectCandidates: Object.values(first.counts).reduce((a, b) => a + b, 0), matchingCandidates: matches.matchingCount, summaryMs, firstPageMs, filteredMs, profileUnchanged: true, summaryUnchanged: true, externalRendererRequests: external.length, browserErrors: errors.length, mobileOverflow: false, label: 'Read-only real saved candidate navigation check, not employer/hiring verification or a production performance guarantee.' };
  await writeFile('.local/saved-candidate-progress-smoke.json', JSON.stringify(evidence, null, 2)); console.log(JSON.stringify(evidence, null, 2));
} finally { await browser?.close(); await app?.close(); await store.close(); }