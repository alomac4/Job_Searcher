import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

// Explicit developer-only acquisition. Never imported by the app; no npm lifecycle scripts.
if (!process.argv.includes('--approved-synthetic-only')) throw new Error('Explicit isolated acquisition approval required.');
const revision = '0a36fefeb913055c8c7a1a29b63d82b96b2e841a';
const directory = path.resolve('.local/chatgpt-057-sdk');
const root = path.join(directory, `sign-in-with-chatgpt-devkit-${revision}`);
const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
const names = ['jose', 'openai', 'proper-lockfile', 'graceful-fs', 'retry', 'signal-exit', '@types/proper-lockfile', '@types/retry'];
const inventory = [];
function tar(args) {
  const result = spawnSync('tar', args, { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0) throw new Error('Archive inspection/extraction failed.');
  return result.stdout;
}
for (const name of names) {
  const entry = lock.packages[`node_modules/${name}`];
  if (!entry || entry.hasInstallScript || !entry.resolved.startsWith('https://registry.npmjs.org/') || !entry.integrity.startsWith('sha512-')) throw new Error('Unreviewed dependency metadata.');
  const response = await fetch(entry.resolved, { signal: AbortSignal.timeout(60000), redirect: 'error' });
  if (!response.ok) throw new Error(`Archive acquisition failed: ${name} (${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 20_000_000 || `sha512-${createHash('sha512').update(bytes).digest('base64')}` !== entry.integrity) throw new Error('Archive integrity/size mismatch.');
  const archive = path.join(directory, `${name.replaceAll('/', '-')}.tgz`);
  await writeFile(archive, bytes);
  const listing = tar(['-tf', archive]).trim().split(/\r?\n/);
  const detailed = tar(['-tvf', archive]);
  if (listing.some(file => !/^(package|proper-lockfile|retry)\//.test(file) || /(^|\/)\.\.(\/|$)|\\|:/.test(file)) || detailed.trim().split(/\r?\n/).some(line => !/^[-d]/.test(line))) throw new Error('Unsafe archive entry.');
  const target = path.join(root, 'node_modules', name);
  await mkdir(target, { recursive: true });
  tar(['-xf', archive, '-C', target, '--strip-components=1']);
  const metadata = JSON.parse(await readFile(path.join(target, 'package.json'), 'utf8'));
  if (metadata.name !== name || metadata.version !== entry.version || ['preinstall', 'install', 'postinstall', 'prepare'].some(key => metadata.scripts?.[key])) throw new Error('Archive identity/lifecycle review failed. Stop before execution.');
  const notices = (await readdir(target)).filter(file => /^(licen[cs]e|notice|copying)/i.test(file));
  if (!notices.length) throw new Error('Missing package license.');
  const noticeHashes = [];
  for (const file of notices) noticeHashes.push({ file, sha256: createHash('sha256').update(await readFile(path.join(target, file))).digest('hex') });
  inventory.push({ name, version: metadata.version, integrity: entry.integrity, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, license: metadata.license, scripts: metadata.scripts ?? {}, dependencies: metadata.dependencies ?? {}, notices: noticeHashes });
  await writeFile(path.join(directory, 'installed-inventory.json'), JSON.stringify({ revision, lifecycleScriptsExecuted: false, inventory }, null, 2));
  console.log(`Verified isolated archive: ${name}@${entry.version}`);
}
for (const item of inventory) for (const dependency of Object.keys(item.dependencies)) if (!names.includes(dependency)) throw new Error('Unreviewed transitive dependency.');
console.log('Reviewed dependency closure acquired; no SDK imported or executed by acquisition.');