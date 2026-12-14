import test from 'node:test';
import assert from 'node:assert/strict';
import { SemanticService } from '../../packages/talent/src/semantic.js';
import type { LocalCall } from '../../packages/talent/src/local-model.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { NOW, testStore, profileInput, fixture, listing } from '../helpers.js';
test('semantic real-Mongo batches checkpoint, reuse, version invalidation and stale exclusion', async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); await store.importFixture(p._id, fixture(Array.from({ length: 5 }, (_, i) => listing({ employerJobId: `semantic-${i}`, description: i % 2 ? 'TypeScript frontend interfaces' : 'TypeScript backend databases' })))); await store.enqueue(p._id, 'semantic-observe', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    let calls = 0; let digest = 'digest-v1'; const call: LocalCall = async (route, body) => {
      if (route === '/api/tags') return { models: [{ name: 'synthetic-embedding', digest }] }; if (route === '/api/show') return {};
      calls++; const input = (body as { input: string[] }).input; return { embeddings: input.map(s => s.includes('backend') ? [1, 0] : [0, 1]) };
    };
    let service = new SemanticService(store, call); await assert.rejects(service.index(p._id, 'synthetic-embedding', false)); assert.equal(calls, 0);
    const first = await service.index(p._id, 'synthetic-embedding', true); assert.equal(first.processed, 3); assert.equal(first.remaining, 2);
    service = new SemanticService(store, call); assert.equal((await service.index(p._id, 'synthetic-embedding', true)).processed, 2); assert.equal((await service.index(p._id, 'synthetic-embedding', true)).processed, 0);
    const result = await service.search(p._id, 'synthetic-embedding', true, 'backend'); assert.equal(result.indexedJobs, 5); assert.equal(result.results[0]?.score, 1); assert.match(result.results[0]!.excerpt, /backend/);
    const old = (await store.observations.findOne())!; await store.observations.updateOne({ _id: old._id }, { $set: { 'listing.description': 'Changed TypeScript content' } }); assert.equal((await service.search(p._id, 'synthetic-embedding', true, 'backend')).staleChunksIgnored, 1);
    digest = 'digest-v2'; await assert.rejects(service.search(p._id, 'synthetic-embedding', true, 'backend')); assert.equal((await service.index(p._id, 'synthetic-embedding', true)).processed, 3);
    assert.equal(await store.items.countDocuments(), 5);
  } finally { await store.close(); }
});
test('semantic partial model failure cannot save incomplete chunks as completed', async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); await store.importFixture(p._id, fixture([listing()])); await store.enqueue(p._id, 'semantic-failure', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    const service = new SemanticService(store, async route => route === '/api/tags' ? { models: [{ name: 'synthetic', digest: 'v1' }] } : route === '/api/show' ? {} : { embeddings: [[NaN]] });
    await assert.rejects(service.index(p._id, 'synthetic', true)); assert.equal(await store.db.collection('semanticChunks').countDocuments(), 0);
  } finally { await store.close(); }
});
test('Nomic semantic indexing and retrieval use distinct publisher task prefixes', async () => {
  const store = await testStore(); try {
    const p = await store.createProfile(profileInput(), NOW); await store.importFixture(p._id, fixture([listing()])); await store.enqueue(p._id, 'nomic-prefix-observe', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    const calls: string[][] = [];
    const service = new SemanticService(store, async (route, body) => {
      if (route === '/api/tags') return { models: [{ name: 'nomic-embed-text:v1.5', digest: 'synthetic-prefix-contract' }] };
      if (route === '/api/show') return { capabilities: ['embedding'] };
      const input = (body as { input: string[] }).input; calls.push(input); return { embeddings: input.map(() => [1, 0]) };
    });
    await service.index(p._id, 'nomic-embed-text:v1.5', true); await service.search(p._id, 'nomic-embed-text:v1.5', true, 'TypeScript');
    assert.ok(calls[0]?.every(s => s.startsWith('search_document: '))); assert.deepEqual(calls[1], ['search_query: TypeScript']);
    const stored = await service.chunks.findOne(); assert.ok(stored); assert.equal(stored.text.startsWith('search_document: '), false, 'Task prefix must not contaminate original evidence text');
  } finally { await store.close(); }
});