import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../../apps/server/src/app.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { ResumeService } from '../../packages/talent/src/resumes.js';
import { NOW, fixture, listing, profileInput, testStore, TOKEN } from '../helpers.js';
const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` };
test('resume recommendations use scoped saved revision and literal evidence without mutating resume, report or schedule', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); const other = await store.createProfile(profileInput(), NOW);
    await store.importFixture(p._id, fixture([listing({ description: 'TypeScript React Docker' })])); await store.enqueue(p._id, 'recommendations', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
    const observed = (await store.observations.findOne({ profileId: p._id }))!;
    const resumes = new ResumeService(store, TOKEN); const saved = await resumes.save(p._id, { text: 'Synthetic TypeScript resume contact@example.com', confirmedSkills: ['TypeScript', 'React'], useForMatching: false }, null, NOW);
    const url = `/api/v1/profiles/${p._id}/resume-recommendations?observationId=${observed._id}`;
    const result = await app.inject({ url, headers }); assert.equal(result.statusCode, 200); const data = result.json();
    assert.equal(data.resumeRevision, saved.revision); assert.equal(data.jobContentHash, observed.contentHash); assert.equal(data.items.find((i: { skill: string }) => i.skill === 'React').state, 'confirmed-not-mentioned');
    assert.equal(JSON.stringify(data).includes('contact@example.com'), false);
    assert.deepEqual(await resumes.read(p._id), saved); assert.deepEqual(await store.profile(p._id), p); assert.equal(await store.items.countDocuments(), 1);
    assert.equal((await app.inject({ url, headers: { host: headers.host } })).statusCode, 401);
    assert.equal((await app.inject({ url: `/api/v1/profiles/${other._id}/resume-recommendations?observationId=${observed._id}`, headers })).statusCode, 404);
    assert.equal((await app.inject({ url: `${url}&extra=true`, headers })).statusCode, 400);
    const analysis = (await app.inject({ url: `/api/v1/profiles/${p._id}/analysis`, headers })).json(); assert.equal(analysis.statistics.coverage.firstObservedAt, NOW);
  } finally { await app.close(); await store.close(); }
});