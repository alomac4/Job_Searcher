import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSpotify } from '../../packages/source-adapters/src/spotify.js';
import type { Source } from '../../packages/domain/src/index.js';
const source: Source = { id: 'spotify', employer: 'Spotify', origin: 'https://www.lifeatspotify.com', careersPath: '/jobs', ownershipEvidence: 'Saved employer page provenance; no ATS request', approved: true, live: { adapter: 'browser-html', entryUrl: 'https://www.lifeatspotify.com/jobs', paths: ['/jobs'] } };
const fixture = JSON.parse(readFileSync('tests/fixtures/spotify-detail-real.json', 'utf8')) as { statusCode: number; job: Record<string, unknown> };
const html = (value: unknown) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: value } })}</script>`;
test('real Spotify employer detail retains full qualifications/UUID while dates remain observations and ATS is only a link', () => {
  const result = parseSpotify(source, `${source.origin}/jobs/account-executive-commercial-spotify-technology-3`, html(fixture));
  const job = result.listings[0]!; assert.equal(job.employerJobId, '2d67c471-9015-41c0-a041-b982ec4a14fd'); assert.ok(job.description.length > 4000);
  assert.match(job.description, /What You'll Do/); assert.match(job.description, /Who You Are/); assert.equal(job.country, 'GB'); assert.equal(job.workMode, 'unknown');
  assert.equal(job.postedAt, undefined); assert.equal(job.publicationEvidence, undefined); assert.match(job.applyUrl, /^https:\/\/jobs.lever.co\/spotify\//);
});
test('dynamic rendered job cards yield only safe employer detail URLs, static shell is not complete empty', () => {
  assert.equal(parseSpotify(source, source.live!.entryUrl, '<div id="root"></div>').incomplete, true);
  const result = parseSpotify(source, source.live!.entryUrl, '<div role="link" data-info="real-job-1"></div><div data-info="real-job-1"></div><div data-info="https://evil.example"></div>');
  assert.deepEqual(result.links, [`${source.origin}/jobs/real-job-1`]);
});
test('malformed Spotify identity, missing qualifications/country and foreign URLs fail closed', () => {
  for (const changes of [{ id: 'unstable' }, { content: { descriptionHtml: 'short' } }, { categories: {} }, { state: 'draft' }, { urls: { apply: 'javascript:alert(1)' } }]) {
    assert.throws(() => parseSpotify(source, `${source.origin}/jobs/job-1`, html({ ...fixture, job: { ...fixture.job, ...changes } })));
  }
  assert.throws(() => parseSpotify(source, 'https://jobs.lever.co/spotify/job-1', html(fixture)));
});