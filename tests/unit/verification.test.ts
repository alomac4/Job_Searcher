import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { sourceInventory, sourceRevision, assertUnchangedSource, verificationLogs } = await import(pathToFileURL(path.resolve('scripts/lib/verification.mjs')).href);

async function retainedRun() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'job-monitor-retained-run-')));
  const directory = path.join(root, '.local', 'verification-2026-11-02T00-00-00-000Z-1'); await mkdir(directory, { recursive: true });
  const verification = { success: true, sourceUnchanged: true, revision: 'a'.repeat(64), evidenceDirectory: path.relative(root, directory),
    checks: ['typecheck', 'build', 'web-typecheck', 'web-build', 'unit', 'integration', 'system', 'production-audit'].map(name => ({ name, exitCode: 0 })) };
  await writeFile(path.join(directory, 'verification.json'), JSON.stringify(verification));
  for (const { name } of verification.checks) {
    await writeFile(path.join(directory, `verify-${name}.log`), `current ${name}`);
    await writeFile(path.join(root, '.local', `verify-${name}.log`), `stale ${name}`);
  }
  return { root, directory, verification };
}

test('evidence reads the selected retained run even when legacy logs and the moving pointer disagree', async () => {
  const { root, verification } = await retainedRun();
  try {
    await writeFile(path.join(root, '.local', 'verification.json'), JSON.stringify({ success: false, revision: 'newer pointer' }));
    const logs = await verificationLogs(root, verification); assert.equal(logs.size, 8);
    for (const { name } of verification.checks) assert.equal(logs.get(`verify-${name}.log`).toString(), `current ${name}`);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('evidence refuses missing retained logs without falling back to stale legacy logs', async () => {
  const { root, directory, verification } = await retainedRun();
  try {
    await rm(path.join(directory, 'verify-unit.log'));
    await assert.rejects(verificationLogs(root, verification));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('evidence refuses mismatched manifests, unsupported paths and linked run directories', async () => {
  const { root, directory, verification } = await retainedRun();
  try {
    await assert.rejects(verificationLogs(root, { ...verification, revision: 'b'.repeat(64) }));
    for (const evidenceDirectory of [undefined, '.local', '../verification-2026-11-02T00-00-00-000Z-1', '.local/verify-unit.log']) {
      await assert.rejects(verificationLogs(root, { ...verification, evidenceDirectory }));
    }
    const linked = path.join(root, '.local', 'verification-2026-11-02T00-00-00-000Z-2');
    await symlink(directory, linked, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(verificationLogs(root, { ...verification, evidenceDirectory: linked }));
    await rm(path.join(directory, 'verify-unit.log')); await mkdir(path.join(directory, 'verify-unit.log'));
    await assert.rejects(verificationLogs(root, verification));
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('verification inventories stable public source and fences additions, deletions and edits during a run', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'job-monitor-verification-'));
  try {
    await writeFile(path.join(root, 'source.ts'), 'export {};');
    const before = await sourceInventory(root); assert.equal(before.length, 1);
    assert.match(sourceRevision(before), /^[a-f0-9]{64}$/); assertUnchangedSource(before, await sourceInventory(root));
    for (const name of ['.local', 'dist', 'node_modules', '.git']) { await mkdir(path.join(root, name)); await writeFile(path.join(root, name, 'excluded.txt'), 'changing local state'); }
    await writeFile(path.join(root, '.env'), 'synthetic private configuration'); assertUnchangedSource(before, await sourceInventory(root));
    await writeFile(path.join(root, 'added.ts'), 'new source'); assert.throws(() => assertUnchangedSource(before, [...before, { path: 'added.ts', sha256: 'a'.repeat(64) }]), /changed/);
    const added = await sourceInventory(root); assert.throws(() => assertUnchangedSource(before, added), /changed/);
    await rm(path.join(root, 'added.ts')); await writeFile(path.join(root, 'source.ts'), 'edited source');
    assert.throws(() => assertUnchangedSource(before, [{ ...before[0], sha256: 'b'.repeat(64) }]), /changed/);
    const edited = await sourceInventory(root); assert.throws(() => assertUnchangedSource(before, edited), /changed/);
    await rm(path.join(root, 'source.ts')); assert.throws(() => assertUnchangedSource(before, []), /changed/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('verification refuses linked source trees and keeps existing historical logs outside its fresh output directory', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'job-monitor-verification-link-'));
  const target = await mkdtemp(path.join(tmpdir(), 'job-monitor-verification-target-'));
  try {
    await symlink(target, path.join(root, 'source'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(sourceInventory(root), /linked source/);
    const script = await readFile(path.resolve('scripts/verify.mjs'), 'utf8');
    assert.match(script, /path\.join\(evidenceDirectory, `verify-\$\{name\}\.log`\)/);
    assert.doesNotMatch(script, /writeFile\(`\.local\/verify-/);
  } finally { await rm(root, { recursive: true, force: true }); await rm(target, { recursive: true, force: true }); }
});
