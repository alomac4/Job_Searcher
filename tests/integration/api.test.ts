import test from 'node:test';
import assert from 'node:assert/strict';
import { MongoClient } from 'mongodb';
import { buildApp } from '../../apps/server/src/app.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { fixture, listing, NOW, profileInput, testStore, TOKEN } from '../helpers.js';

test('authenticated API workflow, strict schema validation and source boundary', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  const headers = { authorization: `Bearer ${TOKEN}` };
  try {
    for (const url of ['/health', '/ready', '/api/v1/profiles', '/api/v1/notifications']) {
      assert.equal((await app.inject({ method: 'GET', url })).statusCode, 401);
      assert.equal((await app.inject({ method: 'GET', url, headers: { authorization: 'Bearer wrong' } })).statusCode, 401);
    }
    assert.equal((await app.inject({ method: 'GET', url: '/health', headers: { ...headers, origin: 'https://malicious.example.com' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'GET', url: '/health', headers: { ...headers, 'sec-fetch-site': 'cross-site' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'GET', url: '/ready', headers })).statusCode, 200);
    for (const payload of [{ ...profileInput(), surprise: true }, { ...profileInput(), includeRemote: 'true' }, { ...profileInput(), schedule: { enabled: true, intervalMinutes: 0 } }]) {
      assert.equal((await app.inject({ method: 'POST', url: '/api/v1/profiles', headers, payload })).statusCode, 400);
    }
    const result = await app.inject({ method: 'POST', url: '/api/v1/profiles', headers, payload: profileInput() });
    assert.equal(result.statusCode, 201); const p = result.json(); assert.equal(p.nextRunAt, null);
    assert.equal((await app.inject({ method: 'POST', url: `/api/v1/profiles/${p._id}/runs`, headers, payload: { idempotencyKey: 'not-imported' } })).statusCode, 409);
    const board = fixture([listing({ sourceUrl: 'https://indeed.com/careers/J-100' })]);
    assert.equal((await app.inject({ method: 'PUT', url: `/api/v1/profiles/${p._id}/fixture`, headers, payload: board })).statusCode, 400);
    const updateOnly = fixture(); Object.assign(updateOnly.batches[0]!.listings[0]!, { updatedAt: NOW });
    assert.equal((await app.inject({ method: 'PUT', url: `/api/v1/profiles/${p._id}/fixture`, headers, payload: updateOnly })).statusCode, 400);
    assert.equal((await app.inject({ method: 'PUT', url: `/api/v1/profiles/${p._id}/fixture`, headers, payload: fixture() })).statusCode, 200);
    const runResult = await app.inject({ method: 'POST', url: `/api/v1/profiles/${p._id}/runs`, headers, payload: { idempotencyKey: 'api-run' } }); assert.equal(runResult.statusCode, 202);
    await new MonitoringWorker(store, { clock: () => NOW }).tick();
    const runs = await app.inject({ method: 'GET', url: `/api/v1/runs/${runResult.json()._id}`, headers });
    assert.equal(runs.json().status, 'completed'); assert.equal(runs.json().fixture, undefined);
    const history = await app.inject({ method: 'GET', url: `/api/v1/profiles/${p._id}/reports`, headers }); const report = history.json().reports[0]; assert.equal(report.newJobCount, 1);
    const details = await app.inject({ method: 'GET', url: `/api/v1/reports/${report._id}`, headers });
    assert.equal(details.json().jobs[0].applyUrl, listing().applyUrl);
    assert.equal((await app.inject({ method: 'POST', url: `/api/v1/reports/${report._id}/read`, headers })).statusCode, 200);
    assert.equal((await store.reports.findOne({ _id: report._id }))?.readAt, NOW);
    const changed = await app.inject({ method: 'PUT', url: `/api/v1/profiles/${p._id}/schedule`, headers, payload: { enabled: true, intervalMinutes: 360 } });
    assert.equal(changed.json().nextRunAt, '2026-10-26T04:00:00.000Z');
    const notifications = await app.inject({ method: 'GET', url: '/api/v1/notifications', headers });
    assert.equal(notifications.json().deliveries.length, 1);
    assert.equal(JSON.stringify(notifications.json()).includes(listing().description), false);
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/reports/not-found', headers })).statusCode, 404);
    const oversized = await app.inject({ method: 'PUT', url: `/api/v1/profiles/${p._id}/fixture`, headers: { ...headers, 'content-type': 'application/json' }, payload: ' '.repeat(2 * 1024 * 1024 + 1) });
    assert.equal(oversized.statusCode, 413);
  } finally { await app.close(); await store.close(); }
});
test('MongoDB rejects anonymous reads and application user cannot access test database', async () => {
  const uri = process.env.TEST_MONGO_URI!;
  const clean = new URL(uri); clean.username = ''; clean.password = '';
  const anonymous = new MongoClient(clean.toString(), { serverSelectionTimeoutMS: 3000 });
  const appClient = new MongoClient(process.env.MONGO_URI!, { serverSelectionTimeoutMS: 3000 });
  try {
    await anonymous.connect(); await assert.rejects(anonymous.db('job_monitor_tests').collection('profiles').findOne());
    await appClient.connect(); await assert.rejects(appClient.db('job_monitor_tests').collection('profiles').findOne());
  } finally { await anonymous.close(); await appClient.close(); }
});