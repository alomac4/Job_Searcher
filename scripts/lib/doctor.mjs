import { execFile } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { verifyInstalledRelease } from './release.mjs';

const execute = promisify(execFile);
const command = async (name, args) => {
  // Fixed probe commands only; the Windows cmd wrapper is a literal pinned
  // package-manager version probe, never interpolated user/model input.
  try {
    const result = process.platform === 'win32' && name === 'pnpm'
      ? await execute('cmd.exe', ['/d', '/s', '/c', 'pnpm.cmd --version'], { timeout: 8000, maxBuffer: 1024 * 1024, windowsHide: true })
      : await execute(name, args, { timeout: 8000, maxBuffer: 1024 * 1024, windowsHide: true });
    return result.stdout;
  }
  catch { return null; }
};
export async function diagnose(root, options = {}) {
  const run = options.run ?? command; const checks = []; const add = (name, status, detail) => checks.push({ name, status, detail });
  const nodeVersion = options.nodeVersion ?? process.versions.node; const platform = options.platform ?? process.platform;
  add('node', /^24\./.test(nodeVersion) ? 'pass' : 'fail', /^24\./.test(nodeVersion) ? 'Node 24 runtime detected.' : 'Install Node 24; other major versions are not supported by this build.');
  let pkg;
  try {
    const info = await lstat(path.join(root, 'package.json')); if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) throw new Error();
    pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    if (pkg.name !== 'job-monitor' || pkg.packageManager !== 'pnpm@10.12.4') throw new Error();
    add('package', 'pass', 'Job Monitor package and pinned package-manager metadata found.');
  } catch { add('package', 'fail', 'Missing or unsupported package metadata.'); }
  const pnpm = await run('pnpm', ['--version']);
  add('package-manager', pnpm?.trim() === '10.12.4' ? 'pass' : 'fail', pnpm?.trim() === '10.12.4' ? 'Pinned pnpm version available.' : 'Install or enable pnpm 10.12.4. No installation was attempted.');
  for (const [name, relative, detail] of [
    ['dependencies', 'node_modules/fastify/package.json', 'Install locked dependencies with pnpm install --frozen-lockfile.'],
    ['server-build', 'dist/apps/server/src/main.js', 'Build server/worker TypeScript before starting.'],
    ['worker-build', 'dist/apps/worker/src/main.js', 'Build server/worker TypeScript before starting.'],
    ['dashboard-build', 'dist/web/index.html', 'Build the web dashboard before starting.']
  ]) {
    try { const info = await lstat(path.join(root, relative)); if (!info.isFile() || info.isSymbolicLink()) throw new Error(); add(name, 'pass', 'Required local asset present.'); }
    catch { add(name, 'fail', detail); }
  }
  try {
    const info = await lstat(path.join(root, '.env')); if (!info.isFile() || info.isSymbolicLink()) throw new Error();
    if (platform !== 'win32' && (info.mode & 0o077)) add('private-config', 'fail', 'Configuration permissions are broader than owner-only. Restrict permissions before use.');
    else add('private-config', 'warning', 'Configuration file present; contents were not read. Confirm owner-only ACLs and original owner token locally.');
  } catch { add('private-config', 'fail', 'No regular private configuration file found. For a new installation run database setup; do not overwrite or move existing managed state.'); }
  const docker = await run('docker', ['version', '--format', '{{.Server.Version}}']);
  add('docker', docker?.trim() ? 'pass' : 'fail', docker?.trim() ? 'Docker daemon responded; version text withheld.' : 'Start Docker Desktop/Linux containers. No daemon or container was changed.');
  if (docker?.trim()) {
    const inspected = await run('docker', ['inspect', '--format', '{{json .}}', 'job-monitor-m1-mongo']);
    try {
      if (!inspected) throw new Error(); const container = JSON.parse(inspected);
      const ports = container.HostConfig?.PortBindings?.['27017/tcp'];
      if (container.Config?.Labels?.['job-monitor.owner'] !== path.resolve(root) || !Array.isArray(ports) || ports.length !== 1 || ports[0].HostIp !== '127.0.0.1' || ports[0].HostPort !== '27027') {
        add('database-container', 'fail', 'Container ownership or loopback port does not match this installation. Do not take over or expose an existing database.');
      } else add('database-container', container.State?.Running === true ? 'pass' : 'fail', container.State?.Running === true ? 'Owned database container is running on the expected loopback binding. Authentication/replica readiness was not tested.' : 'Owned database container is stopped. Start it explicitly; no start was attempted.');
    } catch { add('database-container', 'fail', 'Managed database container was not found or inspect failed. New installs need explicit setup; existing state requires operator review.'); }
  }
  let manifestPresent = false;
  try {
    await lstat(path.join(root, 'release-manifest.json')); manifestPresent = true; await verifyInstalledRelease(root);
    add('release-integrity', 'pass', 'Selected installed files match the local release manifest. This is not a publisher signature.');
  } catch (error) {
    const developmentTree = !manifestPresent && error?.code === 'ENOENT';
    add('release-integrity', developmentTree ? 'warning' : 'fail', developmentTree ? 'Development tree: no portable release manifest. Run full verification before packaging.' : 'Installed release integrity could not be verified. Stop and review the distribution.');
  }
  add('native-and-delivery', 'warning', 'Native clients, secure remote pairing, email/push destinations and device/live ATS acceptance remain unconfigured or unfinished.');
  return { format: 'job-monitor-doctor-v1', readyForLocalStartupReview: !checks.some(check => check.status === 'fail'), checks,
    boundary: 'Read-only prerequisite inspection, not application/DB authentication readiness, production recovery acceptance, package installation or permission to activate schedules. No secrets or configuration contents returned.' };
}