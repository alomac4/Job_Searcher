import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { deviceCertificate, deviceListenHost, deviceOrigin, deviceTlsIdentity } from '../../packages/domain/src/device-transport.js';
import { DeviceClient } from '../../packages/storage/src/device-client.js';
import { deviceFingerprint, deviceSecret } from '../../packages/storage/src/device-pairings.js';
import { TEST_TLS_CERT, TEST_TLS_KEY } from '../device-tls-fixture.js';
test('device origin and interface require exact HTTPS canonical origin and explicit private IPv4', () => {
  for (const value of ['http://localhost:8443', 'https://user:secret@localhost:8443', 'https://localhost:8443/', 'https://localhost:8443/path', 'https://localhost:8443?x=1', 'https://localhost:8443#x', 'https://LOCALHOST:8443', 'https://localhost:443']) assert.throws(() => deviceOrigin(value));
  assert.equal(deviceOrigin('https://localhost:8443').host, 'localhost:8443');
  for (const value of ['0.0.0.0', '::', '::1', '8.8.8.8', '172.32.1.1', '192.169.1.1', 'localhost', '127.1']) assert.throws(() => deviceListenHost(value));
  for (const value of ['127.0.0.1', '10.1.2.3', '192.168.1.2', '172.16.0.1', '172.31.255.1']) assert.equal(deviceListenHost(value), value);
});
test('TLS identity enforces matching host, validity, matching private key and complete certificate pin', () => {
  const now = Date.parse('2027-01-01T00:00:00Z'); const origin = 'https://127.0.0.1:8443'; const identity = deviceTlsIdentity(TEST_TLS_CERT, TEST_TLS_KEY, origin, now);
  assert.match(identity.fingerprint, /^[a-f0-9]{64}$/);
  assert.throws(() => deviceCertificate(TEST_TLS_CERT, 'https://wrong.example:8443', now));
  assert.throws(() => deviceCertificate(TEST_TLS_CERT, origin, 0)); assert.throws(() => deviceCertificate(TEST_TLS_CERT, origin, Date.parse('2040-01-01')));
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => deviceTlsIdentity(TEST_TLS_CERT, key, origin, now));
  assert.throws(() => new DeviceClient({ origin, certificate: TEST_TLS_CERT.toString(), fingerprint: '0'.repeat(64) }));
});
test('device secrets are generated independently with strict canonical base64url and case-sensitive fingerprints', () => {
  const one = deviceSecret(); const two = deviceSecret(); assert.notEqual(one, two); assert.equal(one.length, 43); assert.notEqual(deviceFingerprint(one), deviceFingerprint(two));
  for (const value of ['', 'a'.repeat(32), 'a'.repeat(44), '+'.repeat(43), '_'.repeat(43)]) assert.throws(() => deviceFingerprint(value));
  assert.notEqual(deviceFingerprint('A'.repeat(43)), deviceFingerprint('a'.repeat(42) + 'A'));
});