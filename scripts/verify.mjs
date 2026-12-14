import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourceInventory, sourceRevision, assertUnchangedSource } from './lib/verification.mjs';

// Sequential by design: integration/system groups share a dedicated test database.
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
await mkdir('.local', { recursive: true });
const evidenceDirectory = path.join('.local', `verification-${new Date().toISOString().replaceAll(/[:.]/g, '-')}-${process.pid}`);
await mkdir(evidenceDirectory);
const before = await sourceInventory(process.cwd());
const checks = [];
const commands = [
  ['typecheck', process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json', '--noEmit']],
  ['build', process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json']],
  ['web-typecheck', process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'apps/web/tsconfig.json']],
  ['web-build', process.execPath, ['node_modules/vite/bin/vite.js', 'build', 'apps/web', '--outDir', '../../dist/web']],
  ...['unit', 'integration', 'system'].map(group => [group, process.execPath, ['--env-file=.env', 'scripts/test.mjs', group]]),
  ['production-audit', process.platform === 'win32' ? 'cmd.exe' : 'pnpm', process.platform === 'win32' ? ['/d', '/s', '/c', 'pnpm.cmd audit --prod'] : ['audit', '--prod']]
];
for (const [name, executable, args] of commands) {
  const startedAt = new Date().toISOString();
  const result = spawnSync(executable, args, { encoding: 'utf8', timeout: 300_000, maxBuffer: 8 * 1024 * 1024 });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  await writeFile(path.join(evidenceDirectory, `verify-${name}.log`), output, { flag: 'wx' });
  const count = Number(output.match(/^# tests (\d+)$/m)?.[1] ?? 0);
  const passed = Number(output.match(/^# pass (\d+)$/m)?.[1] ?? 0);
  const skipped = Number(output.match(/^# skipped (\d+)$/m)?.[1] ?? 0);
  checks.push({ name, command: [executable, ...args].join(' '), startedAt, finishedAt: new Date().toISOString(), exitCode: result.status, tests: count, passed, skipped });
  console.log(`${name}: exit=${result.status}, tests=${count}, passed=${passed}, skipped=${skipped}`);
  if (result.status !== 0 || (['unit', 'integration', 'system'].includes(name) && (count === 0 || count !== passed || skipped !== 0))) {
    process.exitCode = 1; break;
  }
}
let files = before; let sourceUnchanged = false;
try { files = await sourceInventory(process.cwd()); assertUnchangedSource(before, files); sourceUnchanged = true; }
catch (error) { console.error(error.message); process.exitCode = 1; }
const revision = sourceRevision(files);
const artifacts = [];
async function builtInventory(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name); if (entry.isSymbolicLink()) throw new Error('Build artifact links are unsupported.');
    if (entry.isDirectory()) await builtInventory(filename);
    else if (entry.isFile() && !filename.endsWith('.map')) artifacts.push({ path: filename.replaceAll('\\', '/'), sha256: createHash('sha256').update(await readFile(filename)).digest('hex') });
  }
}
if (!process.exitCode) {
  for (const directory of ['dist/apps/server', 'dist/apps/worker', 'dist/packages', 'dist/web']) await builtInventory(directory);
  artifacts.sort((a, b) => a.path.localeCompare(b.path));
}
const evidence = JSON.stringify({ revision, startingRevision: sourceRevision(before), sourceUnchanged, evidenceDirectory, verifiedAt: new Date().toISOString(), success: !process.exitCode, checks, files, artifacts }, null, 2);
await writeFile(path.join(evidenceDirectory, 'verification.json'), evidence, { flag: 'wx' });
await writeFile('.local/verification.json', evidence);
console.log(`Source manifest revision: ${revision}`);
console.log(`Retained verification evidence: ${path.resolve(evidenceDirectory)}`);