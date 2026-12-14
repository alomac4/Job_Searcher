import test from 'node:test';
import assert from 'node:assert/strict';
import { validateProfile } from '../../packages/domain/src/index.js';
import { extractAmazon } from '../../packages/source-adapters/src/amazon.js';
import { SafeTransport } from '../../packages/source-adapters/src/transport.js';
import { amazonInput, amazonPage } from '../amazon-fixture.js';
import { NOW } from '../helpers.js';
test('explicit country-preserving Amazon partitions rotate durably without claiming full-query coverage', async () => {
  const input = amazonInput(); const source = input.sources[0]!;
  source.live!.partitions = ['Washington', 'California'].map(state => `${source.live!.entryUrl}&normalized_state_name%5B%5D=${state}`); validateProfile(input, NOW);
  const states: string[] = [];
  const transport = () => new SafeTransport(source, AbortSignal.timeout(2000), { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async url => {
    states.push(url.searchParams.get('normalized_state_name[]')!); return { status: 200, headers: { 'content-type': 'application/json' }, body: amazonPage(0, 1) };
  } });
  const first = await extractAmazon(source, transport()); assert.equal(first.checkpoint.partitionIndex, 0); assert.equal(first.checkpoint.cycleComplete, true);
  const second = await extractAmazon(source, transport(), first.checkpoint); assert.equal(second.checkpoint.partitionIndex, 1);
  await extractAmazon(source, transport(), second.checkpoint); assert.deepEqual(states, ['Washington', 'California', 'Washington']);
  assert.ok(second.coverage.warnings.includes('explicit-selected-partitions; not-proof-of-entire-query-coverage'));
});
test('partition approval rejects country/query widening, duplicate keys, wrong paths and URL-like filter values', () => {
  for (const suffix of ['&normalized_state_name%5B%5D=http://127.0.0.1', '&offset=10', '&unexpected=value']) {
    const input = amazonInput(); input.sources[0]!.live!.partitions = [`${input.sources[0]!.live!.entryUrl}${suffix}`]; assert.throws(() => validateProfile(input, NOW));
  }
  const input = amazonInput(); input.sources[0]!.live!.partitions = [input.sources[0]!.live!.entryUrl.replace('USA', 'CAN')]; assert.throws(() => validateProfile(input, NOW));
});