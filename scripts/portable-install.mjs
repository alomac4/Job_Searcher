import { installPortable } from './lib/portable-install.mjs';

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') console.log('node scripts/portable-install.mjs --archive ABSOLUTE_ZIP --destination ABSOLUTE_NEW_DIRECTORY --sha256 TRUSTED_LOWERCASE_64_HEX --confirm-new-install\nRun from a trusted existing tool installation with dependencies. Obtain the full digest separately through a trusted channel. Use canonical local-disk paths; Windows UNC/device paths are refused. Verifies before reserving a new directory; never merges, overwrites, deletes or starts services. Requires Node 24. Windows ACL setup uses whoami/icacls. No dependency download, .env copy, database setup, firewall or service changes. A failed write leaves the reserved partial directory for manual review. Not a signed/native installer or publisher authenticity check.');
  else {
    if (args.length !== 7 || args[0] !== '--archive' || args[2] !== '--destination' || args[4] !== '--sha256' || args[6] !== '--confirm-new-install') throw new Error();
    console.log(JSON.stringify(await installPortable({ archive: args[1], destination: args[3], expectedSha256: args[5], confirmed: true }), null, 2));
  }
} catch { console.error('Portable installation refused. Check trusted archive digest, absolute regular paths, Node 24 and a new destination under an existing private parent. Existing state is not merged or removed; inspect any partial new directory manually. No raw exception or private data printed.'); process.exitCode = 1; }