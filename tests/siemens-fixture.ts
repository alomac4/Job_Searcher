import { profileInput } from './helpers.js';

export function siemensInput() {
  const input = profileInput();
  input.sources = [{ id: 'siemens', employer: 'Siemens', origin: 'https://jobs.siemens.com', careersPath: '/en_US/externaljobs',
    ownershipEvidence: 'Offline test source attestation; no permission to dispatch real requests', approved: true,
    live: { adapter: 'siemens-static', entryUrl: 'https://jobs.siemens.com/en_US/externaljobs/SearchJobs/?folderOffset=0',
      paths: ['/en_US/externaljobs/SearchJobs', '/en_US/externaljobs/JobDetail'] } }];
  return input;
}
/** Synthetic markup matching observed field structure; not a copied real vacancy or live evidence. */
export function siemensDetail(id = '526994', options: { workMode?: string; description?: string; fields?: string } = {}): string {
  const field = (label: string, value: string, cls = '') => `<div class="article__content__view__field ${cls}">
    ${label ? `<div class="article__content__view__field__label">${label}</div>` : ''}<div class="article__content__view__field__value">${value}</div></div>`;
  return `<h3 class="section__header__text__title">Software Engineer &ndash; Controls</h3>
    ${field('Job ID', id)}${field('Posted since', '26-Oct-2026')}${field('Work mode', options.workMode ?? 'Office/Site only')}
    ${field('Any Siemens location in', '<ul><li>Goa - India</li><li>Maharashtra - India</li></ul>', 'tf_locations')}
    ${field('', options.description ?? '<div><h4>Responsibilities</h4><ul><li>Build TypeScript services.</li><li>Maintain systems.</li></ul><h4>Qualifications</h4><p>Testing &amp; teamwork.</p></div>', 'tf_replaceFieldVideoTokens')}
    ${options.fields ?? ''}<a href="/en_US/externaljobs/ApplicationMethods?folderId=${id}">Apply</a>
    <script>fetch('https://external.example/api')</script><iframe src="http://127.0.0.1"></iframe>`;
}
export const siemensSearch = `<a aria-label="Go to Next Page, Number 2" href="/en_US/externaljobs/SearchJobs/?folderOffset=6&amp;folderRecordsPerPage=6">Next &gt;&gt;</a>
  <a href="/en_US/externaljobs/JobDetail/527014">First job</a><a href="/en_US/externaljobs/JobDetail/526994">Second job</a>
  <a href="/en_US/externaljobs/JobDetail/526994">Learn more</a><a href="/en_US/externaljobs/ApplicationMethods?folderId=526994">Apply</a>`;