// Explicit opt-in smoke, synthetic job text only. Run before/after, never during shared DB suites.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { SemanticService } from '../dist/packages/talent/src/semantic.js';
import { testStore, profileInput, fixture, listing, NOW } from '../dist/tests/helpers.js';
import { MonitoringWorker } from '../dist/apps/worker/src/worker.js';
import { localRequest } from '../dist/packages/talent/src/local-model.js';
if (!process.argv.includes('--synthetic-local-consent')) throw new Error('Explicit --synthetic-local-consent required; this clears only job_monitor_tests.');
const store = await testStore(); const model = 'nomic-embed-text:v1.5';
const metrics = []; const measure = async (name, run) => { const start = performance.now(); const result = await run(); metrics.push({ name, milliseconds: Math.round(performance.now() - start) }); return result; };
try {
  const p = await store.createProfile(profileInput(), NOW);
  const descriptions = ['TypeScript backend developer building Node.js APIs, PostgreSQL databases and Docker services.', 'TypeScript React frontend engineer building accessible web interfaces and browser design systems.', 'TypeScript tooling engineer. Primarily nursing patient care, hospital clinical practice and medical chart review.', 'TypeScript integration engineer. Primarily warehouse logistics, forklift operations and inventory shipping.'];
  await store.importFixture(p._id, fixture(descriptions.map((description, i) => listing({ employerJobId: `semantic-live-${i}`, title: ['Backend software engineer', 'Frontend software engineer', 'Clinical systems engineer', 'Warehouse operations engineer'][i], description }))));
  await store.enqueue(p._id, 'synthetic-semantic-live', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
  let semantic = new SemanticService(store);
  const first = await measure('first-index-batch', () => semantic.index(p._id, model, true)); assert.equal(first.processed, 3); assert.equal(first.remaining, 1);
  semantic = new SemanticService(store);
  const second = await measure('resumed-index-batch', () => semantic.index(p._id, model, true)); assert.equal(second.processed, 1);
  assert.equal((await semantic.index(p._id, model, true)).processed, 0);
  const result = await measure('semantic-query', () => semantic.search(p._id, model, true, 'Backend developer building server APIs with Node and relational databases'));
  assert.equal(result.indexedJobs, 4); assert.equal(new Set(result.results.map(r => r.observationId)).size, 4); assert.equal(result.results[0].title, 'Backend software engineer');
  const chunks = await semantic.chunks.find({ profileId: p._id }).toArray(); assert.ok(chunks.every(c => c.vector.length === 768)); assert.equal(chunks.length, 4);
  const tags = await localRequest('/api/tags');
  const evidence = { success: true, synthetic: true, model, digest: tags.models.find(m => m.name === model)?.digest, at: new Date().toISOString(), metrics, first, second, chunks: chunks.length, dimensions: 768, results: result, label: 'Small synthetic end-to-end capability check, not resume-fit quality or production latency benchmark. No personal resume or employer network requests.' };
  await writeFile('.local/dfw/semantic-live-smoke.json', JSON.stringify(evidence, null, 2)); console.log(JSON.stringify(evidence, null, 2));
} finally { await store.close(); }