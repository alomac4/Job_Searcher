import test from 'node:test';
import assert from 'node:assert/strict';
import { extractSource } from '../../packages/source-adapters/src/html.js';
import { SafeTransport } from '../../packages/source-adapters/src/transport.js';
import { sourceConfigurationHash, type Source } from '../../packages/domain/src/index.js';

const source: Source = { id: 'employer', employer: 'Fixture', origin: 'https://careers.example.com', careersPath: '/jobs', ownershipEvidence: 'Synthetic fixture only', approved: true, live: { adapter: 'structured-html', entryUrl: 'https://careers.example.com/jobs', paths: ['/jobs'] } };
test('static queue persists beyond eight pages, retries failed detail without skipping and resets after source edit', async () => {
  const requested: string[] = []; let fail = true;
  const transport = () => new SafeTransport(source, AbortSignal.timeout(2000), { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async url => {
    requested.push(url.pathname); if (url.pathname === '/jobs/8' && fail) throw new Error('offline');
    const n = url.pathname === '/jobs' ? 0 : Number(url.pathname.split('/').pop());
    return { status: 200, headers: { 'content-type': 'text/html' }, body: n < 12 ? `<a rel="next" href="/jobs/${n + 1}">Next</a>` : '' };
  } });
  const first = await extractSource(source, transport()); assert.deepEqual(first.checkpoint.pendingUrls, ['https://careers.example.com/jobs/8']); assert.equal(first.checkpoint.cycleComplete, false);
  const failed = await extractSource(source, transport(), first.checkpoint); assert.ok(failed.checkpoint.pendingUrls?.includes('https://careers.example.com/jobs/8'));
  fail = false; const recovered = await extractSource(source, transport(), failed.checkpoint); assert.equal(recovered.checkpoint.cycleComplete, true); assert.ok(requested.includes('/jobs/12'));
  const altered = { ...source, employer: 'Changed' }; assert.notEqual(sourceConfigurationHash(altered), first.checkpoint.configurationHash);
});