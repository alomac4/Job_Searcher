import { execFile } from 'node:child_process';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { readReleaseFile, sha256, verifyInstalledRelease, verifyReleaseZip } from './release.mjs';

const execute = promisify(execFile);
function refuse() { throw new Error('Portable installation refused. Preserve existing files and inspect any newly reserved partial directory manually.'); }
async function directoryChain(directory) {
  let current = path.parse(directory).root;
  const root = await lstat(current); if (!root.isDirectory() || root.isSymbolicLink()) refuse();
  for (const part of directory.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part); const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) refuse();
  }
  if (await realpath(directory) !== directory) refuse();
}
async function privateDirectory(directory) {
  if (process.platform !== 'win32') return; // mkdir already uses mode 0700.
  const account = await execute('whoami', [], { timeout: 5000, windowsHide: true });
  if (!account.stdout.trim()) refuse();
  await execute('icacls', [directory, '/inheritance:r', '/grant:r', `${account.stdout.trim()}:(OI)(CI)(F)`], { timeout: 5000, windowsHide: true });
}
function payloadPaths(entries) {
  const kinds = new Map(); const spellings = new Map();
  for (const name of Object.keys(entries)) {
    const parts = name.split('/');
    if (parts.some(part => part.length > 200 || /[. ]$/.test(part))) refuse();
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join('/'); const folded = prefix.toLowerCase(); const kind = i === parts.length ? 'file' : 'directory';
      if (spellings.has(folded) && spellings.get(folded) !== prefix || kinds.has(folded) && kinds.get(folded) !== kind) refuse();
      spellings.set(folded, prefix); kinds.set(folded, kind);
    }
  }
}
/** Trusted local tool only. The mandatory external digest is integrity against
 * that operator input, not a publisher signature or a sandbox against a hostile
 * local account changing parent paths while filesystem operations are in flight.
 * Failure deliberately never recursively removes a user-selected directory. */
export async function installPortable({ archive, destination, expectedSha256, confirmed }) {
  if (confirmed !== true || typeof expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expectedSha256)
    || typeof archive !== 'string' || !path.isAbsolute(archive) || path.resolve(archive) !== archive
    || typeof destination !== 'string' || !path.isAbsolute(destination) || path.resolve(destination) !== destination
    || destination.length > 220 || destination === path.parse(destination).root) refuse();
  if (process.platform === 'win32' && ![archive, destination].every(value => /^[a-zA-Z]:\\/.test(value))) refuse();
  const leaf = path.basename(destination);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9 _.-]*$/.test(leaf) || /[. ]$/.test(leaf) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(leaf)) refuse();
  const parent = path.dirname(destination); await directoryChain(parent); await directoryChain(path.dirname(archive));
  try { await lstat(destination); refuse(); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  const bytes = await readReleaseFile(path.dirname(archive), path.basename(archive));
  if (sha256(bytes) !== expectedSha256) refuse();
  const { manifest, entries } = verifyReleaseZip(bytes); payloadPaths(entries);
  const pkg = JSON.parse(Buffer.from(entries['package.json']).toString('utf8'));
  if (pkg.name !== 'job-monitor' || pkg.packageManager !== 'pnpm@10.12.4' || pkg.engines?.node !== '>=24 <25' || !/^24\./.test(process.versions.node)) refuse();
  await directoryChain(parent);
  // Exclusive reservation is the no-clobber boundary, not rename-over-existing.
  await mkdir(destination, { mode: 0o700 }); await privateDirectory(destination);
  const directories = new Set([destination]);
  for (const [relative, data] of Object.entries(entries)) {
    const components = relative.split('/'); let current = destination;
    for (const component of components.slice(0, -1)) {
      const next = path.join(current, component);
      if (!directories.has(next)) { await directoryChain(current); await mkdir(next, { mode: 0o700 }); directories.add(next); }
      current = next;
    }
    await directoryChain(current);
    const filename = path.join(current, components.at(-1)); const file = await open(filename, 'wx', 0o600);
    try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
    if (sha256(await readReleaseFile(destination, relative)) !== sha256(data)) refuse();
  }
  const installed = await verifyInstalledRelease(destination);
  if (installed.sourceRevision !== manifest.sourceRevision) refuse();
  return { format: 'job-monitor-portable-install-v1', success: true, destination, archiveSha256: expectedSha256, sourceRevision: manifest.sourceRevision,
    files: manifest.files.length, dependenciesInstalled: false, servicesStarted: false, privateStateCopied: false,
    label: 'Verified new-directory portable developer installation, not publisher authenticity, native installer or application readiness. Review prerequisites and configure a new server explicitly.' };
}