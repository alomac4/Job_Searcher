// Developer-only probes of the unmodified pinned SDK. Never imported by the app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { WindowsCredentialEncryption } from '../dist/packages/talent/src/windows-credentials.js';

if (globalThis[Symbol.for('job-monitor-isolated-network-denied')] !== true) throw new Error('Required network-denial preload missing; refusing SDK execution.');
if (process.platform !== 'win32') throw new Error('Windows-only probes; skipped is not passed.');
const root = resolve('.local/chatgpt-057-sdk/sign-in-with-chatgpt-devkit-0a36fefeb913055c8c7a1a29b63d82b96b2e841a');
const { createChatGPT } = await import(pathToFileURL(join(root, 'packages/local/dist/index.js')));
const { ConnectionStore } = await import(pathToFileURL(join(root, 'packages/local/dist/storage.js')));
const { exportJWK, generateKeyPair, SignJWT } = await import(pathToFileURL(join(root, 'node_modules/jose/dist/webapi/index.js')));
const issuer = 'https://auth.openai.com';
const clientId = 'job-monitor-synthetic-client';
const subject = 'job-monitor-synthetic-subject';
const oldRefresh = 'synthetic-old-refresh';
const nextRefresh = 'synthetic-next-refresh';
const nextAccess = 'synthetic-next-access';
const provider = new WindowsCredentialEncryption();
const code = expected => error => error?.code === expected && !error.message.includes('synthetic-private');
const read = store => store.withLock(() => store.read());
const write = (store, value) => store.withLock(() => store.write(value));
const encryption = changes => ({ id: provider.id, isAvailable: () => provider.isAvailable(), encrypt: value => provider.encrypt(value), decrypt: value => provider.decrypt(value), ...changes });
const client = (directory, credentialEncryption = provider) => createChatGPT({ appName: 'Job Monitor synthetic lifecycle probes', appId: 'job-monitor-synthetic', redirectPort: 0,
  storageDir: directory, credentialEncryption, sendHostId: false, openBrowser: () => assert.fail('No sign-in authorized') });
const state = () => ({ version: 2, activeProfileId: 'synthetic-profile', pendingRegistrations: [], profiles: [{ version: 1, id: 'synthetic-profile', label: 'Synthetic only',
  clientId, subject, status: 'connected', scopes: ['openid', 'offline_access', 'chatgpt.tokens.use.direct'], savedAt: new Date().toISOString(),
  credentials: { accessToken: 'synthetic-old-access', refreshToken: oldRefresh, expiresAt: Date.now() + 30000 } }] });
const token = extra => Response.json({ access_token: nextAccess, refresh_token: nextRefresh, token_type: 'Bearer', expires_in: 3600, ...extra });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

