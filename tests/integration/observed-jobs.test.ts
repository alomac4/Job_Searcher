import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../../apps/server/src/app.js';
import { observedJobs } from '../../packages/storage/src/observed-jobs.js';
import { OWNER_PAGE_BYTES } from '../../packages/storage/src/owner-reports.js';
import { NOW, profileInput, testStore, TOKEN } from '../helpers.js';
import { seedObservations } from '../client-lifecycle-fixture.js';

test('observed job pages traverse over 200 tied-time records without skips and enforce owner/profile/cursor boundaries', async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const other = await store.createProfile(profileInput(), NOW);
  const rows = await seedObservations(store, profile, 237); const foreign = await seedObservations(store, other, 1); const app = await buildApp(store, TOKEN, () => NOW); const headers = { authorization: `Bearer ${TOKEN}` };
  try {
    const seen: string[] = []; let cursor: string | undefined;
    do { const result = await app.inject({ url: `/api/v1/profiles/${profile._id}/observation-history${cursor ? `?before=${cursor}` : ''}`, headers }); assert.equal(result.statusCode, 200);
      const page = result.json(); assert.ok(Buffer.byteLength(result.body) <= OWNER_PAGE_BYTES); assert.ok(page.observations.length <= 20); seen.push(...page.observations.map((row: { _id: string }) => row._id)); cursor = page.nextCursor ?? undefined;
    } while (cursor);
    assert.deepEqual(seen, rows.map(row => row._id)); assert.equal(new Set(seen).size, 237);
    for (const id of [foreign[0]!._id, 'missing']) assert.equal((await app.inject({ url: `/api/v1/profiles/${profile._id}/observation-history?before=${id}`, headers })).statusCode, 404);
    for (const query of ['before=../bad', 'unexpected=true', 'before=a&before=b']) assert.equal((await app.inject({ url: `/api/v1/profiles/${profile._id}/observation-history?${query}`, headers })).statusCode, 400);
    assert.equal((await app.inject({ url: `/api/v1/profiles/${profile._id}/observation-history` })).statusCode, 401);
    assert.equal((await app.inject({ url: `/api/v1/profiles/${profile._id}/observation-history`, headers: { ...headers, origin: 'https://other.example' } })).statusCode, 403);
    assert.equal(await store.reports.countDocuments(), 0); assert.equal(await store.deliveries.countDocuments(), 0);
  } finally { await app.close(); await store.close(); }
});
test('observed page byte budget preserves multibyte descriptions, excludes old snapshots and refuses a single oversized job explicitly', async () => {
  const store = await testStore(); const profile = await store.createProfile(profileInput(), NOW); const text = '完整😀'.repeat(22000);
  try {
    const rows = await seedObservations(store, profile, 12, text); await store.observations.updateMany({}, { $set: { discoveryListing: { ...rows[0]!.listing, description: 'snapshot-not-current' } } });
    const seen: string[] = []; let cursor: string | undefined;
    do { const page = await observedJobs(store, profile._id, cursor); assert.ok(Buffer.byteLength(JSON.stringify(page)) <= OWNER_PAGE_BYTES); assert.ok(page.observations.length < 20);
      for (const row of page.observations) { assert.equal(row.listing.description, text); assert.equal(Object.hasOwn(row, 'discoveryListing'), false); seen.push(row._id); } cursor = page.nextCursor ?? undefined;
    } while (cursor);
    assert.deepEqual(seen, rows.map(row => row._id));
    await store.observations.updateOne({ _id: rows[0]!._id }, { $set: { 'listing.description': '界'.repeat(600000) } }); await assert.rejects(observedJobs(store, profile._id), /Nothing was shortened or skipped/);
  } finally { await store.close(); }
});