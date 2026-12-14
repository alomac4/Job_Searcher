import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRecoveryFile } from '../dist/packages/storage/src/backup-files.js';
import { Store } from '../dist/packages/storage/src/index.js';
import { runtimeConfig } from '../dist/packages/domain/src/config.js';
import { deviceListenHost, deviceOrigin, deviceTlsIdentity } from '../dist/packages/domain/src/device-transport.js';
import { buildDeviceGateway } from '../dist/apps/server/src/device-gateway.js';
const root = fileURLToPath(new URL('../', import.meta.url));
let store; let app;
try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log('node --env-file=.env scripts/device-gateway.mjs --confirm-read-only-tls --host PRIVATE_IPV4 --origin https://HOST:PORT --cert ABSOLUTE_PEM --key ABSOLUTE_KEY\nSeparate opt-in native-device read-only gateway. Never use owner token on clients. No wildcard binding, proxy, CORS, HTTP or automatic certificate/firewall setup.');
  } else {
    if (args.length !== 9 || args[0] !== '--confirm-read-only-tls' || args[1] !== '--host' || args[3] !== '--origin' || args[5] !== '--cert' || args[7] !== '--key') throw new Error();
    const host = deviceListenHost(args[2]); const origin = deviceOrigin(args[4]); const port = Number(origin.port || 443);
    if (port < 1024 || port > 65535 || !path.isAbsolute(args[6]) || !path.isAbsolute(args[8])) throw new Error();
    const cert = await readRecoveryFile(args[6]); const key = await readRecoveryFile(args[8]);
    if (cert.length > 32768 || key.length > 32768) throw new Error();
    const identity = deviceTlsIdentity(cert, key, origin.origin); const config = runtimeConfig();
    store = await Store.connect(config.uri, config.db); app = await buildDeviceGateway(store, config.token, { origin: origin.origin, cert, key }); key.fill(0);
    let closing = false; const close = async () => { if (closing) return; closing = true; await app.close(); await store.close(); };
    process.once('SIGINT', () => { void close(); }); process.once('SIGTERM', () => { void close(); });
    await app.listen({ host, port });
    console.log(JSON.stringify({ origin: origin.origin, listenHost: host, certificateFingerprint: identity.fingerprint, scope: 'profile-reports-read-v1', installation: root,
      boundary: 'Explicit TLS read-only gateway, not native-client/device acceptance. Share certificate/fingerprint over a trusted separate channel; never port-forward the owner API.' }, null, 2));
  }
} catch { await app?.close().catch(() => {}); await store?.close().catch(() => {}); console.error('Device gateway refused. Check explicit TLS identity, private interface, port, local database and owner configuration. No secret/error payload printed.'); process.exitCode = 1; }