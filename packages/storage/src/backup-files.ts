import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, link, lstat, open, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { InputError } from '../../domain/src/index.js';
import { BACKUP_MAX_BYTES } from './backup.js';

const execute = promisify(execFile);
async function protect(filename: string) {
  if (process.platform !== 'win32') { await chmod(filename, 0o600); return; }
  const account = await execute('whoami', [], { timeout: 5000, windowsHide: true });
  await execute('icacls', [filename, '/inheritance:r', '/grant:r', `${account.stdout.trim()}:(F)`], { timeout: 5000, windowsHide: true });
}
// Publish only a complete, read-back-verified file; link is atomic and refuses
// existing destinations. No plaintext or key is written before private ACLs.
export async function writePrivateBackupFile(filename: string, bytes: Buffer) {
  if (!path.isAbsolute(filename)) throw new InputError('Use an absolute recovery file path.');
  const temporary = path.join(path.dirname(filename), `.job-monitor-${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx', 0o600);
  try {
    await protect(temporary); await file.writeFile(bytes); await file.sync();
    if (!(await readFile(temporary)).equals(bytes)) throw new InputError('Recovery file read-back verification failed.');
    await file.close(); await link(temporary, filename);
  } finally { await file.close().catch(() => {}); await rm(temporary, { force: true }); }
}
export async function readRecoveryFile(filename: string, key = false, maxBytes = BACKUP_MAX_BYTES + 36): Promise<Buffer> {
  if (!path.isAbsolute(filename)) throw new InputError('Use an absolute recovery file path.');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > BACKUP_MAX_BYTES + 36) throw new InputError('Invalid recovery file byte limit.');
  const before = await lstat(filename);
  if (!before.isFile() || before.isSymbolicLink() || (key ? before.size !== 32 : before.size > maxBytes)) throw new InputError('Invalid recovery file type or size.');
  const file = await open(filename, 'r');
  try {
    const opened = await file.stat();
    if (before.ino !== opened.ino || before.size !== opened.size || before.mtimeMs !== opened.mtimeMs) throw new InputError('Recovery file changed while opening.');
    const bytes = Buffer.alloc(opened.size + 1); let length = 0;
    while (length < bytes.length) { const read = await file.read(bytes, length, bytes.length - length, null); if (!read.bytesRead) break; length += read.bytesRead; }
    const after = await file.stat();
    if (length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new InputError('Recovery file changed while reading.');
    return bytes.subarray(0, length);
  } finally { await file.close(); }
}