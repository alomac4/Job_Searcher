import { useEffect, useRef, useState } from 'react';
import { APPLICATION_FIELDS, APPLICATION_FIELD_NAMES, type ApplicationField, type ApplicationValues } from '../../../packages/talent/src/application';
import { resumeFieldSuggestions } from '../../../packages/talent/src/fields';
import type { Api } from './Talent';

interface Saved { fields: ApplicationValues | null; revision: string | null; updatedAt: string | null }
export function ApplicationProfile({ profileId, api, resumeText }: { profileId: string; api: Api; resumeText: string }) {
  const [fields, setFields] = useState<ApplicationValues>({}); const [revision, setRevision] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false); const [loading, setLoading] = useState(true); const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false); const [error, setError] = useState(''); const [message, setMessage] = useState('');
  const [attempt, setAttempt] = useState(0); const [snapshot, setSnapshot] = useState<string | null>(null); const epoch = useRef(0);
  const blocked = useRef(false);
  const suggestions = snapshot === resumeText ? resumeFieldSuggestions(resumeText) : [];
  useEffect(() => {
    const generation = ++epoch.current; let live = true;
    blocked.current = false;
    setLoading(true); setLoaded(false); setFields({}); setRevision(null); setConfirmed(false); setSnapshot(null); setMessage(''); setError(''); setBusy(false);
    void api<Saved>(`/profiles/${profileId}/application-profile`).then(saved => {
      if (!live || generation !== epoch.current) return; setFields(saved.fields ?? {}); setRevision(saved.revision); setLoaded(true);
    }).catch(async e => {
      if (!live || generation !== epoch.current) return; setError((e as Error).message);
      try { const metadata = await api<{ revision: string | null }>(`/profiles/${profileId}/application-profile/metadata`); if (live && generation === epoch.current) setRevision(metadata.revision); }
      catch { /* No destructive fallback on unreadable metadata. */ }
    }).finally(() => { if (live && generation === epoch.current) setLoading(false); });
    return () => { live = false; epoch.current++; };
  }, [api, profileId, attempt]);
  useEffect(() => {
    const hide = () => { epoch.current++; blocked.current = true; setFields({}); setRevision(null); setConfirmed(false); setSnapshot(null); setLoaded(false); setLoading(false); setBusy(false); setError(''); setMessage('Contact editor locked after hiding. Reload application contacts to edit again; an already dispatched save or deletion cannot be recalled.'); };
    const visibility = () => { if (document.visibilityState !== 'visible') hide(); };
    window.addEventListener('pagehide', hide); document.addEventListener('visibilitychange', visibility);
    return () => { window.removeEventListener('pagehide', hide); document.removeEventListener('visibilitychange', visibility); };
  }, []);
  function edit(field: ApplicationField, value: string) { setFields(current => ({ ...current, [field]: value })); setConfirmed(false); setMessage(''); }
  async function action(fn: () => Promise<void>) {
    const generation = epoch.current; setBusy(true); setError(''); setMessage('');
    try { await fn(); } catch (e) { if (generation === epoch.current) setError((e as Error).message); }
    finally { if (generation === epoch.current) setBusy(false); }
  }
  return <section className="card" aria-label="Application contact profile"><h2>Application contact profile</h2>
    <p>Review contact details for manual applications. Saved separately from your resume, encrypted locally with your owner token. No employer page is opened, filled or submitted. Native embedded-browser autofill is not connected.</p>
    <p>Never enter passwords, government IDs, date of birth, demographic answers, disability, work authorization, sponsorship or signature here. Those answers are not inferred or supported.</p>
    {loading && <p role="status">Loading application contacts before editing…</p>}{error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    <button disabled={busy || loading} onClick={() => setAttempt(n => n + 1)}>Reload application contacts and discard draft</button>
    <form onSubmit={e => { e.preventDefault(); if (blocked.current || !loaded || busy || !confirmed) return; const generation = epoch.current;
      void action(async () => {
        const saved = await api<Saved>(`/profiles/${profileId}/application-profile`, 'PUT', { fields, confirmed, expectedRevision: revision });
        if (generation !== epoch.current) return; setFields(saved.fields ?? {}); setRevision(saved.revision); setConfirmed(false); setMessage('Reviewed application contacts saved locally. No application was opened or submitted.');
      }); }}>
      <fieldset disabled={!loaded || busy}><legend>Reviewed application contacts</legend>
        {APPLICATION_FIELD_NAMES.map(field => <label key={field}>{APPLICATION_FIELDS[field].label}<input aria-label={`Application ${APPLICATION_FIELDS[field].label}`} autoComplete="off" value={fields[field] ?? ''} maxLength={APPLICATION_FIELDS[field].maxLength} onChange={e => edit(field, e.target.value)}/></label>)}
        <label className="check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>I reviewed these contact fields and want to save them locally</label>
        <button className="primary" disabled={!confirmed || !Object.values(fields).some(value => value?.trim())}>Save reviewed application contacts</button>
      </fieldset>
    </form>
    <button disabled={busy || loading || revision === null} onClick={() => { if (blocked.current) return; const generation = epoch.current; void action(async () => {
      await api(`/profiles/${profileId}/application-profile`, 'DELETE', { expectedRevision: revision }); if (generation !== epoch.current) return;
      setFields({}); setRevision(null); setConfirmed(false); setLoaded(true); setSnapshot(null); setMessage('Saved application contacts deleted. Your resume was not changed.');
    }); }}>Delete saved application contacts</button>
    <p>Deletion is separate from deleting your resume. No contact history, localStorage, model request or external transmission is created by this panel. A mismatched owner token requires restoring that token or explicit deletion and re-entry.</p>
    <button disabled={busy || !loaded || !resumeText.trim()} onClick={() => setSnapshot(resumeText)}>Review resume contact candidates for application profile</button>
    {snapshot === resumeText && <div aria-label="Application contact candidates"><p>Candidates are unconfirmed. Selecting one only edits this draft and resets confirmation.</p>
      {suggestions.length ? suggestions.map(candidate => <div className="run" key={`${candidate.field}:${candidate.start}`}><p>{candidate.field}: {candidate.value} · Resume offsets {candidate.start}–{candidate.end}</p>
        <button disabled={busy || !loaded} onClick={() => edit(candidate.field === 'link' ? 'website' : candidate.field, candidate.value)}>Use {candidate.field} candidate in application draft</button>
      </div>) : <p>No literal email, phone or HTTPS link candidates.</p>}
    </div>}
  </section>;
}