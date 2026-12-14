import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { collectRelease, createReleaseZip, readReleaseFile, sha256, verifyInstalledRelease, verifyReleaseZip } from './lib/release.mjs';
import { writePrivateBackupFile, readRecoveryFile } from '../dist/packages/storage/src/backup-files.js';

const root = fileURLToPath(new URL('../', import.meta.url)); const args = process.argv.slice(2);
try {
  if (args.length === 1 && args[0] === '--help') console.log('node scripts/release.mjs create --output ABSOLUTE_NEW_ZIP\nnode scripts/release.mjs inspect --file ABSOLUTE_ZIP\nnode scripts/release.mjs verify-installed\nCreate requires the current successful full source verifier. No .env loading, install, extraction, signing, network or DB access. Hashes provide integrity, not authenticity.');
  else if (args.length === 3 && args[0] === 'create' && args[1] === '--output' && path.isAbsolute(args[2]) && args[2].endsWith('.zip')) {
    const verification = JSON.parse(await readFile(path.join(root, '.local', 'verification.json'), 'utf8'));
    const { entries, manifest } = await collectRelease(root, verification); const bytes = createReleaseZip(entries);
    await writePrivateBackupFile(args[2], bytes); console.log(JSON.stringify({ file: args[2], bytes: bytes.length, sha256: sha256(bytes), sourceRevision: manifest.sourceRevision, files: manifest.files.length, label: 'Unsigned portable distribution; install dependencies separately. No private state included.' }, null, 2));
  } else if (args.length === 3 && args[0] === 'inspect' && args[1] === '--file' && path.isAbsolute(args[2])) {
    const bytes = await readRecoveryFile(args[2]); const { manifest } = verifyReleaseZip(bytes);
    console.log(JSON.stringify({ format: manifest.format, version: manifest.version, sourceRevision: manifest.sourceRevision, files: manifest.files.length, bytes: bytes.length, sha256: sha256(bytes), label: 'Payload hashes verified, not publisher authenticity or native/device acceptance.' }, null, 2));
  } else if (args.length === 1 && args[0] === 'verify-installed') {
    const manifest = await verifyInstalledRelease(root); console.log(JSON.stringify({ success: true, sourceRevision: manifest.sourceRevision, files: manifest.files.length, label: 'Installed payload matches local manifest; not a signature or private-data readiness check.' }, null, 2));
  } else { await readReleaseFile(root, 'package.json'); throw new Error('Invalid release command.'); }
} catch { console.error('Release operation refused. Check command syntax, absolute paths, current complete verification, build assets and no-overwrite destination. No secrets or raw exceptions printed.'); process.exitCode = 1; }