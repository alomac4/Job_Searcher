import { randomUUID } from 'node:crypto';
import { ConflictError, InputError } from '../../domain/src/index.js';
import { APPLICATION_FIELD_NAMES, validateApplicationValues, type ApplicationField, type ApplicationValues } from './application.js';
import type { AutofillReview, AutofillScan, AutofillSelection } from './autofill-page.js';

export interface ContactSnapshot { fields: ApplicationValues | null; revision: string | null }
export interface AutofillContacts {
  read(profileId: string): Promise<ContactSnapshot>;
  metadata(profileId: string): Promise<{ revision: string | null }>;
}
/** Only a trusted host may supply this port. Never expose it as a page-global
 * privileged bridge. scan/state are data-only; values are passed only after
 * explicit confirmation, immediately before writing into an isolated world. */
export interface AutofillPagePort {
  scan(): Promise<AutofillScan>;
  state(): Promise<{ pageId: string; url: string }>;
  review(pageId: string, selections: AutofillSelection[], values: ApplicationValues): Promise<AutofillReview>;
  fill(reviewId: string, confirmed: boolean): Promise<{ filled: number; submitted: false; needsNewPageReview: true }>;
  invalidate(): Promise<void>;
}
export interface ContactFillReview {
  id: string; profileId: string; contactRevision: string; pageId: string; url: string; expiresAt: number;
  fields: { id: string; field: ApplicationField; label: string; value: string }[];
  disclosure: string;
}
export const AUTOFILL_DISCLOSURE = 'Filling shares the selected contact values with this page. Page scripts may read or transmit them immediately. This does not submit an application; partial filling cannot be rolled back reliably.';
interface Scope { profileId: string; contactRevision: string; url: string; pageId: string; epoch: number }
interface Pending { review: ContactFillReview; scope: Scope }
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
function exactUrl(input: string) {
  if (typeof input !== 'string' || input.length > 4096) throw new InputError('Review an exact HTTPS application URL.');
  let target: URL; try { target = new URL(input); } catch { throw new InputError('Review an exact HTTPS application URL.'); }
  if (target.protocol !== 'https:' || target.username || target.password || target.href !== input) throw new InputError('Review an exact HTTPS application URL without credentials.');
  return target.href;
}
/** Privileged, process-local coordinator contract; no server route, navigation,
 * native framework, remote transport or background filling is installed. One
 * coordinator belongs to one trusted browser view, not one whole workspace. */
