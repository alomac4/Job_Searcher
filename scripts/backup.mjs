import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store } from '../dist/packages/storage/src/index.js';
import { createBackup, inspectBackup, restoreBackup } from '../dist/packages/storage/src/backup.js';
import { readRecoveryFile, writePrivateBackupFile } from '../dist/packages/storage/src/backup-files.js';

// Local CLI only: no API filesystem endpoint, automatic worker, shell command,
// credential output, cloud destination or production restore on task resumption.
const root = fileURLToPath(new URL('../', import.meta.url)); process.chdir(root);
const help = `Encrypted offline backup/recovery (build first).
node --env-file=.env scripts/backup.mjs keygen --key ABSOLUTE_NEW_KEY_FILE
node --env-file=.env scripts/backup.mjs create --key ABSOLUTE_KEY_FILE --file ABSOLUTE_NEW_ARCHIVE --confirm-offline
node scripts/backup.mjs inspect --key ABSOLUTE_KEY_FILE --file ABSOLUTE_ARCHIVE
node --env-file=.env scripts/backup.mjs restore --key ABSOLUTE_KEY_FILE --file ABSOLUTE_ARCHIVE --target job_monitor --confirm-empty-offline-target
Stop server/worker first. Restore never overwrites records and requires the original JOB_MONITOR_TOKEN.
Use --target job_monitor_tests only with TEST_MONGO_URI for a synthetic rehearsal. Key, original owner token and archive must be retained separately.`;
let store; let key;
try {
  const [operation, ...args] = process.argv.slice(2);
  if (!operation || operation === '--help') { console.log(help); }
  else {
    if (!['keygen', 'create', 'inspect', 'restore'].includes(operation)) throw new Error('Unknown recovery command. Use --help.');
    const values = new Map();
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]; if (!['--key', '--file', '--target', '--confirm-offline', '--confirm-empty-offline-target'].includes(arg) || values.has(arg)) throw new Error('Unknown/duplicate recovery option.');
      if (arg.startsWith('--confirm-')) values.set(arg, true);
      else { const value = args[++i]; if (!value || value.startsWith('--')) throw new Error('Recovery option value required.'); values.set(arg, value); }
    }
    const allowed = operation === 'keygen' ? ['--key'] : operation === 'inspect' ? ['--key', '--file'] : operation === 'create' ? ['--key', '--file', '--target', '--confirm-offline'] : ['--key', '--file', '--target', '--confirm-empty-offline-target'];
    if ([...values.keys()].some(option => !allowed.includes(option))) throw new Error('Option is not valid for this recovery command.');
    const keyPath = values.get('--key'); if (typeof keyPath !== 'string' || !path.isAbsolute(keyPath)) throw new Error('An absolute --key file path is required.');
    if (operation === 'keygen') {
      key = randomBytes(32); await writePrivateBackupFile(keyPath, key); console.log('Private backup key file created; retain separately from archives and the original owner token. Key contents were not printed.');
    } else {
      const filename = values.get('--file'); if (typeof filename !== 'string' || !path.isAbsolute(filename) || path.resolve(filename).toLowerCase() === path.resolve(keyPath).toLowerCase()) throw new Error('Use distinct absolute archive and key paths.');
      key = await readRecoveryFile(keyPath, true);
      if (operation === 'inspect') console.log(JSON.stringify(inspectBackup(await readRecoveryFile(filename), key), null, 2));
      else {
        const target = values.get('--target') ?? 'job_monitor';
        if (!['job_monitor', 'job_monitor_tests'].includes(target)) throw new Error('Unsupported recovery target.');
        if (operation === 'create' && values.get('--confirm-offline') !== true || operation === 'restore' && values.get('--confirm-empty-offline-target') !== true) throw new Error('Explicit offline/empty-target confirmation is required. Stop all server and worker processes first.');
        const uri = target === 'job_monitor_tests' ? process.env.TEST_MONGO_URI : process.env.MONGO_URI; const token = process.env.JOB_MONITOR_TOKEN;
        if (!uri || !token || token.length < 32) throw new Error('Local database and original owner-token configuration required.');
        // Decode and authenticate before connecting to or creating target indexes.
        const archive = operation === 'restore' ? await readRecoveryFile(filename) : undefined;
        if (archive) inspectBackup(archive, key);
        store = await Store.connect(uri, target);
        if (operation === 'create') {
          const bytes = await createBackup(store, key, token); inspectBackup(bytes, key); await writePrivateBackupFile(filename, bytes);
          console.log(JSON.stringify({ created: true, ...inspectBackup(bytes, key) }, null, 2));
        } else console.log(JSON.stringify(await restoreBackup(store, archive, key, token, true), null, 2));
      }
    }
  }
} catch {
  // File, database and crypto errors can contain credential paths or documents.
  console.error('Recovery command failed; no existing archive/key is overwritten. Check absolute paths, key/original owner token, offline confirmation, empty target and documented limits. No sensitive error payload logged.'); process.exitCode = 1;
} finally { key?.fill(0); await store?.close(); }