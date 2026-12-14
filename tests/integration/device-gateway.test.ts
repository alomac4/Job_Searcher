import test from 'node:test';
import assert from 'node:assert/strict';
import { connect, createServer } from 'node:net';
import { request } from 'node:https';
import { createServer as httpsServer } from 'node:https';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildDeviceGateway } from '../../apps/server/src/device-gateway.js';
import { DevicePairings, deviceSecret } from '../../packages/storage/src/device-pairings.js';
import { DeviceClient } from '../../packages/storage/src/device-client.js';
import { deviceCertificate } from '../../packages/domain/src/device-transport.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { TEST_TLS_CERT, TEST_TLS_KEY, TEST_ROTATED_CERT } from '../device-tls-fixture.js';
import { fixture, listing, NOW, TOKEN, profileInput, testStore } from '../helpers.js';
import { writePrivateBackupFile } from '../../packages/storage/src/backup-files.js';
async function port() { const server = createServer(); await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); const port = (server.address() as { port: number }).port; await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); return port; }
function raw(origin: string, path: string, headers: Record<string, string> = {}, method = 'GET', body?: unknown): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => { const req = request(`${origin}${path}`, { method, ca: TEST_TLS_CERT, minVersion: 'TLSv1.3', headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) } }, response => {
    let text = ''; response.on('data', chunk => { text += chunk; }); response.on('end', () => resolve({ status: response.statusCode!, body: text })); response.on('error', reject);
  }); req.on('error', reject); req.end(body ? JSON.stringify(body) : undefined); });
}
test('actual pinned TLS enrollment/read gateway requires owner approval and scopes every report without owner-token access', { timeout: 60000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); const other = await store.createProfile(profileInput(), NOW);
  await store.importFixture(p._id, fixture(Array.from({ length: 23 }, (_, i) => listing({ employerJobId: `J-${i}` })))); await store.enqueue(p._id, 'device-reports', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
  await store.importFixture(other._id, fixture([listing({ title: 'Foreign private role' })])); await store.enqueue(other._id, 'other-reports', NOW); await new MonitoringWorker(store, { clock: () => NOW }).tick();
  const report = await store.reports.findOne({ profileId: p._id }); const foreign = await store.reports.findOne({ profileId: other._id }); assert.ok(report); assert.ok(foreign);
  const origin = `https://127.0.0.1:${await port()}`; const app = await buildDeviceGateway(store, TOKEN, { origin, cert: TEST_TLS_CERT, key: TEST_TLS_KEY }); await app.listen({ host: '127.0.0.1', port: Number(new URL(origin).port) });
  const connection = { origin, certificate: TEST_TLS_CERT.toString(), fingerprint: deviceCertificate(TEST_TLS_CERT, origin).fingerprint }; const client = new DeviceClient(connection); const devices = new DevicePairings(store, TOKEN);
  try {
    const plaintext = await new Promise<string>((resolve, reject) => {
      const socket = connect(Number(new URL(origin).port), '127.0.0.1'); let data = '';
      socket.setTimeout(2000, () => { socket.destroy(); reject(new Error('Plaintext TLS listener probe timed out')); });
      socket.on('connect', () => socket.end(`GET /device/v1/session HTTP/1.1\r\nHost: ${new URL(origin).host}\r\nConnection: close\r\n\r\n`));
      socket.on('data', chunk => { data += chunk.toString(); }); socket.on('error', () => resolve(data)); socket.on('close', () => resolve(data));
    }); assert.equal(plaintext.includes('200'), false); assert.equal(plaintext.includes('Device authentication'), false);
    const invite = await devices.invite(p._id, 'TLS synthetic client', true); const secret = deviceSecret(); const enrollment = await client.enroll(invite.device.id, invite.invitation, secret) as { fingerprint: string };
    await assert.rejects(client.session(invite.device.id, secret)); await devices.approve(invite.device.id, enrollment.fingerprint, true);
    const session = await client.session(invite.device.id, secret) as { profileId: string }; assert.equal(session.profileId, p._id);
    const reports = await client.reports(invite.device.id, secret) as { reports: { id: string }[] }; assert.deepEqual(reports.reports.map(row => row.id), [report._id]);
    const first = await client.report(invite.device.id, secret, report._id) as { jobs: { id: string }[]; nextCursor: string }; assert.equal(first.jobs.length, 20); assert.ok(first.nextCursor);
    const second = await client.report(invite.device.id, secret, report._id, first.nextCursor) as { jobs: { id: string }[]; nextCursor: string | null }; assert.equal(second.jobs.length, 3); assert.equal(second.nextCursor, null); assert.equal(new Set([...first.jobs, ...second.jobs].map(row => row.id)).size, 23);
    await assert.rejects(client.report(invite.device.id, secret, foreign._id)); assert.equal((await store.reports.findOne({ _id: report._id }))?.readAt, null);
    assert.equal((await raw(origin, '/device/v1/reports', { authorization: `Bearer ${TOKEN}` })).status, 401);
    assert.equal((await raw(origin, '/api/v1/profiles', { authorization: `Bearer ${TOKEN}` })).status, 404);
    for (const path of ['/device/v1/contacts', '/device/v1/resumes', '/device/v1/models', '/device/v1/scan']) assert.equal((await raw(origin, path, { authorization: `Device ${invite.device.id}.${secret}` })).status, 404);
    for (const headers of [{ origin }, { host: 'localhost:9999' }, { 'x-forwarded-for': '127.0.0.1' }, { 'sec-fetch-site': 'same-origin' }, { cookie: 'session=x' }]) assert.equal((await raw(origin, '/device/v1/session', headers)).status, 403);
    assert.equal((await raw(origin, '/device/v1/session?token=bad')).status, 400);
    assert.equal((await raw(origin, '/device/v1/enroll', {}, 'POST', { id: invite.device.id, invitation: invite.invitation, secret, extra: true })).status, 400);
    assert.equal((await app.inject({ url: '/device/v1/session', headers: { host: new URL(origin).host } })).statusCode, 403);
    await devices.revoke(invite.device.id, true); await assert.rejects(client.reports(invite.device.id, secret));
    assert.equal((await store.profile(p._id)).schedule.enabled, false);
  } finally { client.close(); await app.close(); await store.close(); }
});
test('pinned device client never follows redirects, falls back to HTTP, or accepts untrusted TLS', { timeout: 20000 }, async () => {
  let requests = 0; const server = httpsServer({ cert: TEST_TLS_CERT, key: TEST_TLS_KEY }, (_req, response) => { requests++; response.writeHead(302, { location: 'http://127.0.0.1:1/leak' }); response.end(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = `https://127.0.0.1:${(server.address() as { port: number }).port}`;
  const client = new DeviceClient({ origin, certificate: TEST_TLS_CERT.toString(), fingerprint: deviceCertificate(TEST_TLS_CERT, origin).fingerprint });
  try {
    await assert.rejects(new Promise<void>((resolve, reject) => { const req = request(origin, { rejectUnauthorized: true }, response => { response.resume(); resolve(); }); req.on('error', reject); req.end(); })); assert.equal(requests, 0);
    await assert.rejects(client.session('synthetic-device', deviceSecret())); assert.equal(requests, 1);
  }
  finally { client.close(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
test('certificate rotation is refused by the original pin even with the same test key, and succeeds only with explicit replacement identity', {timeout:20000},async()=>{
  let requests=0;const server=httpsServer({cert:TEST_ROTATED_CERT,key:TEST_TLS_KEY},(_req,res)=>{requests++;res.writeHead(200,{'content-type':'application/json'});res.end('{"synthetic":true}');});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`https://127.0.0.1:${(server.address() as {port:number}).port}`;
  const old=new DeviceClient({origin,certificate:TEST_TLS_CERT.toString(),fingerprint:deviceCertificate(TEST_TLS_CERT,origin).fingerprint});const replacement=new DeviceClient({origin,certificate:TEST_ROTATED_CERT.toString(),fingerprint:deviceCertificate(TEST_ROTATED_CERT,origin).fingerprint});
  try{await assert.rejects(old.session('synthetic-device',deviceSecret()));assert.equal(requests,0);assert.deepEqual(await replacement.session('synthetic-device',deviceSecret()),{synthetic:true});assert.equal(requests,1);}finally{old.close();replacement.close();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
test('device gateway fences revocation during report reads and applies explicit process-local abuse budget', { timeout: 20000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); const devices = new DevicePairings(store, TOKEN); const secret = deviceSecret();
  const invitation = await devices.invite(p._id, 'Read race', true); const pending = await devices.enroll(invitation.device.id, invitation.invitation, secret); await devices.approve(pending.id, pending.fingerprint, true);
  const origin = `https://127.0.0.1:${await port()}`; const app = await buildDeviceGateway(store, TOKEN, { origin, cert: TEST_TLS_CERT, key: TEST_TLS_KEY }); await app.listen({ host: '127.0.0.1', port: Number(new URL(origin).port) });
  const find = store.reports.find.bind(store.reports);
  try {
    let revoked = false; store.reports.find = ((...args: Parameters<typeof find>) => { const cursor = find(...args); const toArray = cursor.toArray.bind(cursor); cursor.toArray = async () => { const result = await toArray(); await devices.revoke(pending.id, true); revoked = true; return result; }; return cursor; }) as typeof find;
    const response = await raw(origin, '/device/v1/reports', { authorization: `Device ${pending.id}.${secret}` }); assert.equal(response.status, 401); assert.equal(revoked, true);
    store.reports.find = find;
    let limited = false; for (let i = 0; i < 121; i++) { const result = await raw(origin, '/device/v1/session'); if (result.status === 429) { limited = true; break; } assert.equal(result.status, 401); }
    assert.equal(limited, true);
  } finally { store.reports.find = find; await app.close(); await store.close(); }
});
test('developer client CLI saves private credentials before consuming invitation, refuses overwrite and reads only after PC approval', { timeout: 30000 }, async () => {
  const store = await testStore(); const p = await store.createProfile(profileInput(), NOW); const devices = new DevicePairings(store, TOKEN); const invitation = await devices.invite(p._id, 'CLI rehearsal', true);
  const directory = await mkdtemp(path.join(tmpdir(), 'job-monitor-device-cli-')); const origin = `https://127.0.0.1:${await port()}`;
  const app = await buildDeviceGateway(store, TOKEN, { origin, cert: TEST_TLS_CERT, key: TEST_TLS_KEY }); await app.listen({ host: '127.0.0.1', port: Number(new URL(origin).port) });
  const invoke = (...args: string[]): Promise<{ code: number | null; output: string }> => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.resolve('scripts/device-client.mjs'), ...args], { shell: false, windowsHide: true, env: { ...process.env, JOB_MONITOR_TOKEN: undefined }, stdio: ['ignore', 'pipe', 'pipe'] }); let output = '';
    child.stdout.on('data', chunk => { output += chunk.toString(); }); child.stderr.on('data', chunk => { output += chunk.toString(); }); child.on('error', reject); child.on('close', code => resolve({ code, output }));
  });
  try {
    const certFile = path.join(directory, 'server.pem'); const requestFile = path.join(directory, 'request.json'); const credentialFile = path.join(directory, 'device.json');
    await writePrivateBackupFile(certFile, TEST_TLS_CERT); await writePrivateBackupFile(requestFile, Buffer.from(JSON.stringify({ origin, certificateFile: certFile, fingerprint: deviceCertificate(TEST_TLS_CERT, origin).fingerprint, id: invitation.device.id, invitation: invitation.invitation, confirmed: true })));
    const enrolled = await invoke('enroll', '--request', requestFile, '--credential', credentialFile); assert.equal(enrolled.code, 0, enrolled.output);
    const saved = await readFile(credentialFile); const config = JSON.parse(saved.toString()); assert.equal(enrolled.output.includes(config.secret), false); assert.equal(enrolled.output.includes(invitation.invitation), false);
    const denied = await invoke('session', '--credential', credentialFile); assert.equal(denied.code, 1);
    const overwrite = await invoke('enroll', '--request', requestFile, '--credential', credentialFile); assert.equal(overwrite.code, 1); assert.deepEqual(await readFile(credentialFile), saved);
    const before = await devices.rows.findOne({ _id: invitation.device.id }); assert.ok(before?.fingerprint); assert.equal(before.state, 'pending'); await devices.approve(invitation.device.id, before.fingerprint, true);
    const session = await invoke('session', '--credential', credentialFile); assert.equal(session.code, 0); assert.equal(JSON.parse(session.output).profileId, p._id);
    const reports = await invoke('reports', '--credential', credentialFile); assert.equal(reports.code, 0); assert.deepEqual(JSON.parse(reports.output).reports, []);
    await devices.revoke(invitation.device.id, true); const revoked = await invoke('session', '--credential', credentialFile); assert.equal(revoked.code, 1);
    for (const result of [enrolled, denied, overwrite, session, reports, revoked]) { assert.equal(result.output.includes(config.secret), false); assert.equal(result.output.includes(TOKEN), false); assert.equal(result.output.includes(invitation.invitation), false); }
  } finally { await app.close(); await store.close(); await rm(directory, { recursive: true, force: true }); }
});