export class ContactAutofillSession {
  private epoch = 0;
  private scope: Scope | null = null;
  private pending: Pending | null = null;
  private busy = false;
  private cancellations = 0;
  private disposed = false;
  constructor(private readonly contacts: AutofillContacts, private readonly page: AutofillPagePort, private readonly clock = () => Date.now()) {}
  private assertLive(scope: Scope) {
    if (this.disposed || this.scope !== scope || this.epoch !== scope.epoch) throw new ConflictError('Autofill scope changed. Review the current profile and page again.');
  }
  private async current(scope: Scope, pageId: string) {
    this.assertLive(scope); const state = await this.page.state(); this.assertLive(scope);
    if (scope.pageId !== pageId || state.pageId !== pageId || state.url !== scope.url) throw new ConflictError('Application page changed. Scan and review again.');
  }
  private async revision(scope: Scope) {
    this.assertLive(scope); const current = await this.contacts.metadata(scope.profileId); this.assertLive(scope);
    if (current.revision !== scope.contactRevision) throw new ConflictError('Saved application contacts changed or were deleted. Review the latest revision.');
  }
  async begin(input: { profileId: string; contactRevision: string; url: string; confirmed: boolean }) {
    if (this.busy || this.cancellations || this.disposed) throw new ConflictError('Autofill session is busy or closed.');
    if (!input || !identifier(input.profileId) || !identifier(input.contactRevision) || input.confirmed !== true) throw new InputError('Explicitly select the profile, saved contact revision and exact page.');
    const url = exactUrl(input.url); this.pending = null; this.candidates = [];
    const scope: Scope = { profileId: input.profileId, contactRevision: input.contactRevision, url, pageId: '', epoch: ++this.epoch };
    this.scope = scope; this.busy = true;
    try {
      await this.page.invalidate(); this.assertLive(scope); await this.revision(scope);
      const scan = await this.page.scan(); this.assertLive(scope);
      if (!scan || scan.url !== url || !identifier(scan.pageId) || !Array.isArray(scan.candidates) || scan.candidates.length > 10) throw new InputError('Unsupported or changed application page snapshot.');
      const ids = new Set<string>(); const fields = new Set<ApplicationField>();
      for (const candidate of scan.candidates) {
        if (!candidate || !identifier(candidate.id) || !APPLICATION_FIELD_NAMES.includes(candidate.field) || ids.has(candidate.id) || fields.has(candidate.field)
          || typeof candidate.label !== 'string' || candidate.label.length > 200 || typeof candidate.evidence !== 'string' || candidate.evidence.length > 200) throw new InputError('Ambiguous or invalid application page candidates.');
        ids.add(candidate.id); fields.add(candidate.field);
      }
      scope.pageId = scan.pageId; await this.current(scope, scan.pageId); await this.revision(scope);
      this.candidates = structuredClone(scan.candidates);
      return structuredClone(scan);
    } catch (error) { if (this.scope === scope) { this.scope = null; this.epoch++; } throw error; }
    finally { this.busy = false; }
  }
  async prepare(pageId: string, selections: AutofillSelection[]): Promise<ContactFillReview> {
    const scope = this.scope;
    if (this.busy || this.cancellations || !scope || this.disposed) throw new ConflictError('Select and scan the current application page first.');
    // Replacing a review immediately revokes the previous one, including when
    // the replacement request fails. No values go to the page during preparation.
    this.pending = null; this.busy = true;
    try {
      if (!identifier(pageId) || !Array.isArray(selections) || !selections.length || selections.length > 10) throw new InputError('Select contact fields from the current page scan.');
      const choices = structuredClone(selections);
      await this.current(scope, pageId);
      const saved = await this.contacts.read(scope.profileId); this.assertLive(scope);
      if (saved.revision !== scope.contactRevision || !saved.fields) throw new ConflictError('Saved application contacts changed or were deleted.');
      const values = validateApplicationValues(saved.fields); const ids = new Set<string>(); const fields = new Set<ApplicationField>();
      const selected: ContactFillReview['fields'] = [];
      // Candidate identity is retained from begin, not trusted from a UI's
      // arbitrary id/field pairing. The page will independently check it too.
      for (const selection of choices) {
        const candidate = this.candidates.find(candidate => candidate.id === selection.id && candidate.field === selection.field);
        if (!candidate || ids.has(selection.id) || fields.has(selection.field) || !values[selection.field]) throw new InputError('Unknown, repeated or unsaved contact field.');
        ids.add(selection.id); fields.add(selection.field); selected.push({ id: candidate.id, field: candidate.field, label: candidate.label, value: values[selection.field]! });
      }
      await this.revision(scope); await this.current(scope, pageId);
      const review: ContactFillReview = { id: randomUUID(), profileId: scope.profileId, contactRevision: scope.contactRevision, pageId, url: scope.url,
        expiresAt: this.clock() + 120000, fields: selected, disclosure: AUTOFILL_DISCLOSURE };
      this.pending = { review: structuredClone(review), scope }; return review;
    } finally { this.busy = false; }
  }
  private candidates: AutofillScan['candidates'] = [];
  async fill(reviewId: string, confirmed: boolean, disclosureConfirmed: boolean) {
    if (confirmed !== true || disclosureConfirmed !== true) throw new InputError('Confirm the exact contact review and page data-sharing disclosure.');
    if (this.busy || this.cancellations || !this.pending || this.pending.review.id !== reviewId || this.disposed) throw new ConflictError('No current one-time contact review.');
    const pending = this.pending; this.pending = null; this.busy = true;
    const { scope, review } = pending;
    try {
      if (this.clock() >= review.expiresAt) throw new ConflictError('Contact review expired. Review again.');
      await this.current(scope, review.pageId); await this.revision(scope);
      const selected = review.fields.map(({ id, field }) => ({ id, field }));
      const values = Object.fromEntries(review.fields.map(({ field, value }) => [field, value])) as ApplicationValues;
      const prepared = await this.page.review(review.pageId, selected, values); this.assertLive(scope);
      if (!prepared || !identifier(prepared.reviewId) || prepared.pageId !== review.pageId || prepared.url !== scope.url || JSON.stringify(prepared.fields) !== JSON.stringify(review.fields)) throw new ConflictError('Page review did not match the trusted contact review.');
      await this.revision(scope); await this.current(scope, review.pageId);
      if (this.clock() >= review.expiresAt) throw new ConflictError('Contact review expired. Review again.');
      // The final revision/epoch check is immediately before dispatch. A native
      // port must also fence its own navigation generation when executing fill.
      const result = await this.page.fill(prepared.reviewId, true); this.assertLive(scope);
      if (!result || result.submitted !== false || result.needsNewPageReview !== true || result.filled !== selected.length) throw new ConflictError('Page did not confirm the selected contact writes. Inspect the page; do not retry automatically.');
      return result;
    } finally {
      this.scope = null; this.candidates = []; this.epoch++;
      try { await this.page.invalidate(); } finally { this.busy = false; }
    }
  }
  async cancel() {
    this.pending = null; this.scope = null; this.candidates = []; this.epoch++;
    this.cancellations++;
    try { await this.page.invalidate(); } finally { this.cancellations--; }
  }
  async close() { this.disposed = true; await this.cancel(); }
}