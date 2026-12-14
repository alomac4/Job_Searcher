import { useState } from 'react';
import type { Qualification, QualificationInput, QualificationDimension } from '../../../packages/research/src/qualification';
import type { Api } from './Talent';
const dimensions: QualificationDimension[] = ['ownership', 'role', 'hiring', 'remote'];
const empty = (country: string): QualificationInput => ({ decision: 'undecided', ownership: { assessment: 'unknown', evidence: [] }, role: { assessment: 'unknown', evidence: [] }, hiring: { assessment: 'unknown', evidence: [] }, remote: { assessment: 'unknown', evidence: [] }, roleTerms: [], remoteCountry: country, notes: '' });
export function QualificationReview({ projectId, candidateId, name, country, saved, api, reload }: { projectId: string; candidateId: string; name: string; country: string; saved?: Qualification; api: Api; reload: () => Promise<void> }) {
  const [draft, setDraft] = useState<QualificationInput>(() => structuredClone(saved ?? empty(country))); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [roleTerms, setRoleTerms] = useState(saved?.roleTerms.join(', ') ?? '');
  const [opened, setOpened] = useState(false);
  const assessment = (dimension: QualificationDimension, change: Partial<QualificationInput[QualificationDimension]>) => setDraft(value => ({ ...value, [dimension]: { ...value[dimension], ...change } }));
  return <details onToggle={event => setOpened(event.currentTarget.open)}><summary>Record local qualification review for {name}</summary>{opened && <><p>Owner-entered evidence only; URLs below are saved as text, never visited. This cannot approve homepage research, establish independently verified hiring, enable monitoring, or change job matching. Unknown is the default. Evidence must use this exact employer origin. Do not enter personal resume/contact details here.</p>
    {saved && <p>Saved {saved.updatedAt} · search revision {saved.profileRevision} · recorded search titles: {saved.searchTitles.join(', ')}. Historical review, not guaranteed current eligibility.</p>}
    {error && <p role="alert">{error}</p>}
    <form onSubmit={event => { event.preventDefault(); if (busy) return; setBusy(true); setError(''); void (async () => {
      try { await api(`/research/${projectId}/qualification`, 'PUT', { candidateId, qualification: { decision: draft.decision, ownership: draft.ownership, role: draft.role, hiring: draft.hiring, remote: draft.remote, roleTerms: [...new Set(roleTerms.split(',').map(s => s.trim()).filter(Boolean))], remoteCountry: draft.remoteCountry, notes: draft.notes }, expectedRevision: saved?.revision ?? null }); await reload(); }
      catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    })(); }}>
      <label>Local review decision<select aria-label="Local review decision" disabled={busy} value={draft.decision} onChange={e => setDraft(v => ({ ...v, decision: e.target.value as QualificationInput['decision'] }))}><option value="undecided">Undecided</option><option value="keep-for-review">Keep for further review</option><option value="exclude-from-review">Exclude from further review (not a source rejection)</option></select></label>
      <label>Reviewed role terms<input disabled={busy} value={roleTerms} onChange={e => setRoleTerms(e.target.value)} maxLength={2000} placeholder="Terms assessed, not changes to your search"/></label>
      <label>Reviewed remote country<input disabled={busy} value={draft.remoteCountry} onChange={e => setDraft(v => ({ ...v, remoteCountry: e.target.value }))} maxLength={100}/></label><p>Non-unknown remote assessment must match the separately selected project country: {country || '(none selected)'}. Local presence is not remote eligibility.</p>
      {dimensions.map(dimension => <fieldset key={dimension}><legend>{dimension} evidence review</legend><label>{dimension} assessment<select aria-label={`${dimension} assessment`} disabled={busy} value={draft[dimension].assessment} onChange={e => assessment(dimension, { assessment: e.target.value as QualificationInput[QualificationDimension]['assessment'] })}><option value="unknown">Unknown</option><option value="supported">Supported by my quoted evidence</option><option value="not-supported">Not supported by my quoted evidence</option></select></label>
        {draft[dimension].evidence.map((entry, i) => <div className="run" key={i}>
          <label>{dimension} evidence URL {i + 1}<input aria-label={`${dimension} evidence URL ${i + 1}`} disabled={busy} value={entry.url} maxLength={2000} required onChange={e => assessment(dimension, { evidence: draft[dimension].evidence.map((v, n) => n === i ? { ...v, url: e.target.value } : v) })}/></label>
          <label>{dimension} evidence quote {i + 1}<textarea aria-label={`${dimension} evidence quote ${i + 1}`} disabled={busy} value={entry.quote} maxLength={2000} required rows={3} onChange={e => assessment(dimension, { evidence: draft[dimension].evidence.map((v, n) => n === i ? { ...v, quote: e.target.value } : v) })}/></label>
          <label>{dimension} evidence observed UTC {i + 1}<input aria-label={`${dimension} evidence observed UTC ${i + 1}`} disabled={busy} value={entry.observedAt} required placeholder="YYYY-MM-DDTHH:mm:ss.sssZ" onChange={e => assessment(dimension, { evidence: draft[dimension].evidence.map((v, n) => n === i ? { ...v, observedAt: e.target.value } : v) })}/></label>
          <button type="button" disabled={busy} onClick={() => assessment(dimension, { evidence: draft[dimension].evidence.filter((_, n) => n !== i) })}>Remove {dimension} evidence {i + 1}</button>
        </div>)}<button type="button" disabled={busy || draft[dimension].evidence.length >= 3} onClick={() => assessment(dimension, { evidence: [...draft[dimension].evidence, { url: '', quote: '', observedAt: '' }] })}>Add {dimension} evidence</button>
      </fieldset>)}
      <label>Local qualification notes<textarea disabled={busy} rows={3} value={draft.notes} maxLength={2000} onChange={e => setDraft(v => ({ ...v, notes: e.target.value }))}/></label>
      <button disabled={busy}>Save local qualification review</button>
    </form></>}
  </details>;
}