import test from 'node:test';
import assert from 'node:assert/strict';
import { inventoryDestination, inventoryMatch, readOnlyUrl, validateInventoryOptions, type InventoryOptions } from '../../packages/research/src/inventory-policy.js';
import { parsePublicAts, publicAtsDestination, publicAtsLink } from '../../packages/source-adapters/src/public-ats.js';
import { NOW, listing, profile } from '../helpers.js';
import { amazonInput } from '../amazon-fixture.js';

export const inventoryOptions = (changes: Partial<InventoryOptions> = {}): InventoryOptions => ({ sourceId: 'acme', consent: true, requestKey: 'inventory-test', maxRequests: 1000,
  maxBytes: 100_000_000, dynamic: false, intervalMinutes: null, delegated: [], ...changes });
test('inventory requires new finite explicit authorization and unfiltered Amazon entry, not the consumed selected-query pilot', () => {
  const p = profile(); p.sources[0]!.live = { adapter: 'structured-html', entryUrl: `${p.sources[0]!.origin}/careers`, paths: ['/careers'] };
  assert.equal(validateInventoryOptions(p, inventoryOptions()).id, 'acme');
  for (const changes of [{ consent: false }, { maxRequests: 0 }, { maxBytes: 1 }, { intervalMinutes: 1 }, { requestKey: 'spaces forbidden' }]) assert.throws(() => validateInventoryOptions(p, inventoryOptions(changes)));
  const amazon = { ...p, ...amazonInput() }; assert.throws(() => validateInventoryOptions(amazon, inventoryOptions({ sourceId: 'amazon' })), /unfiltered/);
  amazon.sources[0]!.live!.entryUrl = 'https://www.amazon.jobs/en/search.json?base_query=&offset=0&result_limit=10&sort=recent';
  assert.equal(validateInventoryOptions(amazon, inventoryOptions({ sourceId: 'amazon' })).id, 'amazon');
  assert.equal(p.createdAt, NOW);
});
test('public inventory never follows accounts/applications, ambiguous paths or undelegated ATS tenants', () => {
  const p = profile(); const source = p.sources[0]!; source.live = { adapter: 'structured-html', entryUrl: `${source.origin}/careers`, paths: ['/careers'] };
  const delegated = [{ origin: 'https://boards-api.greenhouse.io', path: '/v1/boards/acme/jobs', evidence: 'Official employer link' }];
  assert.equal(inventoryDestination(source, delegated, 'https://boards-api.greenhouse.io/v1/boards/acme/jobs').searchParams.get('content'), 'true');
  for (const url of ['https://boards-api.greenhouse.io/v1/boards/other/jobs', 'https://acme.example.com/careers/apply/1', 'https://acme.example.com/careers/%6cogin',
    'https://acme.example.com/careers//login', 'https://acme.example.com/careers/jobs?token=secret', 'http://127.0.0.1/jobs', 'https://evil.example.com/careers']) assert.throws(() => inventoryDestination(source, delegated, url));
  assert.throws(() => readOnlyUrl('https://acme.example.com/careers/sign-in'));
  assert.throws(() => publicAtsDestination('https://api.lever.co/v0/postings/acme?location=Chicago'));
  for (const scope of [{ origin: 'https://boards-api.greenhouse.io', path: '/v1/boards', evidence: 'shared root' }, { origin: 'https://api.lever.co', path: '/v0/postings', evidence: 'shared root' },
    { origin: 'https://indeed.com', path: '/jobs', evidence: 'not employer inventory' }]) assert.throws(() => validateInventoryOptions(p, inventoryOptions({ delegated: [scope] })));
});
test('inventory matching retains unknown eligibility and ignores freshness, without inventing country equivalence', () => {
  assert.equal(inventoryMatch(profile(), listing({ postedAt: '2000-01-01T00:00:00Z' })).status, 'matching');
  assert.equal(inventoryMatch(profile(), listing({ country: 'Unknown' })).status, 'needs-review');
  assert.equal(inventoryMatch(profile(), listing({ country: 'GB', location: 'London' })).status, 'not-matching');
  assert.equal(inventoryMatch(profile(), listing({ workMode: 'remote', remoteEligibility: { countries: ['Unknown'], evidence: 'Remote label only' } })).status, 'needs-review');
  assert.equal(inventoryMatch({ ...profile(), includeRemote: false }, listing({ workMode: 'remote', country: 'Unknown' })).status, 'not-matching');
  assert.equal(inventoryMatch(profile(), listing({ title: 'Accountant' })).status, 'not-matching');
});
test('Greenhouse public board preserves encoded full descriptions and reconciles total, never promotes updated_at to publication', () => {
  const p = profile(); const url = publicAtsLink('https://job-boards.greenhouse.io/acme/jobs/123'); assert.ok(url);
  const parsed = parsePublicAts(p.sources[0]!, url, JSON.stringify({ jobs: [{ id: 123, title: 'Software Engineer', content: '&lt;p&gt;Build TypeScript &amp; SQL.&lt;/p&gt;',
    absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/123', location: { name: 'Chicago, US' }, updated_at: NOW }], meta: { total: 1 } }));
  assert.equal(parsed?.expectedCount, 1); assert.equal(parsed?.incomplete, false); assert.equal(parsed?.listings[0]?.description, 'Build TypeScript & SQL.');
  assert.equal(parsed?.listings[0]?.country, 'Unknown'); assert.equal(parsed?.listings[0]?.postedAt, undefined);
  assert.equal(parsePublicAts(p.sources[0]!, url, '{"jobs":[],"meta":{"total":2}}')?.incomplete, true);
});
test('Lever public inventory uses skip/limit and preserves all description sections, location observations and unknown remote eligibility', () => {
  const url = publicAtsLink('https://jobs.lever.co/acme'); assert.ok(url);
  const job = { id: 'abc-def', text: 'Software Engineer', description: '<p>Opening and body TypeScript</p>', lists: [{ text: 'Requirements', content: '<li>SQL</li>' }], additional: '<p>Closing notice</p>',
    categories: { location: 'Chicago', allLocations: ['Chicago', 'Seattle'] }, country: 'US', workplaceType: 'remote', hostedUrl: 'https://jobs.lever.co/acme/abc-def', applyUrl: 'https://jobs.lever.co/acme/abc-def/apply', createdAt: 1234 };
  const parsed = parsePublicAts(profile().sources[0]!, url, JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ ...job, id: `a-${i}` }))));
  assert.equal(parsed?.listings.length, 50); assert.match(parsed!.links[0]!, /skip=50/);
  assert.match(parsed!.listings[0]!.description, /Opening and body TypeScript\n\nRequirements\nSQL\n\nClosing notice/);
  assert.deepEqual(parsed?.listings[0]?.remoteEligibility?.countries, ['Unknown']); assert.equal(parsed?.listings[0]?.postedAt, undefined);
  assert.deepEqual(parsed?.listings[0]?.locationObservations, ['Chicago', 'Seattle']);
  assert.equal(parsePublicAts(profile().sources[0]!, url, JSON.stringify([{ ...job, description: undefined }]))?.incomplete, true);
});