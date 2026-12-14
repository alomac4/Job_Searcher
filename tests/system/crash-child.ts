import { Store } from '../../packages/storage/src/index.js';
import { MonitoringWorker } from '../../apps/worker/src/worker.js';
import { amazonPage } from '../amazon-fixture.js';

const store = await Store.connect(process.env.TEST_MONGO_URI!, 'job_monitor_tests');
const mode = process.argv[2];
if (mode !== 'beforeCommit' && mode !== 'afterCommit' && mode !== 'claimed') throw new Error('Unknown crash test mode');
if (mode === 'claimed') {
  const run = await store.claim(new Date().toISOString());
  if (!run) throw new Error('No run to claim');
  process.stdout.write('CRASH_POINT\n');
  setInterval(() => {}, 1000);
} else {
  // Synthetic transport only when explicitly requested by the parent test; never contact Amazon in crash tests.
  const transport = process.env.TEST_AMAZON_JSON === '1' ? {
    resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async (url: URL) => ({ status: 200,
      headers: { 'content-type': 'application/json' }, body: amazonPage(Number(url.searchParams.get('offset')), 200) })
  } : undefined;
  const worker = new MonitoringWorker(store, { ...(transport ? { transport } : {}), failurePoint: async point => {
    if (point !== mode) return;
    process.stdout.write('CRASH_POINT\n');
    await new Promise<void>(() => {});
  } });
  await worker.tick(); await store.close();
}