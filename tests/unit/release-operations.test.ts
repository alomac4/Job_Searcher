import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, realpath, rm, symlink } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { zipSync } from 'fflate';

// Scripts are executable ESM, deliberately not compiled into dist.
const release = await import(pathToFileURL(path.resolve('scripts/lib/release.mjs')).href);
const { installPortable } = await import(pathToFileURL(path.resolve('scripts/lib/portable-install.mjs')).href);
const { diagnose } = await import(pathToFileURL(path.resolve('scripts/lib/doctor.mjs')).href);
async function fixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'job-monitor-release-')));
  const data: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'job-monitor', version: '0.1.0', type: 'module', packageManager: 'pnpm@10.12.4', engines: { node: '>=24 <25' } }),
    'pnpm-lock.yaml': 'lockfileVersion: 9.0', 'README.md': 'Synthetic public documentation.', '.gitignore': '.env\n.local\n',
    'scripts/start.mjs': 'export {};', 'scripts/doctor.mjs': 'export {};', 'scripts/release.mjs': 'export {};', 'scripts/database.mjs': 'export {};',
    'scripts/lib/release.mjs': 'export {};', 'scripts/lib/doctor.mjs': 'export {};',
    'apps/server/src/main.ts': 'export {};', 'apps/worker/src/main.ts': 'export {};',
    'dist/apps/server/src/main.js': 'export {};', 'dist/apps/worker/src/main.js': 'export {};',
    'dist/web/index.html': '<script type="module" src="/assets/app.js"></script><link href="/assets/app.css" rel="stylesheet">',
    'dist/web/assets/app.js': 'console.log("synthetic public code");', 'dist/web/assets/app.css': 'body{}',
    '.env': 'JOB_MONITOR_TOKEN=Never distribute synthetic owner secret', '.local/secret.json': '{"key":"Never distribute synthetic key"}',
    'node_modules/fastify/package.json': '{}'
  };
  for (const [relative, content] of Object.entries(data)) { await mkdir(path.dirname(path.join(root, relative)), { recursive: true }); await writeFile(path.join(root, relative), content); }
  const files = Object.keys(data).filter(name => !['dist/', 'node_modules/', '.local/'].some(prefix => name.startsWith(prefix)) && name !== '.env')
    .sort((a, b) => a.localeCompare(b)).map(filename => ({ path: filename, sha256: release.sha256(data[filename]) }));
  const artifacts = Object.keys(data).filter(filename => filename.startsWith('dist/')).map(filename => ({ path: filename, sha256: release.sha256(data[filename]) }));
  const verification = { success: true, verifiedAt: '2026-10-28T00:00:00.000Z', revision: release.sha256(JSON.stringify(files)), files, artifacts,
    checks: ['typecheck', 'build', 'web-typecheck', 'web-build', 'unit', 'integration', 'system', 'production-audit'].map(name => ({ name, exitCode: 0, tests: ['unit', 'integration', 'system'].includes(name) ? 1 : 0, passed: ['unit', 'integration', 'system'].includes(name) ? 1 : 0, skipped: 0 })) };
  return { root, verification, data, close: () => rm(root, { recursive: true, force: true }) };
}
test('portable release includes only verified public sources/builds, excludes secrets/state and verifies round trip', async () => {
  const f = await fixture();
  try {
    const { entries, manifest } = await release.collectRelease(f.root, f.verification); const bytes = release.createReleaseZip(entries);
    const inspected = release.verifyReleaseZip(bytes); assert.equal(inspected.manifest.sourceRevision, f.verification.revision);
    assert.equal(Object.keys(entries).some(filename => filename.startsWith('.') || filename.startsWith('node_modules')), false);
    assert.equal(Buffer.concat(Object.values(entries) as Buffer[]).includes(Buffer.from('Never distribute')), false);
    assert.ok(manifest.files.some((file: { path: string }) => file.path === 'dist/web/assets/app.js'));
    assert.deepEqual(release.createReleaseZip(entries), bytes);
    for (const [filename, data] of Object.entries(entries)) { await mkdir(path.dirname(path.join(f.root, filename)), { recursive: true }); await writeFile(path.join(f.root, filename), data as Uint8Array); }
    assert.equal((await release.verifyInstalledRelease(f.root)).sourceRevision, f.verification.revision);
  } finally { await f.close(); }
});
test('packaging rejects incomplete suites, unverified additions, source edits and hidden configuration edits', async () => {
  for (const change of ['failed', 'missing-check', 'skipped', 'duplicate-check', 'added', 'source', 'hidden']) {
    const f = await fixture();
    try {
      if (change === 'failed') f.verification.success = false;
      if (change === 'missing-check') f.verification.checks.pop();
      if (change === 'skipped') f.verification.checks.find(check => check.name === 'unit')!.skipped = 1;
      if (change === 'duplicate-check') f.verification.checks[0] = f.verification.checks[1]!;
      if (change === 'added') await writeFile(path.join(f.root, 'unverified.md'), 'New file');
      if (change === 'source') await writeFile(path.join(f.root, 'README.md'), 'Changed public source');
      if (change === 'hidden') await writeFile(path.join(f.root, '.gitignore'), 'Changed public ignore');
      await assert.rejects(release.collectRelease(f.root, f.verification));
    } finally { await f.close(); }
  }
});
test('packaging rejects missing or modified builds even when source verification still matches', async () => {
  for (const change of ['missing', 'changed', 'unrecorded']) {
    const f = await fixture();
    try {
      if (change === 'missing') await rm(path.join(f.root, 'dist/apps/worker/src/main.js'));
      if (change === 'changed') await writeFile(path.join(f.root, 'dist/web/assets/app.js'), 'Changed executable');
      if (change === 'unrecorded') f.verification.artifacts = [];
      await assert.rejects(release.collectRelease(f.root, f.verification));
    } finally { await f.close(); }
  }
});
test('portable archive inspection rejects tampered payloads, extra files, duplicate paths and traversal before extraction', async () => {
  const f = await fixture();
  try {
    const { entries } = await release.collectRelease(f.root, f.verification);
    for (const extra of ['.env', '../secret.json', 'node_modules/secret.json', 'unknown.txt']) {
      assert.throws(() => release.verifyReleaseZip(zipSync({ ...entries, [extra]: Buffer.from('secret') })));
    }
    assert.throws(() => release.verifyReleaseZip(zipSync({ ...entries, 'dist/web/assets/app.js': Buffer.from('tampered') })));
    const manifest = JSON.parse(entries['release-manifest.json']); manifest.files.push(manifest.files[0]);
    assert.throws(() => release.verifyReleaseZip(zipSync({ ...entries, 'release-manifest.json': Buffer.from(JSON.stringify(manifest)) })));
    assert.throws(() => release.verifyReleaseZip(Buffer.alloc(50)));
  } finally { await f.close(); }
});
test('inspection, installation and installed verification refuse omitted operation files even with a consistent manifest', async () => {
  const f = await fixture();
  try {
    const { entries } = await release.collectRelease(f.root, f.verification);
    for (const missing of ['scripts/release.mjs', 'scripts/database.mjs', 'scripts/lib/doctor.mjs']) {
      const reduced = { ...entries }; delete reduced[missing];
      const manifest = JSON.parse(Buffer.from(entries['release-manifest.json']).toString());
      manifest.files = manifest.files.filter((file: { path: string }) => file.path !== missing);
      reduced['release-manifest.json'] = Buffer.from(JSON.stringify(manifest));
      const bytes = Buffer.from(zipSync(reduced));
      assert.throws(() => release.verifyReleaseZip(bytes), /refused/);
      await writeFile(path.join(f.root, 'release-manifest.json'), reduced['release-manifest.json']);
      await assert.rejects(release.verifyInstalledRelease(f.root), /refused/);
      const archive = path.join(f.root, 'incomplete.zip'); await writeFile(archive, bytes);
      const destination = path.join(f.root, 'incomplete-install');
      await assert.rejects(installPortable({ archive, destination, expectedSha256: release.sha256(bytes), confirmed: true }), /refused/);
      await assert.rejects(readFile(path.join(destination, 'release-manifest.json')), { code: 'ENOENT' });
    }
  } finally { await f.close(); }
});

