import test from 'node:test';
import assert from 'node:assert/strict';
import { installedModels, localConnectionCheck, localReview, type LocalCall } from '../../packages/talent/src/local-model.js';

function provider(result: Record<string, unknown>, calls: { route: string; body: unknown }[] = []): LocalCall {
  return async (route, body) => {
    calls.push({ route, body });
    return route === '/api/tags' ? { models: [{ name: 'qwen3.6:27b' }] } : route === '/api/show' ? { capabilities: ['completion'] } : result;
  };
}
test('local synthetic connection is consent gated and sends only bounded fixed text, without tools or fallback', async () => {
  const calls: { route: string; body: unknown }[] = [];
  const call = provider({ done: true, done_reason: 'stop', response: '{"status":"ok"}' }, calls);
  await assert.rejects(localConnectionCheck('qwen3.6:27b', false, call), /consent/); assert.equal(calls.length, 0);
  const result = await localConnectionCheck('qwen3.6:27b', true, call);
  assert.equal(result.status, 'connected-synthetic-verified'); assert.equal(result.personalDataSent, false); assert.equal(result.fallback, false);
  assert.deepEqual(calls.map(c => c.route), ['/api/tags', '/api/show', '/api/generate']);
  assert.deepEqual(calls[2]!.body, { model: 'qwen3.6:27b', stream: false, think: false, keep_alive: 0,
    options: { temperature: 0, num_predict: 32, num_ctx: 4096 }, format: 'json',
    system: 'Synthetic connection check. No tools. Return exactly the JSON object {"status":"ok"}.',
    prompt: 'Return {"status":"ok"}. This is synthetic text only.' });
});
test('local synthetic check rejects partial, truncated, malformed and unexpected responses without echoing output', async () => {
  for (const response of [
    { response: '{"status":"ok"}' }, { done: true, done_reason: 'length', response: '{"status":"ok"}' },
    { done: true, done_reason: 'stop', response: '{"status":"ok","secret":"synthetic-private"}' },
    { done: true, done_reason: 'stop', response: 'synthetic-private' },
    { done: true, done_reason: 'stop', response: 'null' }
  ]) await assert.rejects(localConnectionCheck('qwen3.6:27b', true, provider(response)), error => error instanceof Error && !error.message.includes('synthetic-private'));
});
test('local connection rejects unsupported capabilities, uninstalled names and remote metadata before generation', async () => {
  for (const info of [{ capabilities: ['embedding'] }, { remote_model: 'remote' }, { remote_host: 'https://remote.example' }, { details: { family: 'cloud' } }]) {
    const routes: string[] = [];
    await assert.rejects(localConnectionCheck('qwen3.6:27b', true, async route => { routes.push(route); return route === '/api/tags' ? { models: [{ name: 'qwen3.6:27b' }] } : info; }));
    assert.deepEqual(routes, ['/api/tags', '/api/show']);
  }
  let calls = 0; await assert.rejects(localConnectionCheck('https://remote.example', true, async () => { calls++; return {}; })); assert.equal(calls, 0);
});
test('installed catalog handles hostile shapes, excludes remote aliases and deduplicates without crashing', async () => {
  assert.deepEqual(await installedModels(async () => ({ models: [null, 5, [], {}, { name: 'valid' }, { name: 'valid' }, { name: 'remote', remote_model: 'x' }, { name: 'remote2', details: { family: 'cloud' } }] })), ['valid']);
  await assert.rejects(installedModels(async () => ({})), /Malformed/);
});
test('grounded local reviews reject truncation even when partial JSON happens to parse', async () => {
  await assert.rejects(localReview('qwen3.6:27b', true, 'React interfaces', [], provider({ done: true, done_reason: 'length', response: '{"mentions":[]}' })), /unsupported or ungrounded/);
});