import { useState } from 'react';
import type { Qualification } from '../../../packages/research/src/qualification';
import type { EvidenceCheck } from '../../../packages/research/src/evidence-check';
import type { Api } from './Talent';
export function EvidenceChecks({ projectId, candidateId, origin, careers, saved, checks, api, reload }: { projectId: string; candidateId: string; origin?: string; careers: string[]; saved: Qualification; checks: EvidenceCheck[]; api: Api; reload: () => Promise<void> }) {
  const [consent, setConsent] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  return <details><summary>Check saved quotes against approved static employer pages</summary><p>One explicit GET of the selected saved URL only. Requires separate exact-origin research approval. Only the homepage or already observed same-origin career links are eligible. No scripts, redirects, accounts, ATS, models or fallback. Quote presence does not verify your assessment, hiring, remote eligibility or publication age. Dynamic/hidden content may be unsupported; review the source yourself. No automatic assessment changes.</p>
    <label className="check"><input type="checkbox" checked={consent} disabled={busy} onChange={e => setConsent(e.target.checked)}/>Allow the selected saved quote check on this already approved employer origin</label>
    {error && <p role="alert">{error}</p>}
    {(['ownership', 'role', 'hiring', 'remote'] as const).flatMap(dimension => saved[dimension].evidence.map((evidence, evidenceIndex) => {
      const eligible = !!origin && (evidence.url === `${origin}/` || careers.includes(evidence.url));
      const check = checks.find(c => c.qualificationRevision === saved.revision && c.dimension === dimension && c.evidenceIndex === evidenceIndex);
      return <div className="run" key={`${dimension}:${evidenceIndex}`}><p>{dimension} quote {evidenceIndex + 1}: “{evidence.quote}” · {evidence.url}</p><p>{check ? `${check.result} at ${check.checkedAt}; static text check only.` : 'Not fetched/checked.'} {!eligible && 'Not eligible: approve this origin and select only its homepage or an observed career link.'}</p>
        <button disabled={busy || !consent || !eligible} onClick={() => { setBusy(true); setError(''); void api(`/research/${projectId}/evidence-check`, 'POST', { candidateId, dimension, evidenceIndex, expectedRevision: saved.revision, consent }).then(reload).catch(e => setError(e.message)).finally(() => setBusy(false)); }}>Check saved {dimension} quote {evidenceIndex + 1}</button></div>;
    }))}
  </details>;
}