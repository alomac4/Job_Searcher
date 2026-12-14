import { setTimeout } from 'node:timers/promises';
import { Store } from '../../../packages/storage/src/index.js';
import { runtimeConfig } from '../../../packages/domain/src/config.js';
import { MonitoringWorker } from './worker.js';

let store: Store | undefined;
let stopping = false;
process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });
try {
  const config = runtimeConfig();
  store = await Store.connect(config.uri, config.db);
  const worker = new MonitoringWorker(store, { ownerToken: config.token });
  console.log('Worker ready: synthetic imports or explicitly opted-in bounded employer pages; user-configured schedules.');
  while (!stopping) {
    try { await worker.tick(); }
    catch { console.error('Worker database check failed; retrying after next poll. No sensitive error payload logged.'); }
    if (!stopping) await setTimeout(1000);
  }
} catch { console.error('Worker startup failed. Check local database readiness/configuration.'); process.exitCode = 1; }
finally { await store?.close(); }