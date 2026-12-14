import test from 'node:test';
import assert from 'node:assert/strict';
import { assertEmployerPage, canonicalJobId, contentHash, eligibility, employerOrigin, instant, intervalNext, publicUrl, validateFixture, validateProfile } from '../../packages/domain/src/index.js';
import { discoverSynthetic } from '../../packages/source-adapters/src/index.js';
import { fixture, listing, NOW, profile, profileInput } from '../helpers.js';

test('schedule starts disabled and manual-only; three hours is not a default', () => {
  assert.equal(intervalNext(profileInput().schedule, NOW), null);
});
for (const [minutes, expected] of [[15, '2026-10-25T22:15:00.000Z'], [360, '2026-10-26T04:00:00.000Z']] as const) {
  test(`user interval ${minutes} minutes is respected`, () => assert.equal(intervalNext({ enabled: true, intervalMinutes: minutes }, NOW), expected));
}
test('paused schedule never creates a next-run date', () => assert.equal(intervalNext({ enabled: false, intervalMinutes: 15 }, NOW), null));
for (const minutes of [0, -1, 0.5, 10_081, NaN, Infinity, null]) {
  test(`invalid enabled interval ${minutes} is rejected`, () => assert.throws(() => intervalNext({ enabled: true, intervalMinutes: minutes }, NOW)));
}
test('freshness and scheduling are independent', () => {
  const p = profile(); const job = listing();
  p.schedule = { enabled: true, intervalMinutes: 15 }; const first = eligibility(p, job, NOW);
  p.schedule.intervalMinutes = 360; assert.equal(eligibility(p, job, NOW), first);
  const next = intervalNext(p.schedule, NOW); delete job.postedAt;
  assert.equal(eligibility(p, job, NOW), 'unknownPostingTime'); assert.equal(intervalNext(p.schedule, NOW), next);
});
test('inclusive publication boundary accepts exactly 3 hours; 1 ms older and future are rejected', () => {
  assert.equal(eligibility(profile(), listing({ postedAt: '2026-10-25T19:00:00.000Z' }), NOW), 'eligible');
  assert.equal(eligibility(profile(), listing({ postedAt: '2026-10-25T18:59:59.999Z' }), NOW), 'tooOldOrFuture');
  assert.equal(eligibility(profile(), listing({ postedAt: '2026-10-25T22:00:00.001Z' }), NOW), 'tooOldOrFuture');
});
for (const value of ['today', '3 hours ago', '2026-10-25', '2026-10-25T21:00:00', '2026-02-30T21:00:00Z', 'yesterday', 'bad']) {
  test(`ambiguous/invalid date ${value} does not become publication evidence`, () => assert.equal(instant(value), null));
}
test('explicit offset publication date works and missing evidence is not inferred', () => {
  assert.equal(eligibility(profile(), listing({ postedAt: '2026-10-25T16:00:00-05:00' }), NOW), 'eligible');
  const job = listing(); delete job.publicationEvidence;
  assert.equal(eligibility(profile(), job, NOW), 'unknownPostingTime');
});
test('country, remote flag, title and exclusions deterministically filter jobs', () => {
  assert.equal(eligibility(profile(), listing({ country: 'CA' }), NOW), 'notMatching');
  assert.equal(eligibility(profile(), listing({ description: 'TypeScript unpaid role' }), NOW), 'notMatching');
  assert.equal(eligibility(profile(), listing({ title: 'Accountant' }), NOW), 'notMatching');
  assert.equal(eligibility(profile(), listing({ location: 'New York' }), NOW), 'notMatching');
  assert.equal(eligibility(profile(), listing({ location: 'Anywhere', workMode: 'remote' }), NOW), 'eligible');
  const p = profile(); p.includeRemote = false;
  assert.equal(eligibility(p, listing({ workMode: 'remote' }), NOW), 'notMatching');
});
test('stable identity ignores URL tracking/content updates and preserves meaningful employer IDs', () => {
  const original = canonicalJobId(profile(), listing());
  assert.equal(canonicalJobId(profile(), listing({ sourceUrl: 'https://acme.example.com/careers/J-100?utm_source=test', description: 'Updated TypeScript work' })), original);
  assert.notEqual(contentHash(listing()), contentHash(listing({ description: 'Changed TypeScript role' })));
  const p = profile(); p.sources[0]!.origin = 'https://other-employer.example.com';
  assert.notEqual(canonicalJobId(p, listing()), original);
});
for (const host of ['indeed.com', 'jobs.greenhouse.io', 'api.lever.co', 'foo.myworkdayjobs.com', 'linkedin.com', 'ashbyhq.com']) {
  test(`job board/ATS origin ${host} is rejected before any dispatch`, () => assert.throws(() => employerOrigin(`https://${host}`)));
}
for (const url of ['http://acme.example.com/careers/1', 'https://user:secret@acme.example.com/careers/1', 'https://127.0.0.1/careers/1', 'https://[::1]/careers/1', 'https://acme.local/careers/1', 'file:///C:/secret', 'javascript:alert(1)', 'https://acme.example.com:444/careers/1']) {
  test(`unsafe URL rejected: ${url.replace('user:secret@', '[credentials]@')}`, () => assert.throws(() => publicUrl(url)));
}
test('exact approved origin/path defeats suffix, lookalike and traversal tricks', () => {
  const source = profile().sources[0]!;
  for (const url of ['https://acme.example.com.evil.example/careers/1', 'https://evil.example/careers/1', 'https://acme.example.com/careers-evil/1', 'https://acme.example.com/careers/../private/1', 'https://acme.example.com/api/1']) assert.throws(() => assertEmployerPage(source, url));
});
test('offline adapter records no transport requests and stores external apply links without visiting', () => {
  const oldFetch = globalThis.fetch; let requested = 0;
  globalThis.fetch = async () => { requested++; throw new Error('No network permitted'); };
  try {
    const data = discoverSynthetic(profile(), fixture());
    assert.equal(data.batches[0]?.listings[0]?.applyUrl, listing().applyUrl);
    assert.equal(requested, 0);
    assert.notEqual(data, fixture());
  } finally { globalThis.fetch = oldFetch; }
});
test('import cannot launder board/API/directory provenance, redirects or unknown sources', () => {
  for (const sourceUrl of ['https://indeed.com/jobs/1', 'https://api.greenhouse.io/v1/boards/acme', 'https://directory.example.com/listings/1', 'https://acme.example.com/api/1']) assert.throws(() => validateFixture(profile(), fixture([listing({ sourceUrl })])));
  const data = fixture(); data.batches[0]!.sourceId = 'unknown'; assert.throws(() => validateFixture(profile(), data));
});
test('malformed/missing batches, blocked-with-listings and conflicting duplicate IDs are rejected', () => {
  const missing = fixture(); missing.batches = []; assert.throws(() => validateFixture(profile(), missing));
  const blocked = fixture(); blocked.batches[0]!.status = 'blocked'; assert.throws(() => validateFixture(profile(), blocked));
  assert.throws(() => validateFixture(profile(), fixture([listing(), listing({ title: 'Different engineer' })])));
});
test('source ownership is explicitly owner-attested, never inferred from an arbitrary domain', () => {
  const p = profileInput(); p.sources[0]!.ownershipEvidence = '';
  assert.throws(() => validateProfile(p, NOW));
  const unknown = profileInput(); unknown.sources[0]!.approved = false as unknown as true;
  assert.throws(() => validateProfile(unknown, NOW));
});