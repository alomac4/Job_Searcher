import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePage } from '../../packages/source-adapters/src/html.js';
import { profileInput } from '../helpers.js';
const source = { ...profileInput().sources[0]!, live: { adapter: 'structured-html' as const, entryUrl: 'https://acme.example.com/careers', paths: ['/careers'] } };
const node = { '@type': 'JobPosting', identifier: 'synthetic-location', title: 'Software engineer', description: 'Synthetic TypeScript services', datePosted: '2026-10-25T21:00:00Z', url: 'https://acme.example.com/careers/job', jobLocation: { '@type': 'Place', address: { addressLocality: 'Chicago', addressCountry: 'US' } } };
const parse = (value: unknown) => parsePage(source, source.live.entryUrl, `<script type="application/ld+json">${JSON.stringify(value)}</script>`).listings[0]!;
test('employer structured street/site coordinates are evidence, bare city geo is not site precision', () => {
  const city = parse({ ...node, jobLocation: { ...node.jobLocation, geo: { latitude: 41.88, longitude: -87.63 } } }); assert.equal(city.locations?.[0]?.coordinates, undefined);
  const site = parse({ ...node, jobLocation: { ...node.jobLocation, address: { ...node.jobLocation.address, streetAddress: 'Synthetic office street' }, geo: { latitude: 41.88, longitude: -87.63 } } }); assert.deepEqual(site.locations?.[0]?.coordinates, [-87.63, 41.88]); assert.equal(site.locations?.[0]?.precision, 'site');
});
test('multiple structured locations are preserved without guessing independent alternatives', () => {
  const job = parse({ ...node, jobLocation: [node.jobLocation, { address: { addressLocality: 'Boston', addressCountry: 'US' } }] }); assert.equal(job.locations?.length, 2); assert.equal(job.locationArrangement, 'uncertain');
});
test('remote typed-country requirements retained; unknown area not promoted to country', () => {
  const remote = parse({ ...node, jobLocationType: 'TELECOMMUTE', applicantLocationRequirements: { '@type': 'Country', name: 'US' } }); assert.deepEqual(remote.remoteEligibility?.countries, ['US']);
  const ambiguous = parse({ ...node, jobLocationType: 'TELECOMMUTE', applicantLocationRequirements: { '@type': 'AdministrativeArea', name: 'North America' } }); assert.equal(ambiguous.remoteEligibility, undefined);
});