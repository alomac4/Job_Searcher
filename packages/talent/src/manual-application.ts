import { APPLICATION_FIELDS, validateApplicationSelection, validateApplicationValues, type ApplicationField, type ApplicationValues } from './application.js';

export interface ManualApplicationTarget { employerJobId: string; title: string; applyUrl: string }
export interface ManualContactPort {
  selected(profileId: string, fields: ApplicationField[], revision: string): Promise<{ fields: ApplicationValues; revision: string }>;
  metadata(profileId: string): Promise<{ revision: string | null }>;
}
export interface ManualContactReview { id: string; profileId: string; target: ManualApplicationTarget; revision: string; expiresAt: number; fields: ApplicationValues }
export const MANUAL_CONTACT_DISCLOSURE = 'Load only the selected saved contact fields into this local review. Copying later places a value on the system clipboard, where other apps or clipboard history may read or retain it. Pasting into an employer page may share it immediately. No employer page is opened, filled or submitted by this panel.';
export function manualApplicationTarget(input: ManualApplicationTarget): ManualApplicationTarget {
  if (!input || typeof input.employerJobId !== 'string' || !input.employerJobId.trim() || input.employerJobId.length > 500 || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 500
    || typeof input.applyUrl !== 'string' || input.applyUrl.length > 4096) throw new Error('Choose a job with a supported HTTPS application link.');
  let url: URL; try { url = new URL(input.applyUrl); } catch { throw new Error('Choose a job with a supported HTTPS application link.'); }
  if (url.protocol !== 'https:' || url.username || url.password || /[\u0000-\u001f\u007f]/.test(input.applyUrl)) throw new Error('Choose a job with a supported HTTPS application link.');
  return { employerJobId: input.employerJobId, title: input.title, applyUrl: url.href };
}
/** Browser-memory manual preparation, not a native bridge, page agent or form
 * writer. The injected clipboard writer must be called only from a user action.
 * Revision checks cannot atomically fence another process or recall clipboard. */
export class ManualContactSession {
  private epoch = 0;
  private pending: ManualContactReview | null = null;
  private busy = false;
  private closed = false;
  readonly target: ManualApplicationTarget;
  constructor(readonly profileId: string, target: ManualApplicationTarget, private readonly contacts: ManualContactPort, private readonly clock = () => Date.now(), private readonly id: () => string = () => crypto.randomUUID()) {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(profileId)) throw new Error('Select a search profile.'); this.target = manualApplicationTarget(target);
  }
  invalidate() { this.epoch++; this.pending = null; }
  close() { this.closed = true; this.invalidate(); }
  private live(epoch: number) { if (this.closed || epoch !== this.epoch) throw new Error('Application review changed or closed. Review again.'); }
  async prepare(selection: unknown, revision: string, confirmed: boolean): Promise<ManualContactReview> {
    if (this.busy || this.closed) throw new Error('Application review is busy or closed.');
    this.invalidate();
    if (confirmed !== true || typeof revision !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(revision)) throw new Error('Confirm selected contact disclosure using the current saved revision.');
    const names = validateApplicationSelection(selection); const epoch = this.epoch; this.busy = true;
    try {
      const saved = await this.contacts.selected(this.profileId, names, revision); this.live(epoch);
      const fields = validateApplicationValues(saved.fields);
      if (saved.revision !== revision || Object.keys(fields).length !== names.length || names.some(name => !Object.hasOwn(fields, name))) throw new Error('Unexpected contact selection or revision. Reload before reviewing.');
      const latest = await this.contacts.metadata(this.profileId); this.live(epoch);
      if (latest.revision !== revision) throw new Error('Saved application contacts changed or were deleted. Reload before reviewing.');
      const review = { id: this.id(), profileId: this.profileId, target: { ...this.target }, revision, expiresAt: this.clock() + 120000, fields };
      this.pending = structuredClone(review); return structuredClone(review);
    } finally { this.busy = false; }
  }
  async copy(reviewId: string, field: ApplicationField, confirmed: boolean, write: (value: string) => Promise<void>): Promise<void> {
    if (this.busy || this.closed) throw new Error('Application review is busy or closed.');
    const review = this.pending; this.pending = null; // Every attempt consumes consent, including clipboard refusal.
    if (!review || review.id !== reviewId || confirmed !== true || this.clock() >= review.expiresAt || !Object.hasOwn(APPLICATION_FIELDS, field) || !Object.hasOwn(review.fields, field)) throw new Error('Review expired or confirmation missing. Review selected contacts again.');
    const epoch = this.epoch; this.busy = true;
    try {
      const latest = await this.contacts.metadata(this.profileId); this.live(epoch);
      if (latest.revision !== review.revision) throw new Error('Saved application contacts changed or were deleted. Reload before copying.');
      if (this.clock() >= review.expiresAt) throw new Error('Review expired. Review selected contacts again.');
      await write(review.fields[field]!); this.live(epoch);
    } finally { this.busy = false; }
  }
}