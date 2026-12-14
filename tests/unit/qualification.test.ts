import test from 'node:test';
import assert from 'node:assert/strict';
import { validateQualification, type QualificationInput } from '../../packages/research/src/qualification.js';
const now = '2026-10-25T22:00:00.000Z';
const draft = (): QualificationInput => ({ decision: 'undecided', ownership: { assessment: 'unknown', evidence: [] }, role: { assessment: 'unknown', evidence: [] }, hiring: { assessment: 'unknown', evidence: [] }, remote: { assessment: 'unknown', evidence: [] }, roleTerms: [], remoteCountry: 'US', notes: '' });
const evidence = () => ({ url: 'https://employer.example.com/careers', quote: 'Synthetic employer supports remote engineering in US.', observedAt: now });
test('qualification defaults unknown and requires bounded exact-origin dated evidence for assertions', () => {
  validateQualification(draft(), undefined, 'US', now); const value = draft(); value.role = { assessment: 'supported', evidence: [evidence()] };
  assert.throws(() => validateQualification(value, 'https://employer.example.com', 'US', now), /role terms/); value.roleTerms = ['engineer']; validateQualification(value, 'https://employer.example.com', 'US', now);
  value.role.evidence = []; assert.throws(() => validateQualification(value, 'https://employer.example.com', 'US', now), /requires/);
  value.role.evidence = Array(4).fill(evidence()); assert.throws(() => validateQualification(value, 'https://employer.example.com', 'US', now), /1–3/);
});
test('qualification never accepts external ATS, subdomains, private URLs or application/account evidence', () => {
  for (const url of ['https://other.example.com/careers', 'https://sub.employer.example.com/careers', 'https://boards.greenhouse.io/employer', 'http://127.0.0.1/', 'https://employer.example.com/apply/1', 'https://employer.example.com/login']) {
    const value = draft(); value.ownership = { assessment: 'supported', evidence: [{ ...evidence(), url }] }; assert.throws(() => validateQualification(value, 'https://employer.example.com', 'US', now), url);
  }
});
test('qualification dates, remote country and role criteria cannot silently imply eligibility', () => {
  const value = draft(); value.remote = { assessment: 'supported', evidence: [evidence()] }; value.remoteCountry = 'CA'; assert.throws(() => validateQualification(value, 'https://employer.example.com', 'US', now), /research country/);
  value.remoteCountry = 'US'; validateQualification(value, 'https://employer.example.com', 'US', now);
  for (const observedAt of ['2026-10-26T22:00:00.000Z', '2026-02-30T00:00:00.000Z', '2026-10-25', 'invalid']) { value.remote.evidence = [{ ...evidence(), observedAt }]; assert.throws(() => validateQualification(value, 'https://employer.example.com', 'US', now)); }
  value.remote = { assessment: 'unknown', evidence: [] }; value.roleTerms = ['Engineer', 'engineer']; assert.throws(() => validateQualification(value, 'https://employer.example.com', 'US', now), /Invalid qualification/);
});