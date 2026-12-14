import test from 'node:test';
import assert from 'node:assert/strict';
import { extractAmazon } from '../../packages/source-adapters/src/amazon.js';
import { SafeTransport } from '../../packages/source-adapters/src/transport.js';
import { amazonInput, amazonJob, amazonPage } from '../amazon-fixture.js';

test('Amazon multi-page new-job burst is reconciled until overlap, with backfill still progressing', async () => {
  const source = amazonInput().sources[0]!; const offsets: number[] = [];
  const transport = (burst: boolean) => new SafeTransport(source, AbortSignal.timeout(2000), { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async url => {
    const offset = Number(url.searchParams.get('offset')); offsets.push(offset);
    const body = burst ? JSON.stringify({ error: null, hits: 230, jobs: Array.from({ length: 10 }, (_, i) => amazonJob(offset + i < 30 ? String(90000 + offset + i) : String(100 + offset + i - 30))) }) : amazonPage(offset);
    return { status: 200, headers: { 'content-type': 'application/json' }, body };
  } });
  const first = await extractAmazon(source, transport(false)); offsets.length = 0;
  const next = await extractAmazon(source, transport(true), first.checkpoint);
  assert.deepEqual(offsets, [0, 10, 20, 30, 80, 90, 100, 110]);
  assert.equal(next.listings.filter(j => Number(j.employerJobId) >= 90000).length, 30); assert.equal(next.checkpoint.nextOffset, 120); assert.equal(next.checkpoint.reconcileOffset, undefined);
});
test('head burst larger than per-run reconciliation budget retains cursor instead of silently losing middle pages', async () => {
  const source = amazonInput().sources[0]!;
  const normal = new SafeTransport(source, AbortSignal.timeout(2000), { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async url => ({ status: 200, headers: { 'content-type': 'application/json' }, body: amazonPage(Number(url.searchParams.get('offset'))) }) });
  const first = await extractAmazon(source, normal); const offsets: number[] = [];
  const burst = () => new SafeTransport(source, AbortSignal.timeout(2000), { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async url => {
    const offset = Number(url.searchParams.get('offset')); offsets.push(offset); return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: null, hits: 300, jobs: Array.from({ length: 10 }, (_, i) => amazonJob(String(offset + i < 100 ? 90000 + offset + i : offset + i))) }) };
  } });
  const second = await extractAmazon(source, burst(), first.checkpoint); assert.equal(second.checkpoint.reconcileOffset, 40); offsets.length = 0;
  const third = await extractAmazon(source, burst(), second.checkpoint); assert.deepEqual(offsets.slice(0, 4), [0, 40, 50, 60]); assert.equal(third.checkpoint.reconcileOffset, 70);
});