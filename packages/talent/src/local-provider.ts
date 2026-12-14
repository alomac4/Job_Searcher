import { InputError } from '../../domain/src/index.js';
import { localJsonRequest, localRequest, type LocalCall } from './local-model.js';

export type LocalProvider = 'ollama' | 'llama-cpp';
export type LlamaCall = (route: '/v1/models' | '/v1/chat/completions', body?: unknown) => Promise<Record<string, unknown>>;
const llamaRequest: LlamaCall = (route, body) => localJsonRequest(8020, route, body);
function record(value: unknown): value is Record<string, unknown> { return Boolean(value && typeof value === 'object' && !Array.isArray(value)); }
// Expose a bounded basename to the existing local-model contract, not an arbitrary path/URL.
async function catalog(call: LlamaCall) {
  const response = await call('/v1/models');
  if (!Array.isArray(response.data) || response.data.length > 100) throw new InputError('Malformed llama.cpp loaded-model catalog.');
  const models = response.data.flatMap((entry: unknown) => {
    if (!record(entry) || entry.owned_by !== 'llamacpp' || typeof entry.id !== 'string' || entry.id.length > 500 ||
      !/^(?:\/models\/)?[\w][\w./-]*$/.test(entry.id) || entry.id.includes('..') || entry.id.includes('//') || /cloud/i.test(entry.id) || entry.remote_host || entry.remote_model ||
      (entry.status !== undefined && (!record(entry.status) || entry.status.value !== 'loaded'))) return [];
    const name = entry.id.split('/').at(-1)!;
    return /^[\w][\w.-]{0,149}$/.test(name) ? [{ name, id: entry.id }] : [];
  });
  if (new Set(models.map(m => m.name)).size !== models.length) throw new InputError('Ambiguous llama.cpp model names; select a server with unique loaded models.');
  return models;
}
// Small compatibility adapter: existing consent, synthetic completion and quote checks are shared.
// No embeddings, tools, media, router model loading, arbitrary endpoint or fallback is exposed.
export function llamaCppAdapter(call: LlamaCall = llamaRequest): LocalCall {
  return async (route, body) => {
    if (route === '/api/embed') throw new InputError('This llama.cpp connection is completion-only. Select Ollama and an embedding model explicitly.');
    if (route === '/api/tags') return { models: await catalog(call) };
    if (!record(body) || typeof body.model !== 'string') throw new InputError('Select an already loaded llama.cpp model.');
    const model = (await catalog(call)).find(m => m.name === body.model);
    if (!model) throw new InputError('Selected model is no longer loaded in llama.cpp. No model load or fallback was started.');
    if (route === '/api/show') return { capabilities: ['completion'] };
    if (route !== '/api/generate' || typeof body.system !== 'string' || typeof body.prompt !== 'string' || !record(body.options) ||
      body.stream !== false || body.think !== false || body.format !== 'json' || body.system.length > 2000 || body.prompt.length > 25000 ||
      !Number.isInteger(body.options.num_predict) || Number(body.options.num_predict) < 1 || Number(body.options.num_predict) > 500) throw new InputError('Unsupported bounded llama.cpp request.');
    const response = await call('/v1/chat/completions', {
      model: model.id, messages: [{ role: 'system', content: body.system }, { role: 'user', content: body.prompt }],
      stream: false, temperature: 0, max_tokens: body.options.num_predict, response_format: { type: 'json_object' },
      chat_template_kwargs: { enable_thinking: false }, reasoning_effort: 'none', cache_prompt: false
    });
    const choices = response.choices;
    if (response.error || !Array.isArray(choices) || choices.length !== 1 || !record(choices[0]) || choices[0].finish_reason !== 'stop' ||
      !record(choices[0].message) || choices[0].message.role !== 'assistant' || typeof choices[0].message.content !== 'string' ||
      choices[0].message.tool_calls !== undefined || choices[0].message.function_call !== undefined || choices[0].message.refusal) {
      throw new InputError('Local llama.cpp response was incomplete or unsupported; no output or fallback accepted.');
    }
    return { done: true, done_reason: 'stop', response: choices[0].message.content };
  };
}
export function localProvider(provider: LocalProvider = 'ollama') {
  if (provider === 'ollama') return { call: localRequest, endpoint: '127.0.0.1:11434' };
  if (provider === 'llama-cpp') return { call: llamaCppAdapter(), endpoint: '127.0.0.1:8020' };
  throw new InputError('Select a supported local provider; arbitrary endpoints are disabled.');
}