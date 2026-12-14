import test from 'node:test';
import assert from 'node:assert/strict';
import { OwnerApiClient } from '../../apps/web/src/owner-client.js';

test('owner client aborts disconnect and rejects a late response after reconnecting with the identical token', async t => {
  const client = new OwnerApiClient(); let release!: (value: Response) => void; let signal: AbortSignal | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => { assert.equal(url, '/api/v1/profiles'); signal = init.signal as AbortSignal; return new Promise<Response>(resolve => { release = resolve; }); });
  await assert.rejects(client.request('/profiles'), /Connect/); client.connect('synthetic-owner'); const pending = client.request('/profiles');
  client.disconnect(); assert.equal(signal?.aborted, true); client.connect('synthetic-owner'); release(new Response('{"old":true}'));
  await assert.rejects(pending, /Disconnected/);
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => { assert.deepEqual(init.headers, { Authorization: 'Bearer synthetic-owner' }); assert.equal(init.credentials, 'omit'); assert.equal(init.cache, 'no-store'); assert.equal(init.redirect, 'error'); return new Response('{"fresh":true}'); });
  assert.deepEqual(await client.request('/profiles'), { fresh: true });
});
test('owner client fences late JSON parsing, resets after failure and never dispatches unsafe paths', async t => {
  const client = new OwnerApiClient(); client.connect('synthetic-owner'); let finish!: (value: unknown) => void; let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return { ok: true, json: () => new Promise(resolve => { finish = resolve; }) } as Response; });
  const pending = client.request('/profiles'); await Promise.resolve(); client.disconnect(); client.connect('synthetic-owner'); finish({ late: true }); await assert.rejects(pending, /Disconnected/);
  for (const path of ['https://other.example', '//other.example', '/bad\\path', '/bad\npath']) await assert.rejects(client.request(path), /Connect/);
  assert.equal(calls, 1);
  t.mock.method(globalThis, 'fetch', async () => new Response('{"error":"Synthetic failure"}', { status: 409 })); await assert.rejects(client.request('/profiles'), /Synthetic failure/);
  t.mock.method(globalThis, 'fetch', async () => new Response('{"ok":true}')); assert.deepEqual(await client.request('/profiles'), { ok: true });
});