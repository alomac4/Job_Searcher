import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { amazonJsonDestination, sourceConfigurationHash, validateProfile, type Profile, type DiscoveryCheckpoint } from '../../packages/domain/src/index.js';
import { parseAmazonPage, extractAmazon } from '../../packages/source-adapters/src/amazon.js';
import { discoverLive } from '../../packages/source-adapters/src/index.js';
import { SafeTransport, type TransportHooks } from '../../packages/source-adapters/src/transport.js';
import { NOW } from '../helpers.js';
import { amazonInput, amazonJob, amazonPage } from '../amazon-fixture.js';

function setup() {
  const input = amazonInput(); const source = input.sources[0]!;
  const p: Profile = { ...input, _id: 'test', revision: 1, nextRunAt: null, createdAt: NOW };
  return { input, source, p };
}
const response = (body: string, status = 200, type = 'application/json') => ({ status, headers: { 'content-type': type }, body });
const hooks = (dispatch: NonNullable<TransportHooks['dispatch']>): TransportHooks => ({ resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch });

test('Amazon JSON profile accepts only exact numeric bounded data-query scope', () => {
  const { input, source } = setup(); validateProfile(input, NOW);
  for (const suffix of ['&offset=10', '&private=true', '&sort=distance', '&normalized_country_code%5B%5D=US']) {
    assert.throws(() => amazonJsonDestination(source, source.live!.entryUrl + suffix));
  }
  for (const [key, value] of [['offset', '-10'], ['offset', '10000'], ['offset', '5'], ['offset', '00'], ['result_limit', '100'], ['sort', 'relevant'], ['normalized_country_code[]', 'US']]) {
    const url = new URL(source.live!.entryUrl); url.searchParams.set(key!, value!); assert.throws(() => amazonJsonDestination(source, url.toString()));
  }
  source.live!.entryUrl = source.live!.entryUrl.replace('offset=0', 'offset=10'); assert.throws(() => validateProfile(input, NOW));
});
test('saved real Amazon dynamic-search JSON parses all ten full records without network requests', async () => {
  const { source, p } = setup();
  const body = readFileSync('tests/fixtures/amazon-search-real.json', 'utf8');
  const data = parseAmazonPage(source, body);
  assert.equal(data.hits, 1417); assert.equal(data.rejected, 0); assert.equal(data.listings.length, 10);
  assert.equal(data.listings[0]?.employerJobId, '10588004');
  assert.ok(data.listings.every(job => job.description.includes('Basic Qualifications') && job.description.includes('Preferred Qualifications') && job.description.length > 1000));
  assert.ok(data.listings.every(job => job.locations!.every(location => location.country === 'US') && !job.postedAt));
  let dispatches = 0;
  const fixture = await discoverLive(p, hooks(async () => { if (++dispatches > 1) throw new Error('Only saved page available'); return response(body); }));
  assert.equal(fixture.batches[0]?.listings.length, 10); assert.equal(fixture.batches[0]?.status, 'partial');
  assert.equal(fixture.batches[0]?.checkpoint?.nextOffset, 10); assert.equal(fixture.batches[0]?.coverage?.enumeration, 'blocked');
});
test('Amazon JSON rejects non-Amazon origins, extra paths and changed career scope', () => {
  for (const mutate of [(s: ReturnType<typeof setup>['source']) => { s.origin = 'https://evil.example.com'; },
    (s: ReturnType<typeof setup>['source']) => { s.live!.paths.push('/en/jobs'); }, (s: ReturnType<typeof setup>['source']) => { s.careersPath = '/'; }]) {
    const { input, source } = setup(); mutate(source); assert.throws(() => validateProfile(input, NOW));
  }
});
test('Amazon JSON contains full description and both qualification sections, never tile summary', () => {
  const { source } = setup(); const parsed = parseAmazonPage(source, amazonPage(0, 1)); const listing = parsed.listings[0]!;
  assert.equal(parsed.rejected, 0); assert.equal(listing.employerJobId, '100');
  assert.equal(listing.description, 'Build TypeScript services.\n\nBasic Qualifications\nTesting experience.\n\nPreferred Qualifications\nDistributed systems.');
  assert.equal(listing.applyUrl, listing.sourceUrl); assert.equal(listing.workMode, 'onsite');
  assert.deepEqual(listing.locations, [{ location: 'Chicago', country: 'US' }, { location: 'Seattle', country: 'US' }]);
});
test('Amazon display dates and relative update values never fabricate verified publication', () => {
  const { source } = setup();
  const job = parseAmazonPage(source, amazonPage(0, 1)).listings[0]!;
  assert.equal(job.postedAt, undefined); assert.equal(job.publicationEvidence, undefined);
  assert.deepEqual(job.publicationObservation, { value: 'October 26, 2026', field: 'Amazon search.posted_date', precision: 'unverified' });
});
test('Amazon malformed envelopes and oversized bodies are rejected', () => {
  const { source } = setup();
  for (const body of ['{', '{}', amazonPage(0, 1, { error: 'outage' }), amazonPage(0, 1, { hits: -1 }), amazonPage(0, 1, { hits: 1.2 }),
    amazonPage(0, 1, { jobs: Array.from({ length: 11 }, () => amazonJob()) }), 'x'.repeat(2_000_001)]) assert.throws(() => parseAmazonPage(source, body));
});
test('Amazon invalid identity/location/incomplete or oversized description is quarantined', () => {
  const { source } = setup();
  for (const changes of [{ id_icims: 'non-numeric' }, { job_path: '/en/jobs/999/other' }, { job_path: 'https://external.example/en/jobs/100/test' },
    { basic_qualifications: undefined }, { description: '' }, { description: 'x'.repeat(30001) }, { locations: [] }, { locations: ['bad json'] },
    { locations: [{ city: 'Chicago', countryIso2a: 'USA', type: 'ONSITE' }] }, { job_path: '/en/jobs/100/test?apply=true' }]) {
    const data = parseAmazonPage(source, amazonPage(0, 1, { jobs: [amazonJob('100', changes)] })); assert.equal(data.rejected, 1); assert.equal(data.listings.length, 0);
  }
});
test('Amazon unknown location mode is retained as unknown, not guessed onsite', () => {
  const { source } = setup();
  for (const [mode, expected] of [['REMOTE', 'remote'], ['HYBRID', 'hybrid'], ['UNSPECIFIED', 'unknown']]) {
    const data = parseAmazonPage(source, amazonPage(0, 1, { jobs: [amazonJob('100', { locations: [{ city: 'Chicago', countryIso2a: 'US', type: mode }] })] }));
    assert.equal(data.listings[0]?.workMode, expected);
  }
});
test('Amazon JSON wrong MIME/redirects and forbidden destinations never widen transport scope', async () => {
  const { source } = setup(); let resolutions = 0;
  const transport = new SafeTransport(source, AbortSignal.timeout(2000), { resolve: async () => { resolutions++; return []; } });
  for (const value of ['https://www.amazon.jobs/en/internal/search.json', 'https://www.amazon.jobs/en/search.json/private', 'https://account.amazon.com/apply',
    'https://www.amazon.jobs/en/search.json?offset=0&result_limit=10&sort=recent&url=http://127.0.0.1', 'https://www.amazon.jobs/en/%73earch.json']) await assert.rejects(transport.get(value));
  assert.equal(resolutions, 0);
  for (const reply of [response('{}', 200, 'text/html'), response('{}', 302), response('{}', 429)]) {
    let requests = 0; const t = new SafeTransport(source, AbortSignal.timeout(1000), hooks(async () => { requests++; return reply; }));
    await assert.rejects(t.get(source.live!.entryUrl)); assert.equal(requests, reply.status === 429 ? 3 : 1); // bounded transient throttling retry, no scope widening
  }
});
test('Amazon bounded extraction retains cursor and next run rechecks newest page before backfill', async () => {
  const { source } = setup(); const offsets: number[] = [];
  const h = hooks(async url => { const offset = Number(url.searchParams.get('offset')); offsets.push(offset); return response(amazonPage(offset)); });
  const first = await extractAmazon(source, new SafeTransport(source, AbortSignal.timeout(2000), h));
  assert.equal(first.listings.length, 80); assert.equal(first.checkpoint.nextOffset, 80); assert.equal(first.coverage.enumeration, 'in-progress');
  offsets.length = 0;
  const next = await extractAmazon(source, new SafeTransport(source, AbortSignal.timeout(2000), h), first.checkpoint);
  assert.deepEqual(offsets, [0, 80, 90, 100, 110, 120, 130, 140]); assert.equal(next.checkpoint.nextOffset, 150); assert.equal(next.coverage.uniqueJobs, 150);
});
test('Amazon failed/invalid page does not advance cursor and retains usable observations', async () => {
  const { source } = setup();
  const data = await extractAmazon(source, new SafeTransport(source, AbortSignal.timeout(2000), hooks(async url => {
    if (url.searchParams.get('offset') === '10') throw new Error('offline'); return response(amazonPage(0));
  })));
  assert.equal(data.listings.length, 10); assert.equal(data.checkpoint.nextOffset, 10); assert.equal(data.coverage.enumeration, 'blocked');
  const invalid = await extractAmazon(source, new SafeTransport(source, AbortSignal.timeout(2000), hooks(async () => response(amazonPage(0, 10, { jobs: [amazonJob(), amazonJob('bad')] })))));
  assert.equal(invalid.checkpoint.nextOffset, 0); assert.equal(invalid.coverage.rejectedRecords, 1);
});
test('Amazon overlapping pages and count drift produce explicit warnings and stable-ID dedup', async () => {
  const { source } = setup();
  const data = await extractAmazon(source, new SafeTransport(source, AbortSignal.timeout(2000), hooks(async url => {
    const offset = Number(url.searchParams.get('offset')); return response(offset === 0 ? amazonPage(0, 20) : amazonPage(0, 19));
  })));
  assert.equal(data.listings.length, 10); assert.equal(data.coverage.enumeration, 'query-end-reached');
  assert.ok(data.coverage.warnings.includes('result-count-changed-during-enumeration')); assert.ok(data.coverage.warnings.includes('overlapping-job-ids; offset-pagination-can-shift'));
  assert.ok(data.coverage.warnings.includes('unique-job-count-does-not-match-source-count'));
});
test('Amazon conflicting records are not arbitrarily selected or checkpointed past', async () => {
  const { source } = setup();
  const data = await extractAmazon(source, new SafeTransport(source, AbortSignal.timeout(2000), hooks(async () => response(amazonPage(0, 2, { jobs: [amazonJob(), amazonJob('100', { title: 'Conflicting title' })] })))));
  assert.equal(data.listings.length, 0); assert.equal(data.checkpoint.nextOffset, 0); assert.equal(data.coverage.enumeration, 'blocked');
});
test('Amazon empty query-end is still not a complete employer baseline', async () => {
  const { p } = setup(); const data = await discoverLive(p, hooks(async () => response(amazonPage(0, 0))));
  assert.equal(data.batches[0]?.status, 'blocked'); assert.equal(data.batches[0]?.coverage?.enumeration, 'query-end-reached'); assert.equal(data.batches[0]?.checkpoint?.cycleComplete, true);
});
test('Amazon unexpected short page and source result-window cap remain incomplete', async () => {
  const { source } = setup();
  const short = await extractAmazon(source, new SafeTransport(source, AbortSignal.timeout(2000), hooks(async () => response(amazonPage(0, 200, { jobs: [amazonJob()] })))));
  assert.equal(short.checkpoint.nextOffset, 0); assert.equal(short.coverage.enumeration, 'blocked');
  const prior: DiscoveryCheckpoint = { adapter: 'amazon-json', configurationHash: sourceConfigurationHash(source), nextOffset: 9990, seenIds: [], expectedCount: 20000, pages: 999, cycleComplete: false, warnings: [] };
  const capped = await extractAmazon(source, new SafeTransport(source, AbortSignal.timeout(2000), hooks(async url => response(amazonPage(Number(url.searchParams.get('offset')), 20000)))), prior);
  assert.equal(capped.coverage.enumeration, 'result-window-limit'); assert.equal(capped.checkpoint.cycleComplete, false);
});
test('Amazon source configuration change and completed cycles restart enumeration at zero', async () => {
  const { source } = setup();
  const complete = await extractAmazon(source, new SafeTransport(source, AbortSignal.timeout(2000), hooks(async () => response(amazonPage(0, 1)))));
  for (const prior of [complete.checkpoint, { ...complete.checkpoint, cycleComplete: false, configurationHash: 'different', nextOffset: 80 }]) {
    const offsets: string[] = [];
    await extractAmazon(source, new SafeTransport(source, AbortSignal.timeout(2000), hooks(async url => { offsets.push(url.searchParams.get('offset')!); return response(amazonPage(0, 1)); })), prior);
    assert.deepEqual(offsets, ['0']);
  }
});
test('Amazon extraction respects remaining global capacity before advancing whole-page cursor', async () => {
  const { source } = setup(); let requests = 0;
  const data = await extractAmazon(source, new SafeTransport(source, AbortSignal.timeout(2000), hooks(async url => { requests++; return response(amazonPage(Number(url.searchParams.get('offset')))); })), undefined, 15);
  assert.equal(requests, 1); assert.equal(data.listings.length, 10); assert.equal(data.checkpoint.nextOffset, 10);
  await assert.rejects(extractAmazon(source, new SafeTransport(source, AbortSignal.timeout(2000)), undefined, 9));
});
test('Amazon tracking cap remains bounded despite newly posted head records', async () => {
  const { source } = setup();
  const prior: DiscoveryCheckpoint = { adapter: 'amazon-json', configurationHash: sourceConfigurationHash(source), nextOffset: 80,
    seenIds: Array.from({ length: 10000 }, (_, index) => String(index + 100000)), expectedCount: 20000, pages: 8, cycleComplete: false, warnings: [] };
  const data = await extractAmazon(source, new SafeTransport(source, AbortSignal.timeout(2000), hooks(async () => response(amazonPage(0, 20000)))), prior);
  assert.equal(data.checkpoint.seenIds.length, 10000); assert.equal(data.checkpoint.nextOffset, 80);
  assert.equal(data.coverage.enumeration, 'blocked'); assert.ok(data.coverage.warnings.includes('tracked-id-cap-requires-query-partitioning'));
});
test('Amazon cancellation after DNS prevents another dispatch and retains the failed-page cursor', async () => {
  const { source } = setup(); const controller = new AbortController(); let requests = 0;
  const h = hooks(async () => { requests++; controller.abort(); return response(amazonPage(0)); });
  const data = await extractAmazon(source, new SafeTransport(source, controller.signal, h));
  assert.equal(requests, 1); assert.equal(data.listings.length, 10); assert.equal(data.checkpoint.nextOffset, 10); assert.equal(data.coverage.enumeration, 'blocked');
});