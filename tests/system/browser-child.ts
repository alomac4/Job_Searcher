import { renderIsolated } from '../../packages/source-adapters/src/browser.js';
import { SafeTransport } from '../../packages/source-adapters/src/transport.js';
import type { Source } from '../../packages/domain/src/index.js';
const source: Source = { id: 'crash', employer: 'Synthetic crash fixture', origin: 'https://crash.example.com', careersPath: '/jobs', approved: true, ownershipEvidence: 'No real employer network', live: { adapter: 'browser-html', entryUrl: 'https://crash.example.com/jobs', paths: ['/jobs'] } };
const transport = new SafeTransport(source, AbortSignal.timeout(25000), { resolve: async () => [{ address: '8.8.8.8', family: 4 }], dispatch: async () => {
  console.log('BROWSER_STARTED');
  return { status: 200, headers: { 'content-type': 'text/html' }, body: '<html><body>Crash test: no job data</body></html>' };
} });
await renderIsolated(source, transport, source.live!.entryUrl);