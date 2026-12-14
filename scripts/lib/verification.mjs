import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

const excluded = new Set(['node_modules', 'dist', '.local', '.env', '.git']);
export const sourceRevision = files => createHash('sha256').update(JSON.stringify(files)).digest('hex');
export async function sourceInventory(root) {
  const base = await realpath(root); const files = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (excluded.has(entry.name)) continue;
      const filename = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Verification refuses linked source paths.');
      if (entry.isDirectory()) await walk(filename);
      else if (entry.isFile()) files.push({ path: path.relative(base, filename).replaceAll('\\', '/'), sha256: createHash('sha256').update(await readFile(filename)).digest('hex') });
      else throw new Error('Verification refuses unsupported source entries.');
    }
  }
  await walk(base); return files.sort((a, b) => a.path.localeCompare(b.path));
}
export function assertUnchangedSource(before, after) {
  if (sourceRevision(before) !== sourceRevision(after)) throw new Error('Source changed during verification. No successful release evidence was published; rerun against stable source.');
}

// Read one retained run, never the legacy top-level logs or the moving pointer.
export async function verificationLogs(root, verification) {
  const refuse = () => { throw new Error('Retained verification evidence is missing, linked or does not match the selected run.'); };
  const base = await realpath(root); const local = path.join(base, '.local');
  if (typeof verification?.evidenceDirectory !== 'string' || await realpath(local) !== local) refuse();
  const directory = path.resolve(base, verification.evidenceDirectory);
  if (path.dirname(directory) !== local || !/^verification-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-\d+$/.test(path.basename(directory)) || await realpath(directory) !== directory) refuse();
  const read = async name => {
    const filename = path.join(directory, name);
    if (!(await lstat(filename)).isFile() || await realpath(filename) !== filename) refuse();
    return readFile(filename);
  };
  const retained = JSON.parse((await read('verification.json')).toString('utf8'));
  if (verification.success !== true || verification.sourceUnchanged !== true || JSON.stringify(retained) !== JSON.stringify(verification)) refuse();
  const names = ['typecheck', 'build', 'web-typecheck', 'web-build', 'unit', 'integration', 'system', 'production-audit'];
  if (!Array.isArray(verification.checks) || verification.checks.length !== names.length || names.some(name => verification.checks.filter(check => check.name === name).length !== 1)) refuse();
  const logs = new Map();
  for (const name of names) logs.set(`verify-${name}.log`, await read(`verify-${name}.log`));
  return logs;
}
