import { DeviceVault } from '../dist/packages/storage/src/device-vault.js';
import { deviceSecret } from '../dist/packages/storage/src/device-pairings.js';
import { buildDeviceCompanion } from '../dist/apps/server/src/device-companion.js';
let app;
try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') console.log('node scripts/device-companion.mjs --vault ABSOLUTE_PROTECTED_FILE --port LOCAL_PORT --confirm-local-reader\nWindows DPAPI vault only. Local token printed once to this terminal, never in URL/storage. Open loopback address yourself. No browser auto-launch, owner token, enrollment or employer actions.');
  else {
    if (args.length !== 5 || args[0] !== '--vault' || args[2] !== '--port' || args[4] !== '--confirm-local-reader' || !/^\d{4,5}$/.test(args[3])) throw new Error();
    const port = Number(args[3]); if (port < 1024 || port > 65535) throw new Error();
    const credential = await new DeviceVault().read(args[1]); const token = deviceSecret(); app = await buildDeviceCompanion(credential, token);
    await app.listen({ host: '127.0.0.1', port });
    let closing = false; const close = async () => { if (closing) return; closing = true; await app.close(); };
    process.once('SIGINT', () => void close()); process.once('SIGTERM', () => void close());
    console.log(`Local reader: http://127.0.0.1:${port}\nLocal reader token (private, memory only): ${token}\nNot the owner/device token. Do not share terminal output. Disconnect locks until restart. No native-app or production acceptance claimed.`);
  }
} catch { await app?.close().catch(() => {}); console.error('Companion startup refused. Check protected vault, current Windows account, pinned TLS identity and local port. No plaintext fallback or raw credential error.'); process.exitCode = 1; }