import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, readdir, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { WindowsCredentialEncryption } from '../dist/packages/talent/src/windows-credentials.js';
if (globalThis[Symbol.for('job-monitor-isolated-network-denied')] !== true) throw new Error('Required network-denial preload missing; refusing SDK execution.');
const root = resolve('.local/chatgpt-057-sdk/sign-in-with-chatgpt-devkit-0a36fefeb913055c8c7a1a29b63d82b96b2e841a');
const { ConnectionStore } = await import(pathToFileURL(join(root, 'packages/local/dist/storage.js')));
const { createChatGPT } = await import(pathToFileURL(join(root, 'packages/local/dist/index.js')));
if (process.platform !== 'win32') throw new Error('Windows-only acceptance probe; do not report skipped as passed.');
const provider = new WindowsCredentialEncryption();
const overrideProvider = changes => ({ id: provider.id, isAvailable: () => provider.isAvailable(), encrypt: value => provider.encrypt(value), decrypt: value => provider.decrypt(value), ...changes });
const read = store => store.withLock(() => store.read());
const write = (store, value) => store.withLock(() => store.write(value));
const code = expected => error => error.code === expected;
function state() { return { version: 2, activeProfileId: 'synthetic-profile', pendingRegistrations: [], profiles: [{ version: 1, id: 'synthetic-profile', label: 'Synthetic only', clientId: 'synthetic-client', subject: 'synthetic-subject', status: 'connected', scopes: ['openid', 'chatgpt.tokens.use.direct'], savedAt: '2026-10-25T00:00:00Z', credentials: { accessToken: 'synthetic-access-only', refreshToken: 'synthetic-refresh-only', expiresAt: Date.now() + 3600000 } }] }; }
function powershell(script) {
  return execFileSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 10000, windowsHide: true });
}
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'job-monitor-sdk-synthetic-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  // Establish a private test root. This is test scaffolding, not a production ACL adapter.
  const escaped = directory.replaceAll("'", "''");
  powershell(`$ErrorActionPreference='Stop';$p='${escaped}';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);$rule=New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow');$acl.AddAccessRule($rule);Set-Acl -LiteralPath $p -AclObject $acl`);
  return { directory, filename: join(directory, 'chatgpt-auth.json'), store: new ConnectionStore(directory, provider) };
}
test('actual SDK stores DPAPI synthetic state and round-trips without plaintext or host identity', async t => {
  const { store, filename, directory } = await fixture(t); const saved = state();
  await write(store, saved); const raw = await readFile(filename, 'utf8');
  assert.equal(raw.includes('synthetic-access-only'), false); assert.equal(raw.includes('synthetic-refresh-only'), false);
  assert.equal(JSON.parse(raw).provider, provider.id); assert.deepEqual(await read(store), saved);
  assert.deepEqual(await readdir(directory), ['chatgpt-auth.json']);
});
test('actual SDK preserves existing bytes across DPAPI corruption, provider mismatch, unavailable/encrypt failures and oversized state', async t => {
  const { store, directory, filename } = await fixture(t); await write(store, state()); const original = await readFile(filename, 'utf8');
  const bad = JSON.parse(original); bad.ciphertext = Buffer.alloc(100, 42).toString('base64');
  await writeFile(filename, JSON.stringify(bad)); await assert.rejects(read(store), code('storage_decryption_failed')); assert.equal(await readFile(filename, 'utf8'), JSON.stringify(bad));
  await writeFile(filename, original);
  const mismatch = new ConnectionStore(directory, overrideProvider({ id: 'wrong', isAvailable: () => true }));
  await assert.rejects(read(mismatch), code('storage_provider_mismatch'));
  const unavailable = new ConnectionStore(directory, overrideProvider({ isAvailable: () => false }));
  await assert.rejects(write(unavailable, state()), code('storage_encryption_unavailable'));
  const failed = new ConnectionStore(directory, overrideProvider({ isAvailable: () => true, encrypt: () => { throw new Error('synthetic-private-error'); } }));
  await assert.rejects(write(failed, state()), error => error.code === 'storage_encryption_failed' && !error.message.includes('synthetic-private-error'));
  const oversized = state(); oversized.profiles[0].credentials.accessToken = 'x'.repeat(66000); await assert.rejects(write(store, oversized), code('storage_encryption_failed'));
  assert.equal(await readFile(filename, 'utf8'), original); assert.deepEqual(await readdir(directory), ['chatgpt-auth.json']);
});
test('actual SDK lock requirement and cancelled contention preserve saved bytes', async t => {
  const { store, directory, filename } = await fixture(t); await write(store, state()); const original = await readFile(filename, 'utf8');
  await assert.rejects(store.read(), code('storage_lock_lost')); await assert.rejects(store.write(state()), code('storage_lock_lost'));
  const second = new ConnectionStore(directory, provider);
  await store.withLock(async () => { await assert.rejects(second.withLock(() => second.write(state()), AbortSignal.timeout(150)), code('cancelled')); });
  assert.equal(await readFile(filename, 'utf8'), original);
});
test('actual SDK failed revocation clears synthetic tokens but retains registration; never reports remote success', async t => {
  const { store, directory, filename } = await fixture(t); await write(store, state());
  const client = createChatGPT({ appName: 'Job Monitor synthetic test', appId: 'job-monitor-synthetic', redirectPort: 0, storageDir: directory, credentialEncryption: provider, sendHostId: false, openBrowser: () => assert.fail('No sign-in authorized') });
  await assert.rejects(client.disconnect(), code('revocation_failed'));
  const saved = await read(store); assert.equal(saved.profiles[0].credentials, undefined); assert.equal(saved.profiles[0].status, 'disconnected'); assert.equal(saved.profiles[0].clientId, 'synthetic-client');
  assert.equal((await client.getSession()).sharing, false); assert.equal((await readFile(filename, 'utf8')).includes('synthetic-access-only'), false);
});
test('KNOWN WINDOWS BLOCKER: upstream accepts a directory and credential file readable by Everyone', async t => {
  const { store, filename, directory } = await fixture(t); await write(store, state());
  execFileSync(join(process.env.SystemRoot, 'System32/icacls.exe'), [directory, '/grant', '*S-1-1-0:(OI)(CI)RX'], { timeout: 10000, windowsHide: true });
  assert.equal(powershell(`$a=Get-Acl -LiteralPath '${filename.replaceAll("'", "''")}';[bool]($a.Access | Where-Object {$_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -eq 'S-1-1-0'})`).trim(), 'True');
  assert.equal((await read(store)).profiles[0].credentials.accessToken, 'synthetic-access-only');
});
test('KNOWN WINDOWS BLOCKER: upstream follows a junction in the storage path ancestors', async t => {
  const { directory } = await fixture(t);
  const parent = await mkdtemp(join(tmpdir(), 'job-monitor-sdk-junction-')); const junction = join(parent, 'link');
  t.after(async () => { await rm(junction, { force: true, recursive: true }); await rm(parent, { force: true, recursive: true }); });
  await symlink(directory, junction, 'junction'); await mkdir(join(directory, 'nested'));
  await write(new ConnectionStore(join(directory, 'nested'), provider), state());
  const throughJunction = new ConnectionStore(join(junction, 'nested'), provider);
  assert.equal((await read(throughJunction)).profiles[0].credentials.accessToken, 'synthetic-access-only');
});