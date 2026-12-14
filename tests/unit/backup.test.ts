import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BSON } from 'mongodb';
import { BACKUP_COLLECTIONS, decodeBackup, inspectBackup } from '../../packages/storage/src/backup.js';
import { readRecoveryFile, writePrivateBackupFile } from '../../packages/storage/src/backup-files.js';

function archive(key: Buffer, change: (value: Record<string, unknown>) => void = () => {}) {
  const collections = Object.fromEntries(BACKUP_COLLECTIONS.map(name => [name, [] as unknown[]]));
  collections.profiles!.push({ _id: 'synthetic', binary: new BSON.Binary(Buffer.from('synthetic binary')), updated: new Date('2026-10-25T00:00:00.000Z') });
  const value = { format: 'job-monitor-backup-v1', createdAt: '2026-10-25T00:00:00.000Z', sourceDatabase: 'job_monitor_tests', ownerTokenDigest: 'a'.repeat(64), collections }; change(value);
  const header = Buffer.concat([Buffer.from('JMONB001'), randomBytes(12)]); const cipher = createCipheriv('aes-256-gcm', key, header.subarray(8)); cipher.setAAD(header);
  return Buffer.concat([header, cipher.update(BSON.EJSON.stringify(value, { relaxed: false })), cipher.final(), cipher.getAuthTag()]);
}
test('backup authenticates ciphertext/header and preserves BSON dates/binary without disclosing rows in inspection', () => {
  const key = randomBytes(32); const bytes = archive(key); const decoded = decodeBackup(bytes, key);
  assert.ok(decoded.collections.profiles[0]!.updated instanceof Date); assert.ok(decoded.collections.profiles[0]!.binary instanceof BSON.Binary);
  const inspection = inspectBackup(bytes, key); assert.equal(inspection.counts.profiles, 1); assert.equal(inspection.bytes, bytes.length);
  assert.equal(JSON.stringify(inspection).includes('synthetic binary'), false); assert.equal(bytes.includes(Buffer.from('synthetic binary')), false);
  assert.throws(() => decodeBackup(bytes, randomBytes(32)), /authentication/);
  for (const index of [0, 8, 25, bytes.length - 1]) { const changed = Buffer.from(bytes); changed[index] = changed[index]! ^ 1; assert.throws(() => decodeBackup(changed, key)); }
  assert.throws(() => decodeBackup(bytes.subarray(0, -1), key)); assert.throws(() => decodeBackup(bytes, Buffer.alloc(31)));
});
test('backup rejects authenticated but unknown schemas, collections, duplicate IDs and missing record identities', () => {
  const key = randomBytes(32);
  for (const change of [
    (value: Record<string, unknown>) => { value.format = 'future'; },
    (value: Record<string, unknown>) => { value.collections = {}; },
    (value: Record<string, unknown>) => { value.sourceDatabase = 'admin'; },
    (value: Record<string, unknown>) => { (value.collections as Record<string, unknown>).unexpected = []; },
    (value: Record<string, unknown>) => { (value.collections as Record<string, unknown>).profiles = [{ _id: 'same' }, { _id: 'same' }]; },
    (value: Record<string, unknown>) => { (value.collections as Record<string, unknown>).profiles = [{ secret: 'no ID' }]; }
  ]) assert.throws(() => decodeBackup(archive(key, change), key));
});
test('recovery files publish complete private bytes, refuse existing destinations and clean temporary files', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'job-monitor-private-backup-'));
  try {
    const file = path.join(directory, 'backup.jmb'); const key = path.join(directory, 'backup.key'); const bytes = randomBytes(1024);
    await writePrivateBackupFile(file, bytes); assert.deepEqual(await readRecoveryFile(file), bytes);
    await assert.rejects(writePrivateBackupFile(file, Buffer.from('must not overwrite'))); assert.deepEqual(await readFile(file), bytes);
    await writePrivateBackupFile(key, randomBytes(32)); assert.equal((await readRecoveryFile(key, true)).length, 32);
    await assert.rejects(readRecoveryFile(file, true)); await assert.rejects(writePrivateBackupFile('relative.jmb', bytes));
    assert.deepEqual((await readdir(directory)).sort(), ['backup.jmb', 'backup.key']);
  } finally { await rm(directory, { recursive: true, force: true }); }
});