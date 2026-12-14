import test from 'node:test';
import assert from 'node:assert/strict';
import { PILOT_LIMITS, pilotSource, reviewPilotJob, runEmployerPilot } from '../../packages/research/src/employer-pilot.js';
import { approvedDestination } from '../../packages/source-adapters/src/transport.js';
import { amazonPage } from '../amazon-fixture.js';
import { listing } from '../helpers.js';
const resolve = async () => [{ address: '8.8.8.8', family: 4 }];
test('pilot requires explicit consent and only named employer public paths', async () => {
  let calls = 0;
  await assert.rejects(runEmployerPilot('amazon', false, { resolve, dispatch: async () => { calls++; throw new Error('not allowed'); } }));
  assert.equal(calls, 0);
  for (const employer of ['amazon', 'siemens'] as const) {
    const source = pilotSource(employer);
    for (const url of ['https://external.example.com/jobs', `${source.origin}/login`, `${source.origin}/apply`, `${source.origin}/account`]) assert.throws(() => approvedDestination(source, url));
    assert.equal(approvedDestination(source, source.live!.entryUrl).origin, source.origin);
  }
  assert.throws(() => pilotSource('other' as 'amazon'));
});
test('pilot globally bounds requests across repeated discovery passes and records response provenance', async () => {
  let calls = 0; let snapshots = 0;
  const result = await runEmployerPilot('amazon', true, { resolve, dispatch: async url => {
    calls++; return { status: 200, headers: { 'content-type': 'application/json' }, body: amazonPage(Number(url.searchParams.get('offset')), 1000) };
  } }, async rows => { snapshots++; assert.ok(rows.length <= PILOT_LIMITS.maxRequests); });
  assert.equal(result.status, 'observed'); assert.equal(calls, 10); assert.equal(result.requests.length, 10);
  assert.equal(result.passes.length, 2); assert.ok(result.duplicateObservations > 0);
  assert.ok(result.requests.every(row => row.outcome === 'received' && row.status === 200 && row.contentHash?.length === 64));
  assert.equal(snapshots, calls * 2); assert.ok(result.reviews.every(job => job.remote === 'unknown'));
});
test('pilot stops after access denial without alternate origin or automatic new pass', async () => {
  let calls = 0;
  const result = await runEmployerPilot('amazon', true, { resolve, dispatch: async () => { calls++; return { status: 403, headers: { 'content-type': 'text/html' }, body: 'Access denied' }; } });
  assert.equal(result.status, 'blocked'); assert.equal(calls, 1); assert.equal(result.passes.length, 1); assert.equal(result.requests[0]?.status, 403);
});
test('pilot records attempts before dispatch and cannot continue when audit persistence fails', async () => {
  let calls = 0;
  await assert.rejects(runEmployerPilot('amazon', true, { resolve, dispatch: async () => { calls++; throw new Error('must not dispatch'); } }, async () => { throw new Error('disk unavailable'); }), /audit unavailable/);
  assert.equal(calls, 0);
});
test('Siemens denial of a detail stops dispatch of all later queued URLs', async () => {
  let calls = 0;
  const result = await runEmployerPilot('siemens', true, { resolve, dispatch: async () => {
    calls++;
    return calls === 1 ? { status: 200, headers: { 'content-type': 'text/html' }, body: '<a href="/en_US/externaljobs/JobDetail/123">First</a><a href="/en_US/externaljobs/JobDetail/124">Second</a>' }
      : { status: 403, headers: { 'content-type': 'text/html' }, body: 'Access denied' };
  } });
  assert.equal(calls, 2); assert.equal(result.requests.length, 2); assert.equal(result.passes.length, 1);
});
test('network failure terminates the pilot without automatic retries', async () => {
  let calls = 0;
  const result = await runEmployerPilot('amazon', true, { resolve, backoff: async () => {}, dispatch: async () => { calls++; throw new Error('offline'); } });
  assert.equal(calls, 1); assert.equal(result.requests[0]?.outcome, 'failed'); assert.equal(result.status, 'blocked');
});
test('pilot retains a byte-limited result without issuing further requests after total-byte exhaustion', async () => {
  let calls = 0;
  const page = amazonPage(0, 1000);
  const oversized = `${page}${' '.repeat(2_000_000 - Buffer.byteLength(page))}`;
  const result = await runEmployerPilot('amazon', true, { resolve, dispatch: async () => {
    calls++; return { status: 200, headers: { 'content-type': 'application/json' }, body: oversized };
  } });
  assert.equal(calls, 5); assert.equal(result.receivedBytes, PILOT_LIMITS.maxBytes); assert.equal(result.requests.length, 5);
});
test('pilot blocks unsafe DNS before dispatch or request audit', async () => {
  let calls = 0;
  const result = await runEmployerPilot('amazon', true, { resolve: async () => [{ address: '127.0.0.1', family: 4 }], dispatch: async () => { calls++; throw new Error('must not dispatch'); } });
  assert.equal(result.status, 'blocked'); assert.equal(calls, 0); assert.equal(result.requests.length, 0);
});
test('US office or free-text remote language is not explicit US-remote eligibility', () => {
  const job = listing({ workMode: 'remote', country: 'US', location: 'Remote', description: 'Remote software work in the United States.' });
  assert.equal(reviewPilotJob(job).country, 'US-location-advertised'); assert.equal(reviewPilotJob(job).remote, 'unknown');
  job.remoteEligibility = { countries: ['US'], evidence: 'Employer explicitly advertises US remote eligibility.' };
  assert.equal(reviewPilotJob(job).remote, 'US-remote-advertised');
  job.workMode = 'hybrid'; assert.equal(reviewPilotJob(job).remote, 'unknown');
  delete job.postedAt; assert.equal(reviewPilotJob(job).freshness, 'date-only-or-unknown');
});