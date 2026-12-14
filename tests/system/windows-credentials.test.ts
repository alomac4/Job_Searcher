import test from 'node:test';
import assert from 'node:assert/strict';
import { WindowsCredentialEncryption } from '../../packages/talent/src/windows-credentials.js';
test('Windows CurrentUser DPAPI protects synthetic bytes, rejects corruption and never uses a plaintext fallback', { timeout: 30000 }, async () => {
  const provider = new WindowsCredentialEncryption(); const input = 'Synthetic subscription credential only — not a real account token.';
  if (process.platform !== 'win32') { assert.equal(await provider.isAvailable(), false); await assert.rejects(provider.encrypt(input)); return; }
  assert.equal(await provider.isAvailable(), true); const sealed = await provider.encrypt(input); assert.notDeepEqual(sealed, Buffer.from(input)); assert.equal(Buffer.from(sealed).includes(input), false);
  assert.equal(await new WindowsCredentialEncryption().decrypt(sealed), input); assert.notDeepEqual(await provider.encrypt(input), sealed);
  const tampered = Buffer.from(sealed); tampered[Math.floor(tampered.length / 2)]! ^= 1; await assert.rejects(provider.decrypt(tampered)); await assert.rejects(provider.decrypt(Buffer.from('not-dpapi')));
  await assert.rejects(provider.encrypt('')); await assert.rejects(provider.encrypt('x'.repeat(65537))); await assert.rejects(provider.encrypt('\ud800'));
  const boundary = 'x'.repeat(65536); assert.equal(await provider.decrypt(await provider.encrypt(boundary)), boundary);
});