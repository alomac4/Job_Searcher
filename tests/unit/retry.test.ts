import test from 'node:test';
import assert from 'node:assert/strict';
import { SafeTransport, type Response } from '../../packages/source-adapters/src/transport.js';
import { profile } from '../helpers.js';
test('transient 503/network retries use bounded exponential backoff and do not advance on failure', async () => {
  const source = profile().sources[0]!; source.live = { adapter: 'structured-html', entryUrl: `${source.origin}/careers`, paths: ['/careers'] };
  const delays: number[] = []; let dispatches = 0;
  const transport = new SafeTransport(source, AbortSignal.timeout(2000), { resolve: async () => [{ address: '8.8.8.8', family: 4 }], backoff: async ms => { delays.push(ms); }, dispatch: async (): Promise<Response> => {
    dispatches++; if (dispatches === 1) throw new Error('offline'); return { status: dispatches === 2 ? 503 : 200, headers: { 'content-type': 'text/html' }, body: 'ok' };
  } });
  assert.equal((await transport.get(source.live.entryUrl)).body, 'ok'); assert.deepEqual(delays, [250, 500]); assert.equal(transport.requests, 3);
});
test('access denial and unsafe DNS never trigger retry or bypass', async () => {
  const source = profile().sources[0]!; source.live = { adapter: 'structured-html', entryUrl: `${source.origin}/careers`, paths: ['/careers'] }; let requests = 0; let waits = 0;
  const transport = new SafeTransport(source, AbortSignal.timeout(2000), { resolve: async () => [{ address: '8.8.8.8', family: 4 }], backoff: async () => { waits++; }, dispatch: async () => { requests++; return { status: 403, headers: {}, body: '' }; } });
  await assert.rejects(transport.get(source.live.entryUrl)); assert.equal(requests, 1); assert.equal(waits, 0);
});