import type { InventoryOptions } from '../packages/research/src/inventory-policy.js';
import { profileInput } from './helpers.js';
export function inventoryInput() {
  const input = profileInput(); input.sources[0]!.live = { adapter: 'structured-html', entryUrl: 'https://acme.example.com/careers', paths: ['/careers'] }; return input;
}
export const options = (changes: Partial<InventoryOptions> = {}): InventoryOptions => ({ sourceId: 'acme', consent: true, requestKey: 'inventory-test', maxRequests: 1000, maxBytes: 100_000_000,
  dynamic: false, intervalMinutes: null, delegated: [], ...changes });
export const posting = (id: number, extra: Record<string, unknown> = {}) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', identifier: { value: `J-${id}` }, url: `/careers/jobs/J-${id}`,
  title: id % 2 ? 'Accountant' : 'Software Engineer', description: `<p>Full TypeScript SQL role ${id}.</p><p>Complete closing notice.</p>`, jobLocation: { address: { addressLocality: 'Chicago', addressCountry: 'US' } }, ...extra })}</script>`;
export const response = (body: string, contentType = 'text/html') => ({ status: 200, headers: { 'content-type': contentType }, body });
export const resolvePublic = async () => [{ address: '8.8.8.8', family: 4 }];