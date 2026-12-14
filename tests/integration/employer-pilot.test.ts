import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../../apps/server/src/app.js';
import { EmployerPilotService } from '../../packages/research/src/employer-pilot-service.js';
import { amazonPage } from '../amazon-fixture.js';
import { NOW, TOKEN, profileInput, testStore } from '../helpers.js';
const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` };
test('saved pilots survive service restart, scope listings by profile and deduplicate request keys without monitoring changes', async () => {
  const store = await testStore();
  try {
    const p = await store.createProfile(profileInput(), NOW); const other = await store.createProfile(profileInput(), NOW);
    let calls = 0;
    const service = new EmployerPilotService(store, { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async () => {
      calls++; return { status: 200, headers: { 'content-type': 'application/json' }, body: amazonPage(0, 10) };
    } });
    await assert.rejects(service.run(p._id, 'amazon', false, 'request-1')); assert.equal(calls, 0);
    const first = await service.run(p._id, 'amazon', true, 'request-1'); assert.equal(first!.status, 'observed');
    assert.ok(first!.requests.length > 0); assert.equal('passes' in first!.result!, false);
    const count = calls; const restarted = new EmployerPilotService(store, { dispatch: async () => { throw new Error('No extra dispatch allowed'); } });
    assert.equal((await restarted.run(p._id, 'amazon', true, 'request-1'))!._id, first!._id);
    await assert.rejects(restarted.run(p._id, 'siemens', true, 'request-1'), /another employer/);
    assert.equal((await restarted.list(p._id)).pilots.length, 1); assert.equal((await restarted.list(other._id)).pilots.length, 0);
    assert.equal(calls, count); assert.deepEqual(await store.profile(p._id), p); assert.equal(await store.runs.countDocuments(), 0);
    assert.equal(await store.db.collection('researchCandidates').countDocuments(), 0); assert.equal(await service.locks.countDocuments(), 0);
  } finally { await store.close(); }
});
test('durable pilot lock excludes other services and interrupted locks never auto-expire or restart', async () => {
  const store = await testStore();
  try {
    const p = await store.createProfile(profileInput(), NOW); let release!: () => void; let entered!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; }); const ready = new Promise<void>(resolve => { entered = resolve; });
    let calls = 0;
    const service = new EmployerPilotService(store, { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async () => {
      calls++; entered(); await waiting; return { status: 403, headers: { 'content-type': 'text/html' }, body: 'Denied' };
    } });
    const run = service.run(p._id, 'amazon', true, 'one');
    await ready;
    try {
      const duplicate = await service.run(p._id, 'amazon', true, 'one'); assert.equal(duplicate!.status, 'running');
      await assert.rejects(new EmployerPilotService(store).run(p._id, 'siemens', true, 'two'), /running or interrupted/);
    } finally { release(); await run; }
    assert.equal(calls, 1);
    await service.locks.insertOne({ _id: 'public-employer-pilot', pilotId: 'interrupted', startedAt: NOW });
    await assert.rejects(service.run(p._id, 'amazon', true, 'three'), /running or interrupted/); assert.equal(calls, 1);
  } finally { await store.close(); }
});
test('pilot API rejects missing authentication, false consent, arbitrary employers and extra fields before any dispatch', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); const url = `/api/v1/profiles/${p._id}/employer-pilots`;
    const payload = { employer: 'amazon', consent: true, requestKey: 'test-api' };
    assert.equal((await app.inject({ method: 'POST', url, headers: { host: headers.host }, payload })).statusCode, 401);
    for (const body of [{ ...payload, consent: false }, { ...payload, employer: 'arbitrary' }, { ...payload, extra: true }, { ...payload, requestKey: '../invalid' }]) {
      assert.equal((await app.inject({ method: 'POST', url, headers, payload: body })).statusCode, 400);
    }
    const saved = await app.inject({ url, headers }); assert.equal(saved.statusCode, 200); assert.deepEqual(saved.json().pilots, []);
    assert.equal(await store.db.collection('employerPilots').countDocuments(), 0);
    assert.equal((await app.inject({ url: '/api/v1/profiles/missing/employer-pilots', headers })).statusCode, 404);
  } finally { await app.close(); await store.close(); }
});