// Standalone synthetic-only native spike tests, not product/security acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, unlink, link, symlink, rmdir, rm, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
if (process.platform !== 'win32' || globalThis[Symbol.for('job-monitor-isolated-network-denied')] !== true) throw new Error('Windows/network-denial preload required.');
const exe = resolve('.local/checkpoint-062/probe.exe');
const command = (action, root, fault) => {
  const r = spawnSync(exe, [action, root, ...(fault ? [fault] : [])], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  assert.equal(r.status, 0, r.stderr); const output = JSON.parse(r.stdout.trim());
  assert.deepEqual(Object.keys(output).sort(), ['decrypts', 'mockRevokes', 'reason', 'status']); return output;
};
async function fixture(t) {
  const outer = await mkdtemp(join(tmpdir(), 'job-monitor-native-spike-')); const root = join(outer, 'store');
  // Delete only this harness-created fixture. Every created link is explicitly
  // removed by its test before fixture cleanup; no unknown production artifacts.
  t.after(() => rm(outer, { recursive: true, force: true }));
  assert.equal(command('init', root).status, 'committed'); return { outer, root, state: join(root, 'state.bin') };
}
function allowEveryone(path) {
  const r = spawnSync(join(process.env.SystemRoot, 'System32/icacls.exe'), [path, '/grant', '*S-1-1-0:(R)'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(r.status, 0, r.stderr);
}
async function held(action, root, expected) {
  const child = spawn(exe, [action, root], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const closed = new Promise(resolve => child.once('close', resolve));
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Native barrier readiness timed out')), 10000);
      child.stdout.once('data', data => { clearTimeout(timer); try { assert.equal(JSON.parse(String(data)).status, expected); resolve(); } catch (e) { reject(e); } });
      child.once('error', error => { clearTimeout(timer); reject(error); });
    });
  } catch (e) { child.kill(); await closed; throw e; }
  return async () => { child.kill(); await closed; };
}
test('private native-created objects use DPAPI and survive another process read', async t => {
  const f = await fixture(t); const bytes = await readFile(f.state);
  assert.ok(!bytes.includes(Buffer.from('synthetic-state')));
  assert.deepEqual(command('read', f.root), { status: 'ready', reason: 'generation-0', decrypts: 1, mockRevokes: 0 });
  assert.deepEqual((await readdir(f.root)).sort(), ['lock.bin', 'state.bin']);
});
test('handle-relative replacement commits once and refuses stale generation', async t => {
  const f = await fixture(t);
  const committed = command('commit', f.root); assert.equal(committed.status, 'committed', JSON.stringify(committed));
  assert.equal(command('read', f.root).reason, 'generation-1');
  assert.equal(command('commit', f.root).reason, 'stale-generation');
  assert.deepEqual((await readdir(f.root)).sort(), ['lock.bin', 'state.bin']);
});
test('failed pre-replacement leaves pending evidence and restart refuses before decryption', async t => {
  const f = await fixture(t); const before = await readFile(f.state);
  assert.equal(command('commit', f.root, 'before-replace').status, 'recovery-required');
  assert.deepEqual(await readFile(f.state), before);
  const result = command('read', f.root); assert.equal(result.reason, 'recovery-required'); assert.equal(result.decrypts, 0);
  assert.deepEqual((await readdir(f.root)).sort(), ['lock.bin', 'pending.bin', 'state.bin']);
});
for (const fault of ['after-fence', 'cleanup']) {
  test(`disconnect ${fault} retains stale credentials but blocks fresh process before decrypt`, async t => {
    const f = await fixture(t); const before = await readFile(f.state);
    const disconnected = command('disconnect', f.root, fault);
    assert.equal(disconnected.status, 'recovery-required'); assert.equal(disconnected.mockRevokes, fault === 'cleanup' ? 1 : 0);
    assert.deepEqual(await readFile(f.state), before);
    const fresh = command('read', f.root); assert.equal(fresh.reason, 'disconnect-intent'); assert.equal(fresh.decrypts, 0);
    assert.equal(command('commit', f.root).reason, 'disconnect-intent');
  });
}
for (const target of ['root', 'state.bin', 'lock.bin']) {
  test(`Everyone-readable ${target} is refused before decrypt without repairing bytes`, async t => {
    const f = await fixture(t); const before = await readFile(f.state);
    allowEveryone(target === 'root' ? f.root : join(f.root, target));
    const output = command('read', f.root);
    assert.equal(output.status, 'blocked'); assert.equal(output.reason, 'acl-refused'); assert.equal(output.decrypts, 0);
    assert.deepEqual(await readFile(f.state), before);
  });
}
test('hardlinked ciphertext is refused before decrypt and both aliases are preserved', async t => {
  const f = await fixture(t); const alias = join(f.outer, 'alias.bin');
  await link(f.state, alias);
  try { const output = command('read', f.root); assert.equal(output.reason, 'hardlink-refused'); assert.equal(output.decrypts, 0); }
  finally { await unlink(alias); }
});
test('root junction is rejected without traversing it for state', async t => {
  const f = await fixture(t); const alias = join(f.outer, 'junction'); await symlink(f.root, alias, 'junction');
  try { const output = command('read', alias); assert.equal(output.reason, 'reparse-refused'); assert.equal(output.decrypts, 0); }
  finally { await rmdir(alias); }
});
test('leaf directory junction is refused before decrypt', async t => {
  const f = await fixture(t); await unlink(f.state); await symlink(f.outer, f.state, 'junction');
  try { const output = command('read', f.root); assert.equal(output.status, 'blocked'); assert.equal(output.decrypts, 0); }
  finally { await rmdir(f.state); }
});
test('real process lock blocks a competing process before decrypt and releases on termination', async t => {
  const f = await fixture(t);
  const stop = await held('hold', f.root, 'locked');
  try {
    const output = command('read', f.root); assert.equal(output.reason, 'lock-or-sharing-refused'); assert.equal(output.decrypts, 0);
  } finally { await stop(); }
  assert.equal(command('read', f.root).status, 'ready');
});
test('pinned root refuses deterministic rename while native transaction lock is held', async t => {
  const f = await fixture(t); const stop = await held('hold', f.root, 'locked');
  try { await assert.rejects(rename(f.root, join(f.outer, 'replacement')), e => ['EPERM', 'EACCES', 'EBUSY'].includes(e.code)); }
  finally { await stop(); }
  assert.equal(command('read', f.root).status, 'ready');
});
for (const [action, barrier, reason] of [['hold-fence', 'fenced', 'disconnect-intent'], ['hold-pending', 'pending', 'recovery-required']]) {
  test(`terminate real process after ${barrier} flush; fresh process refuses before decrypt`, async t => {
    const f = await fixture(t); const before = await readFile(f.state);
    const stop = await held(action, f.root, barrier); await stop();
    const fresh = command('read', f.root); assert.equal(fresh.reason, reason); assert.equal(fresh.decrypts, 0);
    assert.deepEqual(await readFile(f.state), before);
    const disconnected = command('disconnect', f.root, 'after-fence');
    assert.equal(disconnected.mockRevokes, 0); assert.equal(command('read', f.root).reason, 'disconnect-intent');
  });
}
test('pending rotation prevents mock revocation of obsolete state while durable fence persists', async t => {
  const f = await fixture(t); command('commit', f.root, 'before-replace');
  const outcome = command('disconnect', f.root);
  assert.equal(outcome.status, 'recovery-required'); assert.equal(outcome.mockRevokes, 0);
  assert.equal(command('read', f.root).reason, 'disconnect-intent');
});
test('corrupt DPAPI preserves bytes and emits fixed error without plaintext fallback', async t => {
  const f = await fixture(t); const corrupt = Buffer.from('synthetic-corrupt-marker'); await writeFile(f.state, corrupt);
  const output = command('read', f.root); assert.equal(output.reason, 'decrypt-failed');
  assert.deepEqual(await readFile(f.state), corrupt); assert.ok(!JSON.stringify(output).includes('synthetic-corrupt-marker'));
});
test('oversized file stops before decryption and remains intact', async t => {
  const f = await fixture(t); const large = Buffer.alloc(8193, 42); await writeFile(f.state, large);
  const output = command('read', f.root); assert.equal(output.reason, 'size-refused'); assert.equal(output.decrypts, 0);
  assert.deepEqual(await readFile(f.state), large);
});
test('unsafe disconnect fence prevents mock revocation and is not repaired', async t => {
  const f = await fixture(t); command('disconnect', f.root, 'after-fence');
  const fence = join(f.root, 'fence.bin'); const before = await readFile(fence); allowEveryone(fence);
  const output = command('disconnect', f.root); assert.equal(output.reason, 'acl-refused'); assert.equal(output.mockRevokes, 0);
  assert.deepEqual(await readFile(fence), before);
});
test('contending disconnect persists fence before failing credential-lock acquisition', async t => {
  const f = await fixture(t); const stop = await held('hold', f.root, 'locked');
  try {
    const output = command('disconnect', f.root);
    assert.equal(output.reason, 'lock-or-sharing-refused'); assert.equal(output.mockRevokes, 0);
    assert.equal((await readFile(join(f.root, 'fence.bin'))).toString(), 'fence');
  } finally { await stop(); }
  const fresh = command('read', f.root); assert.equal(fresh.reason, 'disconnect-intent'); assert.equal(fresh.decrypts, 0);
});
test('disconnect fence while pending writer is paused survives writer termination', async t => {
  const f = await fixture(t); const before = await readFile(f.state); const stop = await held('hold-pending', f.root, 'pending');
  try {
    const output = command('disconnect', f.root); assert.equal(output.mockRevokes, 0);
    assert.equal(output.reason, 'lock-or-sharing-refused');
  } finally { await stop(); }
  assert.deepEqual(await readFile(f.state), before);
  assert.equal(command('read', f.root).reason, 'disconnect-intent');
  assert.equal(command('disconnect', f.root).mockRevokes, 0);
});
test('paused native writer resumes after competing disconnect but cannot replace stale state', async t => {
  const f = await fixture(t); const before = await readFile(f.state);
  const child = spawn(exe, ['pause-commit', f.root], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let output = ''; child.stdout.on('data', data => { output += String(data); });
  const closed = new Promise(resolve => child.once('close', resolve));
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Native writer barrier timed out')), 10000);
      child.stdout.once('data', data => { clearTimeout(timer); try { assert.equal(JSON.parse(String(data)).status, 'pending'); resolve(); } catch (e) { reject(e); } });
      child.once('error', e => { clearTimeout(timer); reject(e); });
    });
    const disconnected = command('disconnect', f.root);
    assert.equal(disconnected.reason, 'lock-or-sharing-refused'); assert.equal(disconnected.mockRevokes, 0);
    child.stdin.end('1');
    assert.equal(await closed, 0);
    const result = JSON.parse(output.trim().split(/\r?\n/).at(-1));
    assert.equal(result.reason, 'disconnect-intent'); assert.equal(result.status, 'blocked');
  } finally { child.kill(); await closed; }
  assert.deepEqual(await readFile(f.state), before);
  assert.equal(command('read', f.root).reason, 'disconnect-intent');
});
test('ancestor junction bootstrap is refused before decryption, preserving state', async t => {
  const f = await fixture(t); const alias = join(f.outer, 'ancestor-alias');
  const before = await readFile(f.state);
  await symlink(f.outer, alias, 'junction');
  try {
    const output = command('read', join(alias, 'store'));
    assert.equal(output.status, 'blocked'); assert.equal(output.decrypts, 0);
    assert.deepEqual(await readFile(f.state), before);
  } finally { await rmdir(alias); }
});
test('ancestor delete-child grant refuses reads and provisioning without ACL repair', async t => {
  const f = await fixture(t); const before = await readFile(f.state);
  const result = spawnSync(join(process.env.SystemRoot, 'System32/icacls.exe'), [f.outer, '/grant', '*S-1-1-0:(DC)'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  const read = command('read', f.root); assert.equal(read.reason, 'ancestor-acl-refused'); assert.equal(read.decrypts, 0);
  const created = command('init', join(f.outer, 'uncreated')); assert.equal(created.reason, 'ancestor-acl-refused');
  assert.deepEqual(await readFile(f.state), before); assert.ok(!(await readdir(f.outer)).includes('uncreated'));
});
test('noncanonical path components are refused before creating or decrypting state', async t => {
  const f = await fixture(t);
  for (const suffix of ['\\..\\store', '\\.', ':stream', '.', ' ', '\\']) {
    const result = command('read', `${f.root}${suffix}`); assert.equal(result.status, 'blocked'); assert.equal(result.decrypts, 0);
  }
  assert.equal(command('read', f.root).status, 'ready');
});
test('all ancestor handles remain pinned during a transaction', async t => {
  const f = await fixture(t); const stop = await held('hold', f.root, 'locked');
  try { await assert.rejects(rename(f.outer, `${f.outer}-moved`), error => ['EPERM', 'EACCES', 'EBUSY'].includes(error.code)); }
  finally { await stop(); }
});
for (const [principal, rights] of [['S-1-5-32-545', 'WDAC'], ['S-1-5-11', 'WO'], ['S-1-1-0', 'WA']]) {
  test(`ancestor unsafe ${principal}/${rights} is refused without changing state`, async t => {
    const f = await fixture(t); const before = await readFile(f.state);
    const result = spawnSync(join(process.env.SystemRoot, 'System32/icacls.exe'), [f.outer, '/grant', `*${principal}:(${rights})`], { encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
    const output = command('read', f.root); assert.equal(output.reason, 'ancestor-acl-refused'); assert.equal(output.decrypts, 0);
    assert.deepEqual(await readFile(f.state), before);
  });
}
test('ancestor sibling-creation grant alone does not grant protected-child access', async t => {
  const f = await fixture(t);
  const result = spawnSync(join(process.env.SystemRoot, 'System32/icacls.exe'), [f.outer, '/grant', '*S-1-1-0:(WD)'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(command('read', f.root).status, 'ready');
});