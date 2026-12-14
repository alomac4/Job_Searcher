import { Store } from '../../../packages/storage/src/index.js';
import { runtimeConfig } from '../../../packages/domain/src/config.js';
import { buildApp } from './app.js';

let store: Store | undefined;
try {
  const config = runtimeConfig();
  store = await Store.connect(config.uri, config.db);
  const app = await buildApp(store, config.token);
  let closing = false;
  const close = async () => { if (closing) return; closing = true; await app.close(); await store?.close(); };
  process.once('SIGINT', () => { void close(); }); process.once('SIGTERM', () => { void close(); });
  await app.listen({ host: '127.0.0.1', port: config.port });
  console.log(`Job Monitor dashboard and authenticated API listening on 127.0.0.1:${config.port}. Live sources run only when explicitly configured.`);
} catch { await store?.close(); console.error('Server startup failed. Check local database readiness, port and configuration.'); process.exitCode = 1; }