async function fixture(t, credentialEncryption = provider) {
  const directory = await mkdtemp(join(tmpdir(), 'job-monitor-sdk-lifecycle-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // Private synthetic test root only; not a secure production provisioning seam.
  const escaped = directory.replaceAll("'", "''");
  const script = `$ErrorActionPreference='Stop';$p='${escaped}';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);$rule=New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow');$acl.AddAccessRule($rule);Set-Acl -LiteralPath $p -AclObject $acl`;
  execFileSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { timeout: 10000, windowsHide: true, stdio: 'pipe' });
  const store = new ConnectionStore(directory, credentialEncryption);
  await write(store, state());
  return { directory, filename: join(directory, 'chatgpt-auth.json'), store, app: client(directory, credentialEncryption) };
}

function mockFetch(handlers = {}) {
  const calls = { token: 0, keys: 0, models: 0, revoke: 0 };
  const fetch = async (input, options = {}) => {
    const url = String(input);
    assert.equal(options.redirect, 'error');
    if (url === `${issuer}/.well-known/openid-configuration`) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`, revocation_endpoint: `${issuer}/revoke` });
    if (url === `${issuer}/token`) {
      calls.token++; assert.equal(options.method, 'POST'); assert.equal(options.body.get('grant_type'), 'refresh_token');
      assert.equal(options.body.get('client_id'), clientId); assert.equal(options.body.get('resource'), 'https://api.openai.com/v1');
      assert.equal(options.body.get('refresh_token'), oldRefresh);
      return handlers.token ? handlers.token(options) : token();
    }
    if (url === `${issuer}/keys`) { calls.keys++; return handlers.keys ? handlers.keys(options) : assert.fail('Unexpected identity key request'); }
    if (url === 'https://api.openai.com/v1/models') {
      calls.models++; assert.equal(options.headers.authorization, `Bearer ${nextAccess}`);
      return handlers.models ? handlers.models(options) : Response.json({ models: [] });
    }
    if (url === `${issuer}/revoke`) {
      calls.revoke++; assert.equal(options.method, 'POST'); assert.equal(options.body.get('client_id'), clientId);
      assert.equal(options.body.get('token_type_hint'), 'refresh_token');
      return handlers.revoke ? handlers.revoke(options) : new Response(null, { status: 200 });
    }
    assert.fail('Unexpected mocked network route');
  };
  return { calls, fetch };
}
function mock(t, handlers) { const result = mockFetch(handlers); t.mock.method(globalThis, 'fetch', result.fetch); return result.calls; }
async function assertClean(directory) { assert.deepEqual(await readdir(directory), ['chatgpt-auth.json']); }

// Child receives only a fresh synthetic directory path, never tokens/keys in argv/env.
if (process.argv[2] === '--synthetic-catalog-child') {
  const directory = process.argv[3];
  assert.ok(directory && directory.startsWith(join(tmpdir(), 'job-monitor-sdk-lifecycle-')));
  const result = mockFetch(); globalThis.fetch = result.fetch;
  await client(directory).listModels();
  console.log(JSON.stringify(result.calls));
  process.exit(0);
}

test('synthetic lifecycle harness requires denial of unmocked fetch and real sockets', async () => {
  assert.throws(() => globalThis.fetch('https://example.invalid'), /Network disabled/);
  const { Socket } = await import('node:net'); const socket = new Socket();
  try { assert.throws(() => socket.connect(443, '127.0.0.1'), /Network disabled/); } finally { socket.destroy(); }
});

test('two real processes serialize one refresh and both use only the saved successor', { timeout: 60000 }, async t => {
  const { directory, store } = await fixture(t);
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const run = () => promisify(execFile)(process.execPath, ['--import', pathToFileURL(resolve('scripts/chatgpt-isolated-network-guard.mjs')).href, fileURLToPath(import.meta.url), '--synthetic-catalog-child', directory],
    { cwd: process.cwd(), env, timeout: 45000, windowsHide: true, maxBuffer: 65536 });
  const results = await Promise.allSettled([run(), run()]);
  const counts = results.map(result => { assert.equal(result.status, 'fulfilled'); assert.equal(result.value.stderr, ''); return JSON.parse(result.value.stdout); });
  assert.equal(counts.reduce((sum, c) => sum + c.token, 0), 1); assert.equal(counts.reduce((sum, c) => sum + c.models, 0), 2);
  assert.equal((await read(store)).profiles[0].credentials.refreshToken, nextRefresh); await assertClean(directory);
});

test('failed verified-refresh commit preserves pending rotation and a new client recovers without another refresh', { timeout: 60000 }, async t => {
  let failFinal = true;
  const controlled = encryption({ encrypt: value => {
    const profile = JSON.parse(value).profiles[0];
    if (failFinal && profile.credentials?.refreshToken === nextRefresh && !profile.pendingRefresh) throw new Error('synthetic-private-commit-failure');
    return provider.encrypt(value);
  } });
  const { directory, filename, store, app } = await fixture(t, controlled);
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwks = { keys: [{ ...await exportJWK(publicKey), kid: 'synthetic-lifecycle', alg: 'RS256', use: 'sig' }] };
  const idToken = await new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid: 'synthetic-lifecycle' }).setIssuer(issuer).setAudience(clientId).setSubject(subject).setIssuedAt().setExpirationTime('1h').sign(privateKey);
  const calls = mock(t, { token: () => token({ id_token: idToken }), keys: async () => {
    const envelope = JSON.parse(await readFile(filename, 'utf8'));
    const saved = JSON.parse(await provider.decrypt(Buffer.from(envelope.ciphertext, 'base64')));
    assert.equal(saved.profiles[0].pendingRefresh.credentials.refreshToken, nextRefresh);
    assert.equal(saved.profiles[0].credentials.refreshToken, oldRefresh);
    return Response.json(jwks);
  } });
  await assert.rejects(app.listModels(), code('storage_encryption_failed'));
  const pending = (await read(store)).profiles[0]; assert.equal(pending.pendingRefresh.credentials.refreshToken, nextRefresh); assert.equal(calls.models, 0);
  failFinal = false;
  await client(directory).listModels();
  const recovered = (await read(store)).profiles[0]; assert.equal(recovered.pendingRefresh, undefined); assert.equal(recovered.credentials.refreshToken, nextRefresh);
  assert.equal(calls.token, 1); assert.equal(calls.models, 1); await assertClean(directory);
});

test('refresh scope downgrade persists without plan use or consent escalation', { timeout: 30000 }, async t => {
  const { app, store } = await fixture(t); const calls = mock(t, { token: () => token({ scope: 'openid offline_access' }) });
  await assert.rejects(app.listModels(), code('sharing_not_enabled'));
  assert.equal((await app.getSession()).sharing, false); assert.deepEqual((await read(store)).profiles[0].scopes, ['openid', 'offline_access']);
  assert.equal(calls.token, 1); assert.equal(calls.models, 0); assert.equal(calls.revoke, 0);
});

for (const terminal of [false, true]) test(`${terminal ? 'terminal' : 'temporary'} refresh failure has no retry/fallback and ${terminal ? 'removes unusable tokens' : 'preserves saved bytes'}`, { timeout: 30000 }, async t => {
  const { app, store, filename } = await fixture(t); const original = await readFile(filename, 'utf8');
  const calls = mock(t, { token: () => Response.json({ error: terminal ? 'invalid_grant' : 'temporarily_unavailable' }, { status: terminal ? 400 : 503 }) });
  await assert.rejects(app.listModels(), code(terminal ? 'invalid_grant' : 'temporarily_unavailable'));
  const profile = (await read(store)).profiles[0];
  if (terminal) { assert.equal(profile.status, 'reauth_required'); assert.equal(profile.credentials, undefined); assert.equal(profile.clientId, clientId); }
  else assert.equal(await readFile(filename, 'utf8'), original);
  assert.equal(calls.token, 1); assert.equal(calls.models, 0); assert.equal(calls.revoke, 0);
});

test('unavailable encryption stops before provider traffic and preserves credentials', { timeout: 30000 }, async t => {
  const { directory, filename } = await fixture(t); const original = await readFile(filename, 'utf8'); const calls = mock(t);
  const app = client(directory, encryption({ isAvailable: () => false, decrypt: () => assert.fail('Must not decrypt') }));
  await assert.rejects(app.listModels(), code('storage_encryption_unavailable'));
  assert.deepEqual(calls, { token: 0, keys: 0, models: 0, revoke: 0 }); assert.equal(await readFile(filename, 'utf8'), original);
});

for (const status of [200, 400, 503, 'timeout']) test(`mock revocation ${status}: bounded attempts, separate remote outcome, durable local disconnect`, { timeout: 30000 }, async t => {
  const { app, store, directory } = await fixture(t);
  const calls = mock(t, { revoke: options => {
    assert.equal(options.body.get('token'), oldRefresh);
    if (status === 'timeout') throw new DOMException('synthetic-private-timeout', 'TimeoutError');
    return new Response(null, { status });
  } });
  if (status === 200) await app.disconnect(); else await assert.rejects(app.disconnect(), code('revocation_failed'));
  const profile = (await read(store)).profiles[0];
  assert.equal(profile.status, 'disconnected'); assert.equal(profile.credentials, undefined); assert.equal(profile.pendingRefresh, undefined); assert.equal(profile.clientId, clientId);
  assert.equal(calls.revoke, status === 503 || status === 'timeout' ? 2 : 1); assert.equal(calls.models, 0); assert.equal(calls.token, 0);
  const restarted = client(directory); assert.equal((await restarted.getSession()).sharing, false);
  await assert.rejects(restarted.listModels(), code('sign_in_required')); await assertClean(directory);
});

test('disconnect during refresh fences new work, persists rotation and revokes only successor without late model use', { timeout: 45000 }, async t => {
  const { app, store, directory } = await fixture(t); const entered = deferred(); const release = deferred();
  const calls = mock(t, { token: async () => { entered.resolve(); await release.promise; return token(); },
    revoke: options => { assert.equal(options.body.get('token'), nextRefresh); return new Response(null, { status: 200 }); } });
  t.after(() => release.resolve());
  const request = assert.rejects(app.listModels(), code('cancelled'));
  await entered.promise;
  const disconnected = app.disconnect();
  const refused = assert.rejects(app.listModels(), code('connection_busy'));
  release.resolve(); await Promise.all([request, disconnected, refused]);
  assert.equal((await read(store)).profiles[0].credentials, undefined); assert.equal((await client(directory).getSession()).sharing, false);
  assert.equal(calls.token, 1); assert.equal(calls.revoke, 1); assert.equal(calls.models, 0); await assertClean(directory);
});

test('disconnect cancels in-flight inference without accepting partial output or resurrecting credentials', { timeout: 30000 }, async t => {
  const { app, store, directory } = await fixture(t);
  const saved = await read(store); saved.profiles[0].credentials = { accessToken: nextAccess, refreshToken: nextRefresh, expiresAt: Date.now() + 3600000 };
  await write(store, saved); const entered = deferred(); let aborted = false;
  t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    if (String(input) === 'https://api.openai.com/v1/responses') {
      entered.resolve();
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"synthetic partial"}\n\n'));
        options.signal.addEventListener('abort', () => { aborted = true; controller.error(new DOMException('synthetic-private-abort', 'AbortError')); }, { once: true });
      } }), { headers: { 'content-type': 'text/event-stream' } });
    }
    return routes.fetch(input, options);
  });
  const routes = mockFetch({ revoke: options => { assert.equal(options.body.get('token'), nextRefresh); return new Response(null, { status: 200 }); } });
  const request = assert.rejects(app.streamResponse({ model: 'synthetic-model', input: [{ role: 'user', content: 'Synthetic only' }] }), code('cancelled'));
  await entered.promise; await app.disconnect(); await request;
  assert.equal(aborted, true); assert.equal(routes.calls.revoke, 1); assert.equal(routes.calls.token, 0);
  assert.equal((await client(directory).getSession()).sharing, false); assert.equal((await read(store)).profiles[0].credentials, undefined);
});

test('KNOWN LIFECYCLE BLOCKER: remote revoke success plus failed local commit leaves saved sharing active after restart', { timeout: 30000 }, async t => {
  let denied = false;
  const controlled = encryption({ encrypt: value => { if (denied) throw new Error('synthetic-private-storage-denied'); return provider.encrypt(value); } });
  const { app, directory, filename } = await fixture(t, controlled); const original = await readFile(filename, 'utf8');
  const calls = mock(t, { revoke: () => { denied = true; return new Response(null, { status: 200 }); } });
  await assert.rejects(app.disconnect(), code('storage_encryption_failed'));
  assert.equal(calls.revoke, 1); assert.equal(await readFile(filename, 'utf8'), original);
  // This is an unacceptable state reproduction, not a security acceptance pass.
  assert.equal((await client(directory).getSession()).sharing, true); await assertClean(directory);
});