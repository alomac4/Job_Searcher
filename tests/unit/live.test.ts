import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverLive } from '../../packages/source-adapters/src/index.js';
import { parsePage } from '../../packages/source-adapters/src/html.js';
import { publicAddress, SafeTransport, type Response, type TransportHooks } from '../../packages/source-adapters/src/transport.js';
import { validateProfile } from '../../packages/domain/src/index.js';
import { NOW, profile } from '../helpers.js';

export function liveProfile() {
  const p = profile(); p.sources[0]!.live = { adapter: 'structured-html', entryUrl: 'https://acme.example.com/careers', paths: ['/careers'] }; return p;
}
export function jobHtml(overrides: Record<string, unknown> = {}): string {
  return `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', identifier: { value: 'J-100' }, url: '/careers/jobs/J-100', title: 'Software Engineer', description: '<p>Build complete TypeScript services.</p>',
    jobLocation: { address: { addressLocality: 'Chicago', addressCountry: 'US' } }, datePosted: '2026-10-25T21:00:00.000Z', applicationUrl: 'https://external-applications.example.com/apply/J-100', ...overrides })}</script>`;
}
export const response = (body: string, status = 200, headers: Record<string, string> = {}): Response => ({ body, status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
export const hooks = (dispatch: NonNullable<TransportHooks['dispatch']>): TransportHooks => ({ resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch });

for (const address of ['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '192.0.2.2', '198.18.0.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '::1', '::ffff:127.0.0.1', 'fe80::1', 'fd00::1', '2001:db8::1', '2002:7f00:1::']) {
  test(`non-public or transition IP is blocked: ${address}`, () => assert.equal(publicAddress(address), false));
}
test('public address allowlist supports ordinary global IPv4 and IPv6', () => {
  assert.equal(publicAddress('8.8.8.8'), true); assert.equal(publicAddress('2606:4700:4700::1111'), true);
});
test('unsafe/mixed DNS answers never reach dispatcher', async () => {
  let dispatches = 0;
  for (const addresses of [[], [{ address: '127.0.0.1', family: 4 }], [{ address: '8.8.8.8', family: 4 }, { address: '::1', family: 6 }]]) {
    const transport = new SafeTransport(liveProfile().sources[0]!, AbortSignal.timeout(1000), { resolve: async () => addresses, dispatch: async () => { dispatches++; return response(''); } });
    await assert.rejects(transport.get('https://acme.example.com/careers'));
  }
  assert.equal(dispatches, 0);
});
test('approved DNS is pinned and redirect destination is checked before dispatch or resolution', async () => {
  let dispatches = 0; let resolutions = 0;
  const transport = new SafeTransport(liveProfile().sources[0]!, AbortSignal.timeout(1000), {
    resolve: async () => { resolutions++; return [{ address: '8.8.8.8', family: 4 }]; },
    dispatch: async (_url, address) => { dispatches++; assert.deepEqual(address, { address: '8.8.8.8', family: 4 }); return response('', 302, { location: 'https://evil.example.com/careers' }); }
  });
  await assert.rejects(transport.get('https://acme.example.com/careers')); assert.equal(dispatches, 1); assert.equal(resolutions, 1);
});
test('encoded paths, sibling APIs, credentials and other origins fail before DNS', async () => {
  let resolved = 0;
  const transport = new SafeTransport(liveProfile().sources[0]!, AbortSignal.timeout(1000), { resolve: async () => { resolved++; return []; } });
  for (const url of ['https://acme.example.com/careers/%2fprivate', 'https://acme.example.com/api/jobs', 'https://acme.example.com.evil.example/careers', 'https://u:p@acme.example.com/careers', 'http://acme.example.com/careers']) await assert.rejects(transport.get(url));
  assert.equal(resolved, 0);
});
test('redirect loop, request budget, response size and abort are bounded', async () => {
  const source = liveProfile().sources[0]!;
  const loop = new SafeTransport(source, AbortSignal.timeout(1000), hooks(async () => response('', 302, { location: '/careers' })));
  await assert.rejects(loop.get(source.live!.entryUrl)); assert.equal(loop.requests, 4);
  const transport = new SafeTransport(source, AbortSignal.timeout(1000), hooks(async () => response('ok')));
  for (let i = 0; i < 10; i++) await transport.get(source.live!.entryUrl);
  await assert.rejects(transport.get(source.live!.entryUrl)); assert.equal(transport.requests, 10);
  await assert.rejects(new SafeTransport(source, AbortSignal.timeout(1000), hooks(async () => response('x'.repeat(2_000_001)))).get(source.live!.entryUrl));
  await assert.rejects(new SafeTransport(source, AbortSignal.abort(), hooks(async () => response(''))).get(source.live!.entryUrl));
});
test('structured publication and full description parse, external apply is only stored', async () => {
  const p = liveProfile(); const requests: string[] = [];
  const data = await discoverLive(p, hooks(async url => { requests.push(url.toString()); return response(jobHtml()); }));
  const batch = data.batches[0]!; assert.equal(batch.status, 'partial'); assert.match(batch.reason!, /completeness-unverified/);
  assert.equal(batch.listings[0]?.description, 'Build complete TypeScript services.'); assert.equal(batch.listings[0]?.postedAt, '2026-10-25T21:00:00.000Z');
  assert.equal(batch.listings[0]?.applyUrl, 'https://external-applications.example.com/apply/J-100'); assert.equal(requests.length, 1);
});
test('date-only, modified-only and relative time never manufacture strict publication evidence', () => {
  const source = liveProfile().sources[0]!;
  for (const datePosted of ['2026-10-25', 'today', '3 hours ago', '']) {
    const parsed = parsePage(source, source.live!.entryUrl, jobHtml({ datePosted, dateModified: NOW }));
    assert.equal(parsed.listings[0]?.postedAt, undefined); assert.equal(parsed.listings[0]?.publicationEvidence, undefined);
  }
});
test('malformed/short/foreign records do not become valid employer listings', () => {
  const source = liveProfile().sources[0]!;
  for (const override of [{ description: '' }, { identifier: '' }, { url: 'https://indeed.com/jobs/1' }]) {
    const parsed = parsePage(source, source.live!.entryUrl, jobHtml(override)); assert.equal(parsed.listings.length, 0); assert.equal(parsed.incomplete, true);
  }
});
test('pagination/detail extraction is bounded and never loads scripts, frames or external links', async () => {
  const p = liveProfile(); const requested: string[] = [];
  const data = await discoverLive(p, hooks(async url => {
    requested.push(url.toString());
    return response(`${jobHtml()}<a rel="next" href="/careers?page=${requested.length + 1}">Next</a><a href="https://external.example/jobs/2">Apply</a><script src="https://cdn.example/a.js"></script><iframe src="http://127.0.0.1"></iframe>`);
  }));
  assert.equal(requested.length, 8); assert.match(data.batches[0]!.reason!, /bounded/); assert.equal(data.batches[0]?.listings.length, 1);
});
test('Amazon script shell is blocked coverage, not complete empty or an automatic API fallback', async () => {
  const p = liveProfile(); const source = p.sources[0]!; source.origin = 'https://www.amazon.jobs'; source.careersPath = '/en';
  source.live = { adapter: 'amazon-static', entryUrl: `${source.origin}/en/search?base_query=engineer`, paths: ['/en/search', '/en/jobs'] };
  validateProfile(p, NOW);
  let requested = 0;
  const data = await discoverLive(p, hooks(async () => { requested++; return response('<div id="search"></div><script src="//static.amazon.jobs/search.js"></script>'); }));
  assert.equal(data.batches[0]?.status, 'blocked'); assert.match(data.batches[0]!.reason!, /amazon-script-search-unsupported/); assert.equal(requested, 1);
});
test('a later page failure retains earlier observations with partial coverage', async () => {
  let requested = 0;
  const data = await discoverLive(liveProfile(), hooks(async () => {
    if (++requested > 1) throw new Error('Network failure on next page');
    return response(`${jobHtml()}<a rel="next" href="/careers?page=2">Next</a>`);
  }));
  assert.equal(data.batches[0]?.status, 'partial'); assert.equal(data.batches[0]?.listings.length, 1); assert.match(data.batches[0]!.reason!, /bounded-or-incomplete/);
});
test('same-origin redirect repeats DNS validation and blocks rebinding before second dispatch', async () => {
  let resolutions = 0; let dispatches = 0;
  const transport = new SafeTransport(liveProfile().sources[0]!, AbortSignal.timeout(1000), {
    resolve: async () => [{ address: ++resolutions === 1 ? '8.8.8.8' : '127.0.0.1', family: 4 }],
    dispatch: async () => { dispatches++; return response('', 302, { location: '/careers/jobs/1' }); }
  });
  await assert.rejects(transport.get('https://acme.example.com/careers')); assert.equal(dispatches, 1); assert.equal(resolutions, 2);
});
test('DNS deadline aborts waiting without dispatching', async () => {
  const controller = new AbortController(); let dispatches = 0;
  const transport = new SafeTransport(liveProfile().sources[0]!, controller.signal, {
    resolve: async () => new Promise(resolve => { setTimeout(() => { controller.abort(); resolve([{ address: '8.8.8.8', family: 4 }]); }, 10); }),
    dispatch: async () => { dispatches++; return response(''); }
  });
  await assert.rejects(transport.get('https://acme.example.com/careers')); assert.equal(dispatches, 0);
});
test('conflicting employer IDs are quarantined instead of selecting an arbitrary description', async () => {
  const data = await discoverLive(liveProfile(), hooks(async () => response(jobHtml() + jobHtml({ description: 'Conflicting description for same ID' }))));
  assert.equal(data.batches[0]?.listings.length, 0); assert.equal(data.batches[0]?.status, 'blocked');
});
test('source configuration cannot approve sibling paths outside career scope', () => {
  const p = liveProfile(); p.sources[0]!.live!.paths.push('/api'); assert.throws(() => validateProfile(p, NOW));
});
test('cancellation before dispatch performs no request; network errors persist blocked status', async () => {
  let requested = 0;
  const data = await discoverLive(liveProfile(), { ...hooks(async () => { requested++; return response(''); }), beforeRequest: async () => { throw new Error('Cancelled'); } });
  assert.equal(requested, 0); assert.equal(data.batches[0]?.status, 'blocked');
});