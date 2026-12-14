import { profileInput } from './helpers.js';

export function amazonInput() {
  const input = profileInput();
  input.sources = [{ id: 'amazon', employer: 'Amazon', origin: 'https://www.amazon.jobs', careersPath: '/en',
    ownershipEvidence: 'Synthetic contract test; real network disabled by injected transport', approved: true,
    live: { adapter: 'amazon-json', entryUrl: 'https://www.amazon.jobs/en/search.json?base_query=engineer&normalized_country_code%5B%5D=USA&offset=0&result_limit=10&sort=recent', paths: ['/en/search.json'] } }];
  return input;
}
/** Synthetic contract matching observed public JSON fields; not actual employer job content. */
export function amazonJob(id = '100', changes: Record<string, unknown> = {}): Record<string, unknown> {
  return { id_icims: id, title: 'Software Engineer', job_path: `/en/jobs/${id}/software-engineer`, description: '<p>Build TypeScript services.</p>',
    basic_qualifications: '<p>Testing experience.</p>', preferred_qualifications: '<p>Distributed systems.</p>', description_short: 'Truncated',
    locations: ['{"city":"Chicago","countryIso2a":"US","type":"ONSITE"}', '{"city":"Seattle","countryIso2a":"US","type":"ONSITE"}'],
    posted_date: 'October 26, 2026', updated_time: '1 minute', url_next_step: 'https://account.amazon.com/apply', ...changes };
}
export function amazonPage(offset = 0, hits = 200, changes?: Record<string, unknown>): string {
  return JSON.stringify({ error: null, hits, jobs: Array.from({ length: Math.max(0, Math.min(10, hits - offset)) }, (_, index) => amazonJob(String(offset + index + 100))), ...changes });
}