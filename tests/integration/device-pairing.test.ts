import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DevicePairings, deviceFingerprint, deviceSecret } from '../../packages/storage/src/device-pairings.js';
import { createBackup, decodeBackup, restoreBackup, BACKUP_COLLECTIONS } from '../../packages/storage/src/backup.js';
import { buildApp } from '../../apps/server/src/app.js';
import { NOW, TOKEN, profileInput, testStore } from '../helpers.js';
const headers = { host: '127.0.0.1:3000', authorization: `Bearer ${TOKEN}` };
test('pairing invitation is one-use, explicit full-fingerprint approval is required and stored credentials are hashed', async () => {
  const store = await testStore(); let now = Date.now(); const devices = new DevicePairings(store, TOKEN, () => now);
  try {
    const p = await store.createProfile(profileInput(), NOW); const invitation = await devices.invite(p._id, 'Synthetic phone', true); const secret = deviceSecret();
    const pending = await devices.enroll(invitation.device.id, invitation.invitation, secret); assert.equal(pending.fingerprint, deviceFingerprint(secret));
    await assert.rejects(devices.authenticate(pending.id, secret)); await assert.rejects(devices.enroll(pending.id, invitation.invitation, deviceSecret()), /consumed/);
    await assert.rejects(devices.approve(pending.id, '0'.repeat(64), true), /mismatched/); await assert.rejects(devices.approve(pending.id, pending.fingerprint, false));
    await devices.approve(pending.id, pending.fingerprint, true); assert.equal((await devices.authenticate(pending.id, secret)).profileId, p._id);
    await assert.rejects(devices.authenticate(pending.id, deviceSecret())); await assert.rejects(new DevicePairings(store, `${TOKEN}-rotated`, () => now).authenticate(pending.id, secret));
    const stored = JSON.stringify(await devices.rows.findOne({ _id: pending.id })); assert.equal(stored.includes(secret), false); assert.equal(stored.includes(invitation.invitation), false); assert.equal(stored.includes(TOKEN), false);
    assert.equal(JSON.stringify(await devices.list(p._id)).includes('credentialHash'), false);
    now += 30 * 86400000; await assert.rejects(devices.authenticate(pending.id, secret));
    const fresh = await devices.invite(p._id, 'Revoke test', true); const freshSecret = deviceSecret(); const enrollment = await devices.enroll(fresh.device.id, fresh.invitation, freshSecret); await devices.approve(enrollment.id, enrollment.fingerprint, true);
    await devices.revoke(enrollment.id, true); await assert.rejects(devices.authenticate(enrollment.id, freshSecret)); await assert.rejects(devices.approve(enrollment.id, enrollment.fingerprint, true));
  } finally { await store.close(); }
});
test('expired and competing enrollments fail closed; no schedule, worker or profile modification is performed', async () => {
  const store = await testStore(); let now = Date.now(); const devices = new DevicePairings(store, TOKEN, () => now);
  try {
    const p = await store.createProfile(profileInput(), NOW); const invitation = await devices.invite(p._id, 'Concurrent', true);
    const results = await Promise.allSettled([deviceSecret(), deviceSecret()].map(secret => devices.enroll(invitation.device.id, invitation.invitation, secret)));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    const accepted = results.find(result => result.status === 'fulfilled'); assert.ok(accepted?.status === 'fulfilled'); now += 300000;
    await assert.rejects(devices.approve(invitation.device.id, accepted.value.fingerprint, true), /expired/);
    const expired = await devices.invite(p._id, 'Expired', true); now += 300000; await assert.rejects(devices.enroll(expired.device.id, expired.invitation, deviceSecret()), /expired/);
    assert.deepEqual(await store.profile(p._id), p); assert.equal(await store.runs.countDocuments(), 0);
  } finally { await store.close(); }
});
test('owner pairing API retains exact token/Host/origin boundary and rejects extras, malformed approval or hidden credential disclosure', async () => {
  const store = await testStore(); const app = await buildApp(store, TOKEN, () => NOW);
  try {
    const p = await store.createProfile(profileInput(), NOW); const url = `/api/v1/profiles/${p._id}/devices`; const payload = { name: 'Synthetic tablet', confirmed: true };
    for (const h of [{ host: headers.host }, { ...headers, host: '192.168.1.2:3000' }, { ...headers, origin: 'https://attacker.example' }, { ...headers, authorization: `Bearer ${TOKEN.toUpperCase()}` }]) {
      assert.ok([401, 403].includes((await app.inject({ method: 'POST', url, headers: h, payload })).statusCode));
    }
    for (const bad of [{ ...payload, confirmed: false }, { ...payload, secret: 'bad' }, { ...payload, name: '' }]) assert.equal((await app.inject({ method: 'POST', url, headers, payload: bad })).statusCode, 400);
    const created = await app.inject({ method: 'POST', url, headers, payload }); assert.equal(created.statusCode, 200); const invitation = created.json();
    const listed = await app.inject({ url, headers }); assert.equal(listed.statusCode, 200); assert.equal(listed.body.includes(invitation.invitation), false); assert.equal(listed.body.includes('invitationHash'), false);
    assert.equal((await app.inject({ method: 'POST', url: `/api/v1/devices/${invitation.device.id}/approve`, headers, payload: { fingerprint: '0'.repeat(64), confirmed: true } })).statusCode, 409);
    assert.equal((await app.inject({ method: 'POST', url: `/api/v1/devices/${invitation.device.id}/revoke`, headers, payload: { confirmed: true } })).statusCode, 200);
  } finally { await app.close(); await store.close(); }
});
test('backup omits all device invitations/credentials and restoration refuses targets with live or revoked pairing records', async () => {
  const store = await testStore(); const key = randomBytes(32);
  try {
    const p = await store.createProfile(profileInput(), NOW); const devices = new DevicePairings(store, TOKEN); const invite = await devices.invite(p._id, 'Not portable', true); const secret = deviceSecret(); const pending = await devices.enroll(invite.device.id, invite.invitation, secret); await devices.approve(pending.id, pending.fingerprint, true);
    const bytes = await createBackup(store, key, TOKEN, NOW); const backup = decodeBackup(bytes, key); assert.equal(Object.hasOwn(backup.collections, 'devicePairings'), false);
    const content = JSON.stringify(backup); assert.equal(content.includes(pending.fingerprint), false); assert.equal(content.includes(secret), false);
    for (const name of BACKUP_COLLECTIONS) await store.db.collection(name).deleteMany({});
    await assert.rejects(restoreBackup(store, bytes, key, TOKEN, true), /not empty/); await devices.revoke(pending.id, true); await assert.rejects(restoreBackup(store, bytes, key, TOKEN, true), /not empty/);
    await devices.rows.deleteMany({}); await restoreBackup(store, bytes, key, TOKEN, true); await assert.rejects(devices.authenticate(pending.id, secret)); assert.equal(await devices.rows.countDocuments(), 0);
  } finally { await store.close(); }
});