test('release filesystem selection refuses symlinked source/build parent directories and unsafe selectors', async () => {
  const f = await fixture(); const elsewhere = await mkdtemp(path.join(tmpdir(), 'job-monitor-release-link-'));
  try {
    await rm(path.join(f.root, 'dist', 'web'), { recursive: true });
    await symlink(elsewhere, path.join(f.root, 'dist', 'web'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(release.collectRelease(f.root, f.verification));
    for (const value of ['.env', '../file.js', 'C:/secret.js', '/tmp/file.js', 'dist\\web\\index.html', 'node_modules/file.js', 'scripts/con.mjs', 'scripts/AUX.json']) assert.throws(() => release.releasePath(value));
  } finally { await f.close(); await rm(elsewhere, { recursive: true, force: true }); }
});
test('doctor is read-only and sanitizes command responses without reading configuration contents', async () => {
  const f = await fixture(); const calls: string[] = [];
  try {
    const run = async (name: string, args: string[]) => {
      calls.push(`${name} ${args.join(' ')}`);
      if (name === 'pnpm') return '10.12.4\n';
      if (args[0] === 'version') return 'Synthetic daemon secret-do-not-print';
      return JSON.stringify({ Config: { Labels: { 'job-monitor.owner': f.root }, Env: ['SECRET=never-print'] }, HostConfig: { PortBindings: { '27017/tcp': [{ HostIp: '127.0.0.1', HostPort: '27027' }] } }, State: { Running: true } });
    };
    const before = await readFile(path.join(f.root, '.env')); const report = await diagnose(f.root, { run, nodeVersion: '24.19.0', platform: 'win32' });
    assert.equal(report.readyForLocalStartupReview, true); assert.doesNotMatch(JSON.stringify(report), /Never distribute|never-print|secret-do-not-print/);
    assert.deepEqual(await readFile(path.join(f.root, '.env')), before); assert.equal(calls.length, 3); assert.ok(calls.every(call => !/start|stop|run |pull|setup|install/.test(call)));
  } finally { await f.close(); }
});
test('doctor rejects unsupported runtimes, missing builds/config, unowned/public-bound database and unavailable commands', async () => {
  const f = await fixture();
  try {
    await rm(path.join(f.root, 'dist/apps/server/src/main.js')); await rm(path.join(f.root, '.env'));
    const report = await diagnose(f.root, { nodeVersion: '25.0.0', run: async (name: string, args: string[]) => name === 'pnpm' ? '10.12.4' : args[0] === 'version' ? 'daemon' : JSON.stringify({ Config: { Labels: {} }, HostConfig: { PortBindings: { '27017/tcp': [{ HostIp: '0.0.0.0', HostPort: '27027' }] } } }) });
    assert.equal(report.readyForLocalStartupReview, false);
    for (const name of ['node', 'server-build', 'private-config', 'database-container']) assert.equal(report.checks.find((check: { name: string }) => check.name === name).status, 'fail');
    const offline = await diagnose(f.root, { run: async () => null }); assert.equal(offline.readyForLocalStartupReview, false);
  } finally { await f.close(); }
});
test('doctor treats a missing installed release payload as corruption, not as a development tree warning', async () => {
  const f = await fixture();
  try {
    const { entries } = await release.collectRelease(f.root, f.verification); await writeFile(path.join(f.root, 'release-manifest.json'), entries['release-manifest.json']);
    await rm(path.join(f.root, 'scripts/start.mjs'));
    const report = await diagnose(f.root, { run: async () => null });
    assert.equal(report.checks.find((check: { name: string }) => check.name === 'release-integrity').status, 'fail');
    const bad = JSON.parse(entries['release-manifest.json']); bad.files[0].path = '.env';
    await writeFile(path.join(f.root, 'release-manifest.json'), JSON.stringify(bad)); await assert.rejects(release.verifyInstalledRelease(f.root));
  } finally { await f.close(); }
});
test('launcher resolves child entrypoints and working directory from installation rather than caller cwd', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'job-monitor-launcher-')); const cwd = await mkdtemp(path.join(tmpdir(), 'job-monitor-caller-'));
  try {
    await mkdir(path.join(root, 'scripts')); await writeFile(path.join(root, 'scripts/start.mjs'), await readFile(path.resolve('scripts/start.mjs')));
    for (const app of ['server', 'worker']) {
      const filename = path.join(root, `dist/apps/${app}/src/main.js`); await mkdir(path.dirname(filename), { recursive: true });
      await writeFile(filename, `console.log('SYNTHETIC_${app}:'+process.cwd()); setTimeout(()=>process.exit(1), 500);`);
    }
    const result = spawnSync(process.execPath, [path.join(root, 'scripts/start.mjs')], { cwd, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 1); assert.match(result.stdout, /SYNTHETIC_server:/); assert.match(result.stdout, /SYNTHETIC_worker:/); assert.ok(result.stdout.includes(root)); assert.doesNotMatch(result.stderr, /MODULE_NOT_FOUND/);
    assert.deepEqual(await readdir(cwd), []);
  } finally { await rm(root, { recursive: true, force: true }); await rm(cwd, { recursive: true, force: true }); }
});
test('portable installer verifies a trusted digest before new-directory publication, reads back all payloads and copies no private state', async () => {
  const f = await fixture();
  try {
    const { entries } = await release.collectRelease(f.root, f.verification); const bytes = release.createReleaseZip(entries); const archive = path.join(f.root, 'bundle.zip'); const destination = path.join(f.root, 'New install');
    await writeFile(archive, bytes); const original = await readFile(path.join(f.root, '.env'));
    const result = await installPortable({ archive, destination, expectedSha256: release.sha256(bytes), confirmed: true });
    assert.equal(result.success, true); assert.equal(result.sourceRevision, f.verification.revision); assert.equal(result.dependenciesInstalled, false); assert.equal(result.servicesStarted, false); assert.equal(result.privateStateCopied, false);
    assert.equal((await release.verifyInstalledRelease(destination)).sourceRevision, f.verification.revision);
    for (const [relative, data] of Object.entries(entries)) assert.deepEqual(await readFile(path.join(destination, relative)), data);
    for (const absent of ['.env', '.local', 'node_modules']) await assert.rejects(readFile(path.join(destination, absent)), { code: 'ENOENT' });
    assert.deepEqual(await readFile(path.join(f.root, '.env')), original);
    if (process.platform !== 'win32') { const { stat } = await import('node:fs/promises'); assert.equal((await stat(destination)).mode & 0o077, 0); }
  } finally { await f.close(); }
});
test('portable installer refuses digest, consent, malformed package/archive and unsafe destination inputs before creating output', async () => {
  const f = await fixture();
  try {
    const { entries } = await release.collectRelease(f.root, f.verification); const bytes = release.createReleaseZip(entries); const archive = path.join(f.root, 'bundle.zip'); const destination = path.join(f.root, 'new-install');
    await writeFile(archive, bytes); const args = { archive, destination, expectedSha256: release.sha256(bytes), confirmed: true };
    for (const bad of [{ ...args, confirmed: false }, { ...args, expectedSha256: '0'.repeat(64) }, { ...args, expectedSha256: 'A'.repeat(64) }, { ...args, archive: 'relative.zip' }, { ...args, destination: 'relative' }, { ...args, destination: path.parse(f.root).root }, { ...args, destination: path.join(f.root, 'CON') }, { ...args, destination: path.join(f.root, 'trailing.') }, { ...args, destination: path.join(f.root, 'missing', 'new') }]) await assert.rejects(installPortable(bad));
    const variants = [Buffer.from('not zip'), Buffer.from(zipSync({ ...entries, 'README.md': Buffer.from('Changed without updating manifest') }))];
    const wrongPackage = { ...entries, 'package.json': Buffer.from(JSON.stringify({ name: 'not-job-monitor' })) }; const manifest = JSON.parse(Buffer.from(entries['release-manifest.json']).toString()); const pkg = manifest.files.find((row: { path: string }) => row.path === 'package.json'); pkg.bytes = wrongPackage['package.json'].length; pkg.sha256 = release.sha256(wrongPackage['package.json']);
    variants.push(Buffer.from(zipSync({ ...wrongPackage, 'release-manifest.json': Buffer.from(JSON.stringify(manifest)) })));
    for (const variant of variants) { await writeFile(archive, variant); await assert.rejects(installPortable({ ...args, expectedSha256: release.sha256(variant) })); await assert.rejects(readFile(path.join(destination, 'release-manifest.json')), { code: 'ENOENT' }); }
    assert.equal((await readdir(f.root)).includes('new-install'), false);
  } finally { await f.close(); }
});
test('portable installer never merges or replaces existing populated/empty directories or files, including competing installs', async () => {
  const f = await fixture();
  try {
    const { entries } = await release.collectRelease(f.root, f.verification); const bytes = release.createReleaseZip(entries); const archive = path.join(f.root, 'bundle.zip'); await writeFile(archive, bytes);
    const args = { archive, expectedSha256: release.sha256(bytes), confirmed: true }; const populated = path.join(f.root, 'populated'); const empty = path.join(f.root, 'empty'); const file = path.join(f.root, 'plain-file');
    await mkdir(populated); await writeFile(path.join(populated, '.env'), 'Preserve existing owner identity'); await mkdir(empty); await writeFile(file, 'Preserve file');
    for (const destination of [populated, empty, file]) await assert.rejects(installPortable({ ...args, destination }));
    assert.deepEqual(await readdir(empty), []); assert.deepEqual(await readdir(populated), ['.env']); assert.equal(await readFile(path.join(populated, '.env'), 'utf8'), 'Preserve existing owner identity'); assert.equal(await readFile(file, 'utf8'), 'Preserve file');
    const destination = path.join(f.root, 'contended'); const results = await Promise.allSettled([installPortable({ ...args, destination }), installPortable({ ...args, destination })]);
    assert.equal(results.filter(row => row.status === 'fulfilled').length, 1); assert.equal(results.filter(row => row.status === 'rejected').length, 1); await release.verifyInstalledRelease(destination);
  } finally { await f.close(); }
});
test('portable installer rejects archive/destination link parents, case aliases and file-directory collisions before reservation', async () => {
  const f = await fixture(); const elsewhere = await mkdtemp(path.join(tmpdir(), 'job-monitor-installer-link-'));
  try {
    const { entries } = await release.collectRelease(f.root, f.verification); const bytes = release.createReleaseZip(entries); const archive = path.join(f.root, 'bundle.zip'); await writeFile(archive, bytes);
    const alias = path.join(f.root, 'linked'); await symlink(elsewhere, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(installPortable({ archive, destination: path.join(alias, 'new'), expectedSha256: release.sha256(bytes), confirmed: true }));
    await writeFile(path.join(elsewhere, 'bundle.zip'), bytes); await assert.rejects(installPortable({ archive: path.join(alias, 'bundle.zip'), destination: path.join(f.root, 'alias-source'), expectedSha256: release.sha256(bytes), confirmed: true }));
    for (const additions of [{ 'Scripts/alias.mjs': Buffer.from('case alias') }, { 'scripts/start.mjs/nested.mjs': Buffer.from('file-directory collision') }, { 'scripts/trailing./nested.mjs': Buffer.from('Windows component alias') }, { '../outside.mjs': Buffer.from('traversal') }, { '.env': Buffer.from('must not install') }]) {
      const manifest = JSON.parse(Buffer.from(entries['release-manifest.json']).toString()); for (const [name, data] of Object.entries(additions)) manifest.files.push({ path: name, bytes: data.length, sha256: release.sha256(data) });
      const variant = Buffer.from(zipSync({ ...entries, ...additions, 'release-manifest.json': Buffer.from(JSON.stringify(manifest)) })); await writeFile(archive, variant);
      await assert.rejects(installPortable({ archive, destination: path.join(f.root, 'bad-payload'), expectedSha256: release.sha256(variant), confirmed: true })); assert.equal((await readdir(f.root)).includes('bad-payload'), false);
    }
    assert.deepEqual(await readdir(elsewhere), ['bundle.zip']);
  } finally { await f.close(); await rm(elsewhere, { recursive: true, force: true }); }
});
test('portable installer CLI works from another cwd and refuses missing confirmation without touching target or caller', async () => {
  const f = await fixture(); const cwd = await mkdtemp(path.join(tmpdir(), 'job-monitor-install-caller-'));
  try {
    const { entries } = await release.collectRelease(f.root, f.verification); const bytes = release.createReleaseZip(entries); const archive = path.join(f.root, 'bundle.zip'); await writeFile(archive, bytes); const destination = path.join(f.root, 'cli-install');
    const args = [path.resolve('scripts/portable-install.mjs'), '--archive', archive, '--destination', destination, '--sha256', release.sha256(bytes)];
    const refused = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 10000 }); assert.equal(refused.status, 1); assert.doesNotMatch(refused.stderr, /Never distribute|Error:|ENOENT/); assert.equal((await readdir(f.root)).includes('cli-install'), false);
    const accepted = spawnSync(process.execPath, [...args, '--confirm-new-install'], { cwd, encoding: 'utf8', timeout: 15000 }); assert.equal(accepted.status, 0, accepted.stderr); assert.equal(JSON.parse(accepted.stdout).sourceRevision, f.verification.revision); assert.deepEqual(await readdir(cwd), []); await release.verifyInstalledRelease(destination);
    const clobber = spawnSync(process.execPath, [...args, '--confirm-new-install'], { cwd, encoding: 'utf8', timeout: 10000 }); assert.equal(clobber.status, 1); await release.verifyInstalledRelease(destination);
  } finally { await f.close(); await rm(cwd, { recursive: true, force: true }); }
});
