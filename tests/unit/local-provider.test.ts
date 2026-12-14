import test from 'node:test';
import assert from 'node:assert/strict';
import { llamaCppAdapter, localProvider, type LlamaCall } from '../../packages/talent/src/local-provider.js';
import { embeddingSpike, installedModels, localConnectionCheck, localReview } from '../../packages/talent/src/local-model.js';

const name = 'Qwen3.8-27B-UD-Q4_K_S.gguf';
const id = `/models/qwen3.8-27b-gguf/unsloth-q4ks/${name}`;
const entry = { id, owned_by: 'llamacpp' };
const completed = (content: string) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] });
function fixture(response = completed('{"status":"ok"}'), calls: { route: string; body: unknown }[] = []) {
  const call: LlamaCall = async (route, body) => { calls.push({ route, body }); return route === '/v1/models' ? { data: [entry] } : response; };
  return llamaCppAdapter(call);
}
test('llama.cpp is explicitly selected at fixed loopback and absent consent never probes a server', async () => {
  assert.equal(localProvider().endpoint, '127.0.0.1:11434'); assert.equal(localProvider('llama-cpp').endpoint, '127.0.0.1:8020');
  assert.throws(() => localProvider('https://remote.example' as 'ollama'));
  const calls: { route: string; body: unknown }[] = []; const call = fixture(undefined, calls);
  await assert.rejects(localConnectionCheck(name, false, call), /consent/); await assert.rejects(localReview(name, false, 'React', [], call), /consent/);
  assert.deepEqual(calls, []);
});
test('Qwen3.8 llama.cpp adapter sends bounded text-only JSON completion without tools, personal text or server controls', async () => {
  const calls: { route: string; body: unknown }[] = []; const result = await localConnectionCheck(name, true, fixture(undefined, calls));
  assert.equal(result.status, 'connected-synthetic-verified'); assert.equal(result.personalDataSent, false); assert.equal(result.fallback, false);
  const inference = calls.filter(c => c.route === '/v1/chat/completions'); assert.equal(inference.length, 1);
  assert.deepEqual(inference[0]!.body, { model: id,
    messages: [{ role: 'system', content: 'Synthetic connection check. No tools. Return exactly the JSON object {"status":"ok"}.' }, { role: 'user', content: 'Return {"status":"ok"}. This is synthetic text only.' }],
    stream: false, temperature: 0, max_tokens: 32, response_format: { type: 'json_object' }, chat_template_kwargs: { enable_thinking: false }, reasoning_effort: 'none', cache_prompt: false });
  assert.ok(calls.every(c => ['/v1/models', '/v1/chat/completions'].includes(c.route)));
});
test('llama.cpp catalog rejects hostile names, remote owners, malformed shapes and ambiguous basenames', async () => {
  assert.deepEqual(await installedModels(llamaCppAdapter(async () => ({ data: [entry, null, {}, { id: 'remote', owned_by: 'cloud' }, { id: 'https://remote.example', owned_by: 'llamacpp' }, { id: '/models/../bad', owned_by: 'llamacpp' }, { ...entry, remote_host: 'x' }, { ...entry, status: { value: 'unloaded' } }, { ...entry, status: { value: 'sleeping' } }, { ...entry, status: null }] }))), [name]);
  for (const value of [{}, { data: {} }, { data: Array(101).fill(entry) }, { data: [entry, { ...entry, id: `/models/other/${name}` }] }]) await assert.rejects(installedModels(llamaCppAdapter(async () => value)));
});
test('llama.cpp cannot load an absent model or silently perform embeddings through Ollama', async () => {
  const calls: { route: string; body: unknown }[] = []; const call = fixture(undefined, calls);
  await assert.rejects(localConnectionCheck('missing.gguf', true, call), /already installed/);
  await assert.rejects(embeddingSpike(name, true, call), /does not advertise embedding/);
  await assert.rejects(call('/api/embed', { model: name }), /completion-only/);
  assert.equal(calls.some(c => c.route !== '/v1/models'), false);
});
test('llama.cpp completion rejects truncation, tool calls, refusals, missing roles and multiple choices without echoing rejected text', async () => {
  const message = { role: 'assistant', content: 'synthetic-private-marker' };
  for (const response of [{}, { choices: [] }, { choices: [{ message }] }, { choices: [{ finish_reason: 'length', message }] },
    { choices: [{ finish_reason: 'stop', message: { ...message, tool_calls: [] } }] }, { choices: [{ finish_reason: 'stop', message: { ...message, function_call: {} } }] },
    { choices: [{ finish_reason: 'stop', message: { ...message, refusal: 'blocked' } }] }, { choices: [{ finish_reason: 'stop', message: { content: message.content } }] },
    { choices: [completed('x').choices[0], completed('x').choices[0]] }, { error: 'synthetic-private-marker', ...completed('x') }]) {
    await assert.rejects(localConnectionCheck(name, true, fixture(response as ReturnType<typeof completed>)), error => error instanceof Error && !error.message.includes('synthetic-private-marker'));
  }
});
test('llama.cpp output shares exact synthetic and grounded quote validation with Ollama', async () => {
  await assert.rejects(localConnectionCheck(name, true, fixture(completed('{"status":"ok","extra":true}'))));
  const response = completed('{"mentions":[{"skill":"React","quote":"Build React interfaces"}]}');
  const review = await localReview(name, true, 'Build React interfaces', [], fixture(response));
  assert.equal(review.mentions.length, 1); assert.equal(review.mentions[0]!.verified, 'literal-quote-only-not-model-inference');
  await assert.rejects(localReview(name, true, 'No evidence', [], fixture(response)), /ungrounded/);
});
test('llama.cpp rechecks catalog before generation and propagates failure without trying another provider', async () => {
  let calls = 0;
  const call = llamaCppAdapter(async () => { calls++; return { data: calls <= 2 ? [entry] : [] }; });
  await assert.rejects(localConnectionCheck(name, true, call), /no longer loaded/); assert.equal(calls, 3);
  let failed = 0; await assert.rejects(localConnectionCheck(name, true, llamaCppAdapter(async () => { failed++; throw new Error('Synthetic offline'); })), /offline/); assert.equal(failed, 1);
});