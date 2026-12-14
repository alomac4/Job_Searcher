import test from 'node:test';
import assert from 'node:assert/strict';
import { eligibility, contentHash, validateProfile, type Profile } from '../../packages/domain/src/index.js';
import { parsePage } from '../../packages/source-adapters/src/html.js';
import { parseMarkup, plainText } from '../../packages/source-adapters/src/markup.js';
import { discoverLive } from '../../packages/source-adapters/src/index.js';
import { SafeTransport } from '../../packages/source-adapters/src/transport.js';
import { NOW } from '../helpers.js';
import { siemensInput, siemensDetail, siemensSearch } from '../siemens-fixture.js';

function setup() {
  const input = siemensInput(); const source = input.sources[0]!;
  return { input, source, url: `${source.origin}/en_US/externaljobs/JobDetail/526994` };
}
test('Siemens HTML extracts complete synthetic description, stable ID and every advertised location', () => {
  const { source, url } = setup(); const data = parsePage(source, url, siemensDetail());
  assert.equal(data.listings.length, 1); const job = data.listings[0]!;
  assert.equal(job.employerJobId, '526994'); assert.equal(job.title, 'Software Engineer – Controls');
  assert.equal(job.description, 'Responsibilities Build TypeScript services. Maintain systems. Qualifications Testing & teamwork.');
  assert.deepEqual(job.locations, [{ location: 'Goa', country: 'India' }, { location: 'Maharashtra', country: 'India' }]);
  assert.equal(job.location, 'Goa; Maharashtra'); assert.equal(job.country, 'India'); assert.equal(job.applyUrl, url);
  assert.equal(job.postedAt, undefined); assert.equal(job.publicationEvidence, undefined); assert.deepEqual(data.links, []);
});
test('date-only Siemens jobs are observations, never inferred fresh publication', () => {
  const { input, source, url } = setup(); const job = parsePage(source, url, siemensDetail()).listings[0]!;
  const p: Profile = { ...input, _id: 'test', revision: 1, nextRunAt: null, createdAt: NOW };
  assert.equal(eligibility(p, job, NOW), 'unknownPostingTime');
});
test('multi-location matching considers the second location without inventing geography', () => {
  const { input, source, url } = setup(); const job = parsePage(source, url, siemensDetail()).listings[0]!;
  job.postedAt = '2026-10-25T21:00:00.000Z'; job.publicationEvidence = 'Synthetic test timestamp, not from Siemens';
  const p: Profile = { ...input, country: 'India', locations: ['Maharashtra'], _id: 'test', revision: 1, nextRunAt: null, createdAt: NOW };
  assert.equal(eligibility(p, job, NOW), 'eligible'); p.country = 'US'; assert.equal(eligibility(p, job, NOW), 'notMatching');
  assert.notEqual(contentHash(job), contentHash({ ...job, locations: [{ location: 'Different', country: 'India' }] }));
});
test('Siemens navigation deduplicates numeric details, puts them first and follows only forward next pages', () => {
  const { source } = setup(); const parsed = parsePage(source, source.live!.entryUrl, siemensSearch +
    '<a href="/en_US/externaljobs/SearchJobs/?folderOffset=0">Previous</a><a href="/en_US/externaljobs/WidgetRelatedJobs?folderId=1">Related</a>');
  assert.equal(parsed.links.length, 3); assert.match(parsed.links[0]!, /JobDetail\/527014$/); assert.match(parsed.links[1]!, /JobDetail\/526994$/);
  assert.match(parsed.links[2]!, /folderOffset=6&folderRecordsPerPage=6/);
});
test('Siemens paths reject application, widget, locale, credential and query detail requests before DNS', async () => {
  const { source } = setup(); source.live!.paths = ['/en_US/externaljobs']; let resolutions = 0;
  const transport = new SafeTransport(source, AbortSignal.timeout(1000), { resolve: async () => { resolutions++; return []; } });
  for (const path of ['ApplicationMethods?folderId=1', 'WidgetRelatedJobs', 'JobDetail/123/application', 'JobDetail/abc', 'JobDetail/123?apply=true', 'SearchJobs/sibling']) {
    await assert.rejects(transport.get(`${source.origin}/en_US/externaljobs/${path}`));
  }
  await assert.rejects(transport.get('https://jobs.siemens.com/de_DE/externaljobs/JobDetail/123'));
  await assert.rejects(transport.get('https://external.example/en_US/externaljobs/JobDetail/123')); assert.equal(resolutions, 0);
});
test('Siemens configuration rejects wrong origin, career path, entry route and unsupported adapter', () => {
  const { input } = setup(); validateProfile(input, NOW);
  for (const change of [ { origin: 'https://other.example.com' }, { careersPath: '/en_US' } ]) {
    const invalid = structuredClone(input); Object.assign(invalid.sources[0]!, change); assert.throws(() => validateProfile(invalid, NOW));
  }
  input.sources[0]!.live!.entryUrl = `${input.sources[0]!.origin}/en_US/externaljobs/JobDetail/not-numeric`;
  assert.throws(() => validateProfile(input, NOW));
});
test('Siemens rejects conflicting identity, duplicate fields and incomplete content', () => {
  const { source, url } = setup();
  for (const html of [siemensDetail('123'), siemensDetail().replace('Job ID', 'Other ID'), siemensDetail().replace('tf_replaceFieldVideoTokens', 'unknown'),
    siemensDetail().replace('<li>Goa - India</li>', '<li>Ambiguous</li>'), siemensDetail('526994', { workMode: 'Unknown' }),
    siemensDetail('526994', { description: 'x'.repeat(30_001) }), siemensDetail('526994', { fields: '<div class="article__content__view__field"><div class="article__content__view__field__label">Job ID</div><div class="article__content__view__field__value">123</div></div>' })]) {
    assert.throws(() => parsePage(source, url, html));
  }
});
test('markup inspection strips script/style/comments and bounds duplicate attributes, depth and bytes', () => {
  assert.equal(plainText('<script>alert(1)</script><style>evil</style><!--hidden--><p>A&nbsp;B &#x1F600;</p>'), 'A B 😀');
  assert.throws(() => parseMarkup('<div class="a" class="b"></div>')); assert.throws(() => parseMarkup('<div>'.repeat(130)));
  assert.throws(() => parseMarkup('é'.repeat(1_000_001)));
});
test('blocked first Siemens detail does not discard later valid jobs or request application links', async () => {
  const { input } = setup(); const p: Profile = { ...input, _id: 'test', revision: 1, nextRunAt: null, createdAt: NOW }; const requested: string[] = [];
  const result = await discoverLive(p, { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async url => {
    requested.push(url.toString());
    if (url.pathname.endsWith('/527014')) throw new Error('Oversized detail');
    return { status: 200, headers: { 'content-type': 'text/html' }, body: url.pathname.endsWith('/526994') ? siemensDetail()
      : url.searchParams.get('folderOffset') === '0' ? siemensSearch : '<p>No further supported navigation</p>' };
  } });
  assert.equal(result.batches[0]?.status, 'partial'); assert.equal(result.batches[0]?.listings.length, 1); assert.equal(requested.length, 6); // two bounded retries of failed detail
  assert.match(result.batches[0]!.reason!, /bounded-or-incomplete/); assert.ok(requested.every(url => !url.includes('ApplicationMethods')));
});
test('malformed Siemens detail is quarantined while a subsequent good detail is retained', async () => {
  const { input } = setup(); const p: Profile = { ...input, _id: 'test', revision: 1, nextRunAt: null, createdAt: NOW };
  const result = await discoverLive(p, { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async url => ({ status: 200, headers: { 'content-type': 'text/html' }, body:
    url.pathname.endsWith('/527014') ? siemensDetail('wrong') : url.pathname.endsWith('/526994') ? siemensDetail() : url.searchParams.get('folderOffset') === '0' ? siemensSearch : '' }) });
  assert.equal(result.batches[0]?.listings.length, 1); assert.equal(result.batches[0]?.listings[0]?.employerJobId, '526994');
});