import { InputError, employerOrigin, publicUrl } from '../../domain/src/index.js';

export const QUALIFICATION_DIMENSIONS = ['ownership', 'role', 'hiring', 'remote'] as const;
export type QualificationDimension = typeof QUALIFICATION_DIMENSIONS[number];
export interface QualificationEvidence { url: string; quote: string; observedAt: string }
export interface QualificationAssessment { assessment: 'unknown' | 'supported' | 'not-supported'; evidence: QualificationEvidence[] }
export interface QualificationInput {
  decision: 'undecided' | 'keep-for-review' | 'exclude-from-review';
  ownership: QualificationAssessment; role: QualificationAssessment; hiring: QualificationAssessment; remote: QualificationAssessment;
  roleTerms: string[]; remoteCountry: string; notes: string;
}
export interface Qualification extends QualificationInput {
  revision: string; updatedAt: string; profileRevision: number; searchTitles: string[];
  basis: 'owner-entered-evidence-not-independently-fetched';
}
export function validateQualification(value: QualificationInput, website: string | undefined, projectRemoteCountry: string, now: string): void {
  if (!value || !['undecided', 'keep-for-review', 'exclude-from-review'].includes(value.decision)
    || typeof value.notes !== 'string' || value.notes.length > 2000 || /\u0000/.test(value.notes)
    || !Array.isArray(value.roleTerms) || value.roleTerms.length > 20 || new Set(value.roleTerms.map(s => typeof s === 'string' ? s.toLowerCase() : s)).size !== value.roleTerms.length
    || value.roleTerms.some(s => typeof s !== 'string' || !s.trim() || s.length > 100)
    || typeof value.remoteCountry !== 'string' || value.remoteCountry.length > 100 || !Number.isFinite(Date.parse(now))) throw new InputError('Invalid qualification review. Use bounded criteria and owner-entered evidence.');
  let origin: string | undefined; if (website) { origin = publicUrl(website).origin; employerOrigin(origin); }
  for (const dimension of QUALIFICATION_DIMENSIONS) {
    const item = value[dimension];
    if (!item || !['unknown', 'supported', 'not-supported'].includes(item.assessment) || !Array.isArray(item.evidence) || item.evidence.length > 3
      || (item.assessment !== 'unknown' && !item.evidence.length)) throw new InputError('Each supported/not-supported assessment requires 1–3 employer-origin evidence quotes. Unknown is the safe default.');
    for (const evidence of item.evidence) {
      if (!evidence || typeof evidence.url !== 'string' || evidence.url.length > 2000 || typeof evidence.quote !== 'string' || evidence.quote.trim().length < 10 || evidence.quote.length > 2000 || /\u0000/.test(evidence.quote)
        || typeof evidence.observedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(evidence.observedAt) || !Number.isFinite(Date.parse(evidence.observedAt))
        || new Date(evidence.observedAt).toISOString() !== evidence.observedAt || Date.parse(evidence.observedAt) > Date.parse(now)) throw new InputError('Evidence requires a literal quote and valid non-future UTC observation time. Observation time is not publication proof.');
      const url = publicUrl(evidence.url); employerOrigin(url.origin);
      if (!origin || url.origin !== origin || /\/(?:apply|auth|login|account)(?:\/|$)/i.test(url.pathname)) throw new InputError('Evidence URLs must use the exact candidate employer origin, not ATS/applications/accounts. URLs are recorded only, never fetched.');
    }
  }
  if (value.role.assessment !== 'unknown' && !value.roleTerms.length) throw new InputError('Record the role terms you assessed; they do not alter matching settings.');
  if (value.remote.assessment !== 'unknown' && (!value.remoteCountry.trim() || value.remoteCountry.trim().toLowerCase() !== projectRemoteCountry.trim().toLowerCase())) throw new InputError('Remote assessment must name the separately selected research country exactly. Local presence does not establish remote eligibility.');
}