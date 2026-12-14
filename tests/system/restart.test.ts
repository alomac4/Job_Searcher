import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { buildApp } from '../../apps/server/src/app.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { Store } from '../../packages/storage/src/index.js';
import { fixture, listing, profileInput, testStore, TOKEN } from '../helpers.js';
import { amazonInput } from '../amazon-fixture.js';

async function waitFor(check: () => Promise<boolean>, label: string, attempts = 100): Promise<void> {
  for (let i = 0; i < attempts; i++) { if (await check()) return; await setTimeout(100); }
  throw new Error(`Timed out waiting for ${label}`);
}
async function killAtPoint(mode: string, amazon = false): Promise<void> {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./crash-child.js', import.meta.url)), mode], { env: { ...process.env, TEST_AMAZON_JSON: amazon ? '1' : '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = globalThis.setTimeout(() => reject(new Error('Crash child did not reach checkpoint')), 15_000);
      child.stdout.on('data', data => { if (String(data).includes('CRASH_POINT')) { clearTimeout(timeout); resolve(); } });
      child.once('exit', () => { clearTimeout(timeout); reject(new Error('Crash child exited before checkpoint')); });
      child.once('error', reject);
    });
  } finally {
    const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended;
  }
}
test('OS process termination before and after transaction commit preserves atomicity', { timeout: 180_000 }, async () => {
  const store = await testStore();
  try {
    const now = new Date().toISOString();
    const p = await store.createProfile(profileInput(), now);
    await store.importFixture(p._id, fixture([listing({ postedAt: now })])); await store.enqueue(p._id, 'crash-before', now);
    await killAtPoint('beforeCommit');
    console.log('Crash-before-commit checkpoint reached; waiting for database transaction cleanup during lease recovery.');
    assert.equal(await store.items.countDocuments(), 0); assert.equal(await store.reports.countDocuments(), 0); assert.equal(await store.outbox.countDocuments(), 0);
    // Advance injected clock instead of waiting a full minute for a crashed holder's lease.
    const later = new Date(Date.now() + 120_000).toISOString(); await new MonitoringWorker(store, { clock: () => later }).tick();
    assert.equal(await store.items.countDocuments(), 1);
    console.log('Crash-before-commit recovery verified.');
    await store.enqueue(p._id, 'crash-after', new Date().toISOString()); await killAtPoint('afterCommit');
    console.log('Crash-after-commit checkpoint reached.');
    assert.equal(await store.reports.countDocuments(), 2); assert.equal(await store.items.countDocuments(), 1);
    await new MonitoringWorker(store, { clock: () => later }).tick();
    assert.equal(await store.outbox.countDocuments({ status: 'sent' }), 2);
  } finally { await store.close(); }
});
test('Amazon pagination checkpoint and observations survive OS kill atomically, never ahead of report commit', { timeout: 180_000 }, async () => {
  const store = await testStore();
  try {
    const now = new Date().toISOString(); const p = await store.createProfile(amazonInput(), now);
    await store.enqueue(p._id, 'amazon-crash-before', now); await killAtPoint('beforeCommit', true);
    assert.equal(await store.discoveryStates.countDocuments(), 0); assert.equal(await store.observations.countDocuments(), 0); assert.equal(await store.reports.countDocuments(), 0);
    const later = new Date(Date.now() + 120_000).toISOString(); const recovered = (await store.claim(later))!;
    assert.ok(recovered); assert.deepEqual(await store.discoveryCheckpoints(p), {});
    // Saved discovery can be committed after recovery; no network or uncommitted cursor state is needed.
    await store.commit(recovered, later);
    assert.equal((await store.discoveryCheckpoints(p)).amazon?.nextOffset, 80); assert.equal(await store.observations.countDocuments(), 80);
    await store.enqueue(p._id, 'amazon-crash-after', new Date().toISOString()); await killAtPoint('afterCommit', true);
    assert.equal((await store.discoveryCheckpoints(p)).amazon?.nextOffset, 150); assert.equal(await store.observations.countDocuments(), 150);
    assert.equal(await store.reports.countDocuments(), 2);
    const reconnect = await Store.connect(process.env.TEST_MONGO_URI!, 'job_monitor_tests');
    try { assert.equal((await reconnect.discoveryCheckpoints(p)).amazon?.nextOffset, 150); } finally { await reconnect.close(); }
  } finally { await store.close(); }
});
test('real server/worker process restart retains reports and authentication on loopback', { timeout: 30_000 }, async () => {
  const store = await testStore(); const children: ChildProcess[] = [];
  const port = 31947; const base = `http://127.0.0.1:${port}`; const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
  const start = (app: string) => {
    const child = spawn(process.execPath, [`dist/apps/${app}/src/main.js`], { env: { ...process.env, MONGO_URI: process.env.TEST_MONGO_URI!, MONGO_DB: 'job_monitor_tests', JOB_MONITOR_TOKEN: TOKEN, PORT: String(port) }, stdio: 'ignore' });
    children.push(child); return child;
  };
  const stop = async (child: ChildProcess) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended;
  };
  try {
    let server = start('server'); let worker = start('worker');
    await waitFor(async () => { try { return (await fetch(`${base}/ready`, { headers })).ok; } catch { return false; } }, 'server readiness');
    assert.equal((await fetch(`${base}/health`)).status, 401);
    const p = await (await fetch(`${base}/api/v1/profiles`, { method: 'POST', headers, body: JSON.stringify(profileInput()) })).json() as { _id: string };
    const now = new Date().toISOString();
    assert.equal((await fetch(`${base}/api/v1/profiles/${p._id}/fixture`, { method: 'PUT', headers, body: JSON.stringify(fixture([listing({ postedAt: now })])) })).status, 200);
    const request = async (key: string) => fetch(`${base}/api/v1/profiles/${p._id}/runs`, { method: 'POST', headers, body: JSON.stringify({ idempotencyKey: key }) });
    assert.equal((await request('live-one')).status, 202);
    await waitFor(async () => (await store.reports.countDocuments()) === 1, 'first report');
    await stop(server); await stop(worker); server = start('server'); worker = start('worker');
    await waitFor(async () => { try { return (await fetch(`${base}/ready`, { headers })).ok; } catch { return false; } }, 'restarted server');
    assert.equal((await request('live-two')).status, 202);
    await waitFor(async () => (await store.reports.countDocuments()) === 2, 'second report');
    assert.equal(await store.items.countDocuments(), 1);
    const history = await (await fetch(`${base}/api/v1/profiles/${p._id}/reports`, { headers })).json() as { reports: unknown[] };
    assert.equal(history.reports.length, 2);
  } finally { await Promise.all(children.map(stop)); await store.close(); }
});
test('dedicated Docker MongoDB restart/outage fails readiness and retains durable scheduled state', { timeout: 45_000 }, async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN); let stopped = false;
  const docker = (args: string[]) => {
    const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 20_000 });
    assert.equal(result.status, 0, `Docker ${args[0]} failed`); return result.stdout.trim();
  };
  try {
    assert.equal(docker(['inspect', '--format', '{{index .Config.Labels "job-monitor.owner"}}', 'job-monitor-m1-mongo']).toLowerCase(), process.cwd().toLowerCase());
    const now = new Date().toISOString(); const p = await store.createProfile(profileInput(), now);
    await store.importFixture(p._id, fixture([listing({ postedAt: now })]));
    const chosen = await store.updateSchedule(p._id, { enabled: true, intervalMinutes: 360 }, now);
    await store.enqueue(p._id, 'pending-across-database-restart', now);
    docker(['stop', '-t', '2', 'job-monitor-m1-mongo']); stopped = true;
    assert.equal((await app.inject({ method: 'GET', url: '/ready', headers: { authorization: `Bearer ${TOKEN}` } })).statusCode, 503);
    const client = new MongoClient(process.env.TEST_MONGO_URI!, { serverSelectionTimeoutMS: 1000 });
    try { await assert.rejects(client.connect()); } finally { await client.close(); }
    docker(['start', 'job-monitor-m1-mongo']); stopped = false;
    await waitFor(async () => { try { await store.ready(); return true; } catch { return false; } }, 'database restart', 20);
    assert.equal((await store.profile(p._id)).nextRunAt, chosen.nextRunAt);
    await new MonitoringWorker(store).tick(); assert.equal(await store.items.countDocuments(), 1);
    const reconnect = await Store.connect(process.env.TEST_MONGO_URI!, 'job_monitor_tests');
    try { assert.equal(await reconnect.reports.countDocuments(), 1); } finally { await reconnect.close(); }
    const ports = docker(['port', 'job-monitor-m1-mongo']); assert.equal(ports, '27017/tcp -> 127.0.0.1:27027');
  } finally { if (stopped) docker(['start', 'job-monitor-m1-mongo']); await app.close(); await store.close(); }
});