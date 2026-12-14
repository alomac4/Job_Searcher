import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadReport } from '../../apps/web/src/report-download.js';

test('report download refuses unsafe/aborted/stale scope before fetching and excludes credentials from URL', async t => {
  let calls = 0; t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => { calls++; assert.equal(input, '/api/v1/reports/safe-report/export'); assert.equal(init.credentials, 'omit'); assert.equal(init.redirect, 'error'); assert.deepEqual(init.headers, { Authorization: 'Bearer synthetic-secret-token' }); return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } }); });
  const controller = new AbortController(); for (const id of ['../bad', 'report?token=secret', '']) await assert.rejects(downloadReport('legacy', id, 'synthetic-secret-token', controller.signal, () => true), /scope/);
  await assert.rejects(downloadReport('legacy', 'safe-report', 'synthetic-secret-token', controller.signal, () => false), /scope/); assert.equal(calls, 0);
  await assert.rejects(downloadReport('legacy', 'safe-report', 'synthetic-secret-token', controller.signal, () => true), /No partial/); assert.equal(calls, 1);
  controller.abort(); await assert.rejects(downloadReport('legacy', 'safe-report', 'synthetic-secret-token', controller.signal, () => true), /scope/); assert.equal(calls, 1);
});
test('browser download refuses more than 64 MiB and cancels stream without creating a Blob URL', async t => {
  const chunk = new Uint8Array(1024 * 1024); let count = 0; let cancelled = false; let published = false;
  t.mock.method(URL, 'createObjectURL', () => { published = true; return 'blob:must-not-be-created'; });
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(chunk); if (++count > 66) controller.close(); }, cancel() { cancelled = true; } }), { headers: { 'content-type': 'application/x-ndjson' } }));
  await assert.rejects(downloadReport('inventory', 'safe-report', 'synthetic', new AbortController().signal, () => true), /exceeds 64 MiB/); assert.equal(cancelled, true); assert.equal(published, false);
});
test('collected inventory download uses its exact owner-authenticated collection endpoint without query filters', async t => {
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => { assert.equal(input, '/api/v1/inventory/safe-collection/export'); assert.deepEqual(init.headers, { Authorization: 'Bearer synthetic' }); return new Response('{}', { status: 404 }); });
  await assert.rejects(downloadReport('collected', 'safe-collection', 'synthetic', new AbortController().signal, () => true), /No partial/);
});
test('observed download is profile-scoped and never substitutes a limited report endpoint', async t => {
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => { assert.equal(input, '/api/v1/profiles/safe-profile/observation-history/export'); assert.equal(init.credentials, 'omit'); return new Response('{}', { status: 404 }); });
  await assert.rejects(downloadReport('observed', 'safe-profile', 'synthetic', new AbortController().signal, () => true), /No partial/);
});
test('stream error, late scope invalidation and abort never publish partial downloads', async t => {
  let published = false; t.mock.method(URL, 'createObjectURL', () => { published = true; return 'blob:must-not-be-created'; });
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array([1])); controller.error(new Error('synthetic stream interruption')); } }), { headers: { 'content-type': 'application/x-ndjson' } }));
  await assert.rejects(downloadReport('legacy', 'safe-report', 'synthetic', new AbortController().signal, () => true), /interruption/);
  let current = true; t.mock.method(globalThis, 'fetch', async () => { current = false; return new Response('complete-looking', { headers: { 'content-type': 'application/x-ndjson' } }); });
  await assert.rejects(downloadReport('legacy', 'safe-report', 'synthetic', new AbortController().signal, () => current), /cancelled|scope/);
  const controller = new AbortController(); t.mock.method(globalThis, 'fetch', async () => { controller.abort(); return new Response('complete-looking', { headers: { 'content-type': 'application/x-ndjson' } }); });
  await assert.rejects(downloadReport('legacy', 'safe-report', 'synthetic', controller.signal, () => true), /cancelled|scope/); assert.equal(published, false);
});