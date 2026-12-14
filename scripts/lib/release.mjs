import { createHash } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { zipSync, unzipSync } from 'fflate';

export const RELEASE_MAX_BYTES = 64 * 1024 * 1024;
export const RELEASE_MAX_FILES = 2000;
const excluded = new Set(['node_modules', 'dist', '.local', '.env', '.git']);
const checks = ['typecheck', 'build', 'web-typecheck', 'web-build', 'unit', 'integration', 'system', 'production-audit'];
const requiredFiles = ['package.json', 'pnpm-lock.yaml', 'scripts/start.mjs', 'scripts/doctor.mjs', 'scripts/lib/doctor.mjs',
  'scripts/release.mjs', 'scripts/lib/release.mjs', 'scripts/database.mjs', 'dist/web/index.html', 'dist/apps/server/src/main.js', 'dist/apps/worker/src/main.js'];
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function fail() { throw new Error('Release verification refused: unsupported path, changed/unverified source, incomplete build or invalid manifest. No archive was published.'); }
export function releasePath(value) {
  if (typeof value !== 'string' || value.length > 300 || !/^[a-zA-Z0-9_/-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(value)
    || value.startsWith('/') || value.split('/').some(part => !part || part.startsWith('.') || ['node_modules', 'coverage'].includes(part)
      || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) fail();
  return value;
}
export async function readReleaseFile(root, relative) {
  if (!['.gitignore', '.dockerignore', '.vscode/c_cpp_properties.json', '.vscode/launch.json', '.vscode/settings.json'].includes(relative)) releasePath(relative);
  const base = await realpath(root); let current = base;
  for (const part of relative.split('/')) { current = path.join(current, part); if ((await lstat(current)).isSymbolicLink()) fail(); }
  if (await realpath(current) !== current) fail();
  const file = await open(current, 'r');
  try {
    const before = await file.stat(); if (!before.isFile() || before.size > RELEASE_MAX_BYTES) fail();
    const buffer = Buffer.alloc(before.size + 1); let length = 0;
    while (length < buffer.length) { const read = await file.read(buffer, length, buffer.length - length, null); if (!read.bytesRead) break; length += read.bytesRead; }
    const after = await file.stat();
    if (length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || await realpath(current) !== current || (await lstat(current)).isSymbolicLink()) fail();
    return buffer.subarray(0, length);
  } finally { await file.close(); }
}
async function sourceInventory(root) {
  const files = [];
  async function walk(directory) {
    for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
      if (excluded.has(entry.name)) continue;
      const filename = path.join(directory, entry.name); if (entry.isSymbolicLink()) fail();
      if (entry.isDirectory()) await walk(filename);
      else if (entry.isFile()) files.push(filename.replaceAll('\\', '/')); else fail();
      if (files.length > RELEASE_MAX_FILES) fail();
    }
  }
  await walk(''); return files.sort((a, b) => a.localeCompare(b));
}
export async function verifiedSources(root, verification) {
  if (!verification || verification.success !== true || !Array.isArray(verification.checks) || verification.checks.length !== checks.length
    || !Array.isArray(verification.files) || !verification.files.length || verification.files.length > RELEASE_MAX_FILES
    || checks.some(name => { const found = verification.checks.filter(check => check.name === name); return found.length !== 1 || found[0].exitCode !== 0
      || ['unit', 'integration', 'system'].includes(name) && (!Number.isInteger(found[0].tests) || found[0].tests < 1 || found[0].tests !== found[0].passed || found[0].skipped !== 0); })
    || sha256(JSON.stringify(verification.files)) !== verification.revision) fail();
  const current = await sourceInventory(root); const expected = verification.files.map(file => file.path);
  if (new Set(expected).size !== expected.length || JSON.stringify(current) !== JSON.stringify([...expected].sort((a, b) => a.localeCompare(b)))) fail();
  // Only explicitly known public project dotfiles may be validated. Hidden
  // credentials are never selected or included in the release payload.
  for (const file of verification.files) {
    if (sha256(await readReleaseFile(root, file.path)) !== file.sha256) fail();
  }
  return verification.files;
}
function includedSource(filename) {
  return ['package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'README.md', 'Plan.md'].includes(filename)
    || /^(?:apps|packages|tests)\/[a-zA-Z0-9_./-]+\.(?:ts|tsx|css|html|json)$/.test(filename)
    || /^scripts\/(?:[a-zA-Z0-9_-]+\.mjs|lib\/[a-zA-Z0-9_-]+\.mjs|[a-zA-Z0-9_-]+\.json)$/.test(filename)
    || /^docs\/[a-zA-Z0-9_-]+\.md$/.test(filename);
}
function includedPayload(filename) { return includedSource(filename) || /^dist\/(?:apps|packages)\/[a-zA-Z0-9_/-]+\.js$/.test(filename) || /^dist\/web\/(?:index\.html|assets\/[a-zA-Z0-9_.-]+\.(?:js|css|woff2?|png|svg))$/.test(filename); }
export async function collectRelease(root, verification) {
  const sources = await verifiedSources(root, verification); const entries = Object.create(null); let bytes = 0;
  if (!Array.isArray(verification.artifacts) || !verification.artifacts.length || verification.artifacts.length > RELEASE_MAX_FILES) fail();
  const artifacts = new Map();
  for (const file of verification.artifacts) {
    releasePath(file.path);
    if (!file.path.startsWith('dist/') || !includedPayload(file.path) || !/^[a-f0-9]{64}$/.test(file.sha256) || artifacts.has(file.path)) fail();
    artifacts.set(file.path, file.sha256);
  }
  async function add(filename, expected) {
    if (filename.startsWith('dist/')) { expected = artifacts.get(filename); if (!expected) fail(); }
    const data = await readReleaseFile(root, filename); if (expected && sha256(data) !== expected) fail();
    if ((bytes += data.length) > RELEASE_MAX_BYTES || Object.keys(entries).length >= RELEASE_MAX_FILES) fail(); entries[filename] = data;
  }
  for (const file of sources) {
    if (includedSource(file.path)) await add(file.path, file.sha256);
    if (/^(?:apps\/(?:server|worker)|packages)\/.+\.ts$/.test(file.path)) await add(`dist/${file.path.slice(0, -3)}.js`);
  }
  await add('dist/web/index.html');
  const index = entries['dist/web/index.html'].toString(); const assets = [...index.matchAll(/(?:src|href)="\/assets\/([a-zA-Z0-9_.-]+\.(?:js|css))"/g)].map(match => match[1]);
  if (!assets.some(name => name.endsWith('.js'))) fail();
  for (const name of new Set(assets)) await add(`dist/web/assets/${name}`);
  for (const filename of requiredFiles) if (!entries[filename]) fail();
  const pkg = JSON.parse(entries['package.json'].toString());
  const manifest = { format: 'job-monitor-portable-v1', version: pkg.version, sourceRevision: verification.revision, verifiedAt: verification.verifiedAt,
    checks: verification.checks.map(({ name, exitCode, tests, passed, skipped }) => ({ name, exitCode, tests, passed, skipped })),
    requires: { node: pkg.engines.node, packageManager: pkg.packageManager, dependencies: 'Install locked dependencies separately; no node_modules, Node, MongoDB, browser or native client is bundled.' },
    limitations: ['Unsigned portable developer distribution, not a native installer or independent security acceptance.', 'Only selected source/build assets are included. Review source for embedded secrets before distributing; selection is not a general secret scanner.', 'No environment, local data, credentials, owner token, backup key, archives, logs, provider accounts or historical evidence is included.', 'Build payloads match hashes captured after verification. This is a local integrity record, not a signed publisher attestation or reproducible-build proof.'],
    files: Object.keys(entries).sort().map(filename => ({ path: filename, bytes: entries[filename].length, sha256: sha256(entries[filename]) })) };
  entries['release-manifest.json'] = Buffer.from(JSON.stringify(manifest, null, 2)); return { entries, manifest };
}
export function createReleaseZip(entries) {
  const bytes = zipSync(entries, { level: 6, mtime: new Date('2020-01-01T00:00:00.000Z') });
  if (bytes.length > RELEASE_MAX_BYTES) fail(); verifyReleaseZip(bytes); return Buffer.from(bytes);
}
export function verifyReleaseEntries(entries) {
  const raw = entries['release-manifest.json']; if (!raw || raw.length > 1024 * 1024) fail();
  const manifest = JSON.parse(Buffer.from(raw).toString());
  if (manifest.format !== 'job-monitor-portable-v1' || !/^[a-f0-9]{64}$/.test(manifest.sourceRevision) || !Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length > RELEASE_MAX_FILES) fail();
  const expected = new Set(['release-manifest.json']); const folded = new Set(['release-manifest.json']); let total = 0;
  for (const file of manifest.files) {
    releasePath(file.path); const data = entries[file.path];
    if (!includedPayload(file.path) || folded.has(file.path.toLowerCase()) || !Number.isInteger(file.bytes) || file.bytes < 0 || !data || data.length !== file.bytes || sha256(data) !== file.sha256) fail();
    expected.add(file.path); folded.add(file.path.toLowerCase()); if ((total += data.length) > RELEASE_MAX_BYTES) fail();
  }
  if (Object.keys(entries).length !== expected.size || Object.keys(entries).some(name => !expected.has(name))) fail();
  for (const filename of requiredFiles) if (!expected.has(filename)) fail();
  return manifest;
}
export function verifyReleaseZip(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > RELEASE_MAX_BYTES) fail(); let total = 0; const seen = new Set();
  const entries = unzipSync(bytes, { filter(file) {
    releasePath(file.name); if (seen.has(file.name) || seen.size >= RELEASE_MAX_FILES || !Number.isInteger(file.originalSize) || file.originalSize < 0 || (total += file.originalSize) > RELEASE_MAX_BYTES) fail();
    seen.add(file.name); return true;
  } });
  const manifest = verifyReleaseEntries(entries); return { manifest, entries };
}
export async function verifyInstalledRelease(root) {
  const raw = await readReleaseFile(root, 'release-manifest.json'); if (raw.length > 1024 * 1024) fail();
  const manifest = JSON.parse(raw.toString());
  if (!Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length > RELEASE_MAX_FILES) fail();
  let total = 0; const seen = new Set();
  for (const file of manifest.files) {
    releasePath(file.path);
    if (!includedPayload(file.path) || seen.has(file.path) || !Number.isInteger(file.bytes) || file.bytes < 0 || (total += file.bytes) > RELEASE_MAX_BYTES || !/^[a-f0-9]{64}$/.test(file.sha256)) fail();
    seen.add(file.path);
  }
  const entries = Object.create(null); entries['release-manifest.json'] = Buffer.from(JSON.stringify(manifest));
  for (const file of manifest.files) {
    const bytes = await readReleaseFile(root, file.path); if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) fail();
    entries[file.path] = bytes;
  }
  return verifyReleaseEntries(entries);
}
