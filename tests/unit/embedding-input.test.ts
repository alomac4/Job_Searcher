import test from 'node:test';
import assert from 'node:assert/strict';
import { embeddingInput, embeddingProtocol } from '../../packages/talent/src/embedding-input.js';
import { embeddingSpike } from '../../packages/talent/src/local-model.js';
test('Nomic retrieval task prefixes are explicit and index-versioned; unrelated models unchanged', () => {
  assert.equal(embeddingInput('nomic-embed-text:v1.5', 'document', 'Job text'), 'search_document: Job text');
  assert.equal(embeddingInput('nomic-embed-text:v1.5', 'query', 'Find work'), 'search_query: Find work');
  assert.equal(embeddingInput('publisher/nomic-embed-text:v1.5', 'query', 'text'), 'search_query: text');
  assert.equal(embeddingInput('other-model', 'document', 'Job text'), 'Job text');
  assert.equal(embeddingProtocol('not-nomic-embed-text:v1'), 'plain-text-v1');
});
test('synthetic Nomic embedding spike uses query vs document input contract', async () => {
  let input: string[] = [];
  await embeddingSpike('nomic-embed-text:v1.5', true, async (route, body) => route === '/api/tags' ? { models: [{ name: 'nomic-embed-text:v1.5' }] } : route === '/api/show' ? { capabilities: ['embedding'] } : (input = (body as { input: string[] }).input, { embeddings: [[1, 0], [0, 1], [1, 0]] }));
  assert.ok(input[0]?.startsWith('search_query: ')); assert.ok(input.slice(1).every(s => s.startsWith('search_document: ')));
});