import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { BSON, type Document } from 'mongodb';
import { ConflictError, InputError } from '../../domain/src/index.js';
import type { Store } from './index.js';
import { unseal, type Sealed } from '../../talent/src/index.js';

// Explicit inventory: additions require deliberate recovery-policy review, not
// silently omitting data or restoring unknown future collections.
export const BACKUP_COLLECTIONS = [
  'profiles', 'fixtures', 'runs', 'reports', 'reportItems', 'observations', 'baselines', 'outbox', 'deliveries', 'discoveryStates', 'sourceHealth', 'healthAlerts',
  'resumes', 'applicationProfiles', 'analysisCache', 'semanticChunks', 'researchProjects', 'researchCandidates', 'researchCache', 'researchLimits',
  'employerPilots', 'employerPilotLocks', 'inventoryRuns', 'inventoryFrontier', 'inventoryJobs', 'inventoryReports', 'inventoryReportItems'
] as const;
export type BackupCollection = typeof BACKUP_COLLECTIONS[number];
export const BACKUP_MAX_BYTES = 128 * 1024 * 1024;
export const BACKUP_MAX_DOCUMENTS = 200_000;
const magic = Buffer.from('JMONB001');
const headerBytes = magic.length + 12;
const tagBytes = 16;
const names = new Set<string>(BACKUP_COLLECTIONS);
// Pairing authorization is deliberately not portable. Restored servers require
// fresh enrollment and exact owner approval; backup v1 inventory is unchanged.
const ephemeralCollections = ['devicePairings'];
interface Backup {
  format: 'job-monitor-backup-v1'; createdAt: string; sourceDatabase: string;
  ownerTokenDigest: string; collections: Record<BackupCollection, Document[]>;
}
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
function validToken(token: string) { if (typeof token !== 'string' || token.length < 32 || token.length > 4096) throw new InputError('The original owner token is required for recovery.'); }
function validKey(key: Buffer) { if (!Buffer.isBuffer(key) || key.length !== 32) throw new InputError('Use a separately stored 32-byte backup key file.'); }
function validateBackup(value: unknown): Backup {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('Invalid backup document.');
  const backup = value as Backup;
  if (backup.format !== 'job-monitor-backup-v1' || !['job_monitor', 'job_monitor_tests'].includes(backup.sourceDatabase)
    || typeof backup.createdAt !== 'string' || !Number.isFinite(Date.parse(backup.createdAt)) || typeof backup.ownerTokenDigest !== 'string' || !/^[a-f0-9]{64}$/.test(backup.ownerTokenDigest)
    || !backup.collections || typeof backup.collections !== 'object' || Array.isArray(backup.collections)
    || Object.keys(backup.collections).length !== names.size || Object.keys(backup.collections).some(name => !names.has(name))) throw new InputError('Unsupported backup schema or collection inventory.');
  let count = 0;
  for (const name of BACKUP_COLLECTIONS) {
    const rows = backup.collections[name]; if (!Array.isArray(rows)) throw new InputError('Invalid backup collection.');
    count += rows.length; if (count > BACKUP_MAX_DOCUMENTS) throw new InputError('Backup document limit exceeded.');
    const ids = new Set<string>();
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || !Object.hasOwn(row, '_id')) throw new InputError('Backup records require explicit IDs.');
      const id = BSON.EJSON.stringify(row._id, { relaxed: false });
      if (ids.has(id)) throw new InputError('Duplicate backup record ID.'); ids.add(id);
    }
  }
  return backup;
}
function assertPersonalDataReadable(backup: Backup, token: string) {
  const read = (value: Sealed, context: string) => {
    // Canonical EJSON keeps BSON integers as wrapper objects until stored/read
    // by MongoDB. Normalize only the seal version, never archive numeric data.
    if (!value || Number(value.version) !== 1) throw new InputError('Unsupported personal-data encryption version.');
    unseal({ ...value, version: 1 }, token, context);
  };
  try {
    for (const row of backup.collections.resumes) {
      if (typeof row._id !== 'string') throw new Error(); read(row.value, row._id);
      for (const revision of row.history ?? []) read(revision.value, `${row._id}:revision:${revision.id}`);
    }
    for (const row of backup.collections.applicationProfiles) {
      if (typeof row._id !== 'string') throw new Error(); read(row.value, `${row._id}:application-contact-v1`);
    }
  } catch { throw new InputError('Personal data is unreadable with this owner token. Restore the original token before backup/recovery; no ciphertext is replaced.'); }
}
export function decodeBackup(bytes: Buffer, key: Buffer): Backup {
  validKey(key);
  if (bytes.length <= headerBytes + tagBytes || bytes.length > BACKUP_MAX_BYTES + headerBytes + tagBytes || !bytes.subarray(0, magic.length).equals(magic)) throw new InputError('Unsupported, oversized or truncated backup.');
  let plaintext: Buffer | undefined;
  try {
    const header = bytes.subarray(0, headerBytes); const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(magic.length), { authTagLength: tagBytes });
    decipher.setAAD(header); decipher.setAuthTag(bytes.subarray(-tagBytes));
    plaintext = Buffer.concat([decipher.update(bytes.subarray(headerBytes, -tagBytes)), decipher.final()]);
    return validateBackup(BSON.EJSON.parse(plaintext.toString('utf8'), { relaxed: false }));
  } catch { throw new InputError('Backup authentication/schema check failed. No database changes were made.'); }
  finally { plaintext?.fill(0); }
}
export function inspectBackup(bytes: Buffer, key: Buffer) {
  const backup = decodeBackup(bytes, key);
  return { format: backup.format, createdAt: backup.createdAt, sourceDatabase: backup.sourceDatabase, bytes: bytes.length, sha256: digest(bytes),
    counts: Object.fromEntries(BACKUP_COLLECTIONS.map(name => [name, backup.collections[name].length])),
    recoveryPolicy: 'Empty target only. Original owner token required. Schedules disabled, active runs cancelled, inventory/research paused, unsent notification intents failed; no employer requests or automatic pilot rerun.' };
}
async function checkCollections(store: Store) {
  for (const item of await store.db.listCollections({}, { nameOnly: true }).toArray()) {
    if (!names.has(item.name) && !ephemeralCollections.includes(item.name)) throw new ConflictError('Unknown database collection; update the backup inventory before proceeding.');
  }
}
export async function createBackup(store: Store, key: Buffer, ownerToken: string, now = new Date().toISOString()): Promise<Buffer> {
  validKey(key); validToken(ownerToken);
  if (!['job_monitor', 'job_monitor_tests'].includes(store.db.databaseName)) throw new InputError('Unsupported backup database.');
  await store.ready(); await checkCollections(store);
  const collections = {} as Backup['collections']; let totalBytes = 0; let totalDocuments = 0; const started = Date.now();
  // One session snapshot, not one independent read per collection. A snapshot
  // expiry or unsupported server fails the whole backup; no partial fallback.
  const session = store.client.startSession({ snapshot: true });
  try {
    for (const name of BACKUP_COLLECTIONS) {
      const rows: Document[] = []; const cursor = store.db.collection(name).find({}, { session, maxTimeMS: 30_000 }).sort({ _id: 1 }).batchSize(250);
      try {
        for await (const row of cursor) {
          totalBytes += Buffer.byteLength(BSON.EJSON.stringify(row, { relaxed: false })); totalDocuments++;
          if (totalBytes > BACKUP_MAX_BYTES - 65536 || totalDocuments > BACKUP_MAX_DOCUMENTS || Date.now() - started > 120_000) throw new InputError('Backup exceeded its size, record or time limit; no partial archive published.');
          rows.push(row);
        }
      } finally { await cursor.close(); }
      collections[name] = rows;
    }
  } finally { await session.endSession(); }
  const backup: Backup = { format: 'job-monitor-backup-v1', createdAt: now, sourceDatabase: store.db.databaseName, ownerTokenDigest: digest(ownerToken), collections };
  validateBackup(backup); assertPersonalDataReadable(backup, ownerToken);
  const plaintext = Buffer.from(BSON.EJSON.stringify(backup, { relaxed: false }));
  try {
    if (plaintext.length > BACKUP_MAX_BYTES) throw new InputError('Backup byte limit exceeded.');
    const header = Buffer.concat([magic, randomBytes(12)]); const cipher = createCipheriv('aes-256-gcm', key, header.subarray(magic.length), { authTagLength: tagBytes }); cipher.setAAD(header);
    return Buffer.concat([header, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  } finally { plaintext.fill(0); }
}

function nextRecoveryRevision(value: unknown): number {
  // Strict EJSON decode retains BSON Int32/Long wrappers, not JS primitives.
  const numeric = value === undefined ? 0 : typeof value === 'number' || value instanceof BSON.Int32 || value instanceof BSON.Long || value instanceof BSON.Double ? Number(value) : NaN;
  if (!Number.isSafeInteger(numeric) || numeric < 0 || numeric >= Number.MAX_SAFE_INTEGER) throw new InputError('Invalid delivery recovery revision in backup; restore aborted.');
  return numeric + 1;
}
function recoveryRow(name: BackupCollection, input: Document, now: string): Document {
  const row = { ...input };
  if (name === 'profiles') { row.schedule = { ...row.schedule, enabled: false }; row.nextRunAt = null; delete row.inventoryReportFence; }
  if (name === 'runs' && row.active) { row.active = false; row.status = 'cancelled'; row.error = 'Interrupted run cancelled during explicit backup recovery.'; }
  if (name === 'runs' || name === 'outbox' || name === 'researchProjects' || name === 'inventoryRuns') { row.leaseToken = null; row.leaseUntil = null; }
  if (name === 'outbox') {
    row.recoveryRevision = nextRecoveryRevision(row.recoveryRevision);
    if (row.status !== 'sent') { row.status = 'failed'; row.attempts = 5; }
  }
  if (name === 'researchProjects' && row.status !== 'cancelled') row.status = 'paused';
  if (name === 'inventoryRuns' && row.status !== 'cancelled') { row.status = 'paused'; row.updatedAt = now; }
  if (name === 'inventoryReports') {
    // Local delivery files are not included; preserve report contents, not stale
    // file/receipt claims. A later worker may regenerate local JSONL only.
    row.delivery = 'pending'; row.deliveryToken = null; row.deliveryUntil = null; row.deliveryAttempts = 0;
    row.deliveryRecoveryRevision = nextRecoveryRevision(row.deliveryRecoveryRevision);
    for (const field of ['file', 'browserReceiptAt', 'deliveryRetryAt', 'deliveryError']) delete row[field];
  }
  if (name === 'employerPilots' && row.status === 'running') { row.status = 'failed'; row.finishedAt = now; row.label = 'Interrupted pilot recovered as failed; no automatic replay or renewed request budget.'; }
  return row;
}
export async function restoreBackup(store: Store, bytes: Buffer, key: Buffer, ownerToken: string, confirmedEmptyOfflineTarget: boolean, now = new Date().toISOString()) {
  if (confirmedEmptyOfflineTarget !== true) throw new InputError('Stop all server/worker processes and explicitly confirm the empty offline target.');
  validToken(ownerToken); const backup = decodeBackup(bytes, key);
  if (backup.ownerTokenDigest !== digest(ownerToken)) throw new InputError('Restore requires the original owner token; encrypted resumes and contacts must remain readable.');
  assertPersonalDataReadable(backup, ownerToken);
  if (!['job_monitor', 'job_monitor_tests'].includes(store.db.databaseName)) throw new InputError('Unsupported restore database.');
  await checkCollections(store); const session = store.client.startSession(); const started = Date.now(); let restoredDocuments = 0;
  try {
    session.startTransaction({ readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, maxCommitTimeMS: 10_000 });
    for (const name of [...BACKUP_COLLECTIONS, ...ephemeralCollections]) {
      if (await store.db.collection(name).findOne({}, { session, projection: { _id: 1 }, maxTimeMS: 5000 })) throw new ConflictError('Restore target is not empty. Existing records were not overwritten.');
    }
    for (const name of BACKUP_COLLECTIONS) {
      const rows = backup.collections[name];
      for (let start = 0; start < rows.length; start += 250) {
        if (Date.now() - started > 45_000) throw new InputError('Restore deadline exceeded; transaction aborted. Use an offline database-native recovery for larger datasets.');
        const batch = rows.slice(start, start + 250).map(row => recoveryRow(name, row, now));
        await store.db.collection(name).insertMany(batch, { session, ordered: true }); restoredDocuments += batch.length;
      }
    }
    await session.commitTransaction();
    return { restoredDocuments, targetDatabase: store.db.databaseName, schedulesEnabled: false, employerRequestsPerformed: 0, sourceCreatedAt: backup.createdAt };
  } catch (error) { if (session.inTransaction()) await session.abortTransaction(); throw error; }
  finally { await session.endSession(); }
}