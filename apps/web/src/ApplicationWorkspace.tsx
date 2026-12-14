import { useEffect, useMemo, useRef, useState } from 'react';
import { APPLICATION_FIELDS, APPLICATION_FIELD_NAMES, type ApplicationField } from '../../../packages/talent/src/application';
import { MANUAL_CONTACT_DISCLOSURE, ManualContactSession, type ManualApplicationTarget, type ManualContactReview } from '../../../packages/talent/src/manual-application';
import type { Api } from './Talent';

export function ApplicationWorkspace({ profileId, target, api, clear, editContacts }: { profileId: string; target: ManualApplicationTarget | null; api: Api; clear: () => void; editContacts: () => void }) {
  const [revision, setRevision] = useState<string | null>(null); const [loaded, setLoaded] = useState(false); const [attempt, setAttempt] = useState(0);
  const [selection, setSelection] = useState<ApplicationField[]>([]); const [disclosure, setDisclosure] = useState(false); const [copyConsent, setCopyConsent] = useState(false);
  const [review, setReview] = useState<ManualContactReview | null>(null); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [message, setMessage] = useState('');
  const generation = useRef(0); const operation = useRef(false);
  const session = useMemo(() => target ? new ManualContactSession(profileId, target, {
    metadata: id => api(`/profiles/${id}/application-profile/metadata`),
    selected: (id, fields, expectedRevision) => api(`/profiles/${id}/application-profile/selected`, 'POST', { selection: fields, expectedRevision, confirmed: true })
  }) : null, [profileId, target, api]);
  function revoke() { session?.invalidate(); setReview(null); setCopyConsent(false); setMessage(''); }
  useEffect(() => {
    const used = ++generation.current; let live = true;
    setRevision(null); setLoaded(false); setSelection([]); setDisclosure(false); setCopyConsent(false); setReview(null); setBusy(false); setError(''); setMessage(''); operation.current = false;
    if (session) void api<{ revision: string | null }>(`/profiles/${profileId}/application-profile/metadata`).then(data => {
      if (!live || used !== generation.current) return; setRevision(data.revision); setLoaded(true);
    }).catch(() => { if (live && used === generation.current) setError('Could not load contact metadata. Reload before reviewing.'); });
    return () => { live = false; generation.current++; session?.invalidate(); };
  }, [session, api, profileId, attempt]);
  useEffect(() => {
    if (!review) return;
    const timer = setTimeout(() => { session?.invalidate(); setReview(null); setCopyConsent(false); setMessage('Contact review expired. Review selected fields again.'); }, Math.max(0, review.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [session, review]);
  useEffect(() => {
    const hide = () => { session?.invalidate(); setReview(null); setCopyConsent(false); setDisclosure(false); setMessage(''); };
    const visibility = () => { if (document.visibilityState !== 'visible') hide(); };
    window.addEventListener('pagehide', hide); document.addEventListener('visibilitychange', visibility);
    return () => { window.removeEventListener('pagehide', hide); document.removeEventListener('visibilitychange', visibility); };
  }, [session]);
  async function act(fn: () => Promise<void>) {
    if (operation.current) return; const used = generation.current; operation.current = true; setBusy(true); setError(''); setMessage('');
    try { await fn(); } catch (e) { if (used === generation.current) setError((e as Error).message); }
    finally { if (used === generation.current) { operation.current = false; setBusy(false); } }
  }
  return <section className="card" aria-label="Manual application preparation"><h2>Manual application preparation</h2>
    <button disabled={busy} onClick={() => { revoke(); setDisclosure(false); editContacts(); }}>Edit saved application contacts</button>
    <p>This local workspace prepares selected contacts for manual use. It does not embed, open, fill or submit an employer page. Native application autofill is not connected.</p>
    {!target ? <p>Select “Prepare application contacts” on an observed job or public-inventory report. No contact values are loaded here until you explicitly select and review them.</p> : <>
      <h3>{target.title}</h3><p>Employer job ID: {target.employerJobId}</p><p className="description">Application destination (not opened): {target.applyUrl}</p>
      <p>The destination comes from listing evidence, not proof of employer ownership or application safety. Inspect it yourself. Existing external links remain separate manual actions.</p>
      <button disabled={busy} onClick={() => { revoke(); clear(); }}>Clear selected application</button>
      <button disabled={busy} onClick={() => { revoke(); setDisclosure(false); setAttempt(value => value + 1); }}>Reload contact revision and discard review</button>
      {!loaded && !error && <p role="status">Loading contact metadata only…</p>}
      {loaded && !revision && <p>No saved application contacts. Review and save them under Resume &amp; skills first.</p>}
      {loaded && revision && <p>Saved contact revision: {revision}. Values remain hidden until selected review.</p>}
      <p>{MANUAL_CONTACT_DISCLOSURE}</p>
      <fieldset disabled={!loaded || !revision || busy}><legend>Select saved contacts to review</legend>
        {APPLICATION_FIELD_NAMES.map(field => <label className="check" key={field}><input type="checkbox" checked={selection.includes(field)} onChange={event => {
          revoke(); setDisclosure(false); const checked = event.target.checked; setSelection(current => checked ? [...current, field] : current.filter(value => value !== field));
        }}/>Review {APPLICATION_FIELDS[field].label}</label>)}
        <label className="check"><input type="checkbox" checked={disclosure} onChange={event => { revoke(); setDisclosure(event.target.checked); }}/>I understand and want to load only selected contact values into this local review</label>
        <button disabled={!selection.length || !disclosure} onClick={() => { const used = generation.current; const selectedRevision = revision; if (!session || !selectedRevision) return; revoke();
          void act(async () => { const prepared = await session.prepare(selection, selectedRevision, disclosure); if (used === generation.current) setReview(prepared); });
        }}>Review selected contact values</button>
      </fieldset>
      {review && <section aria-label="Selected contact value review"><h3>Selected contact values</h3>
        <p>Review expires after two minutes. Every copy attempt consumes this entire review, including a refused clipboard operation. A new review is required for another value. No automatic clipboard read, clearing, employer navigation or retry.</p>
        <label className="check"><input type="checkbox" disabled={busy} checked={copyConsent} onChange={event => setCopyConsent(event.target.checked)}/>I approve one selected value being copied to my system clipboard</label>
        {APPLICATION_FIELD_NAMES.filter(field => Object.hasOwn(review.fields, field)).map(field => <div className="run" key={field}><p>{APPLICATION_FIELDS[field].label}: {review.fields[field]}</p>
          <button disabled={busy || !copyConsent} onClick={() => { if (!session) return; const used = generation.current; const current = review; const confirmed = copyConsent; setReview(null); setCopyConsent(false);
            void act(async () => { await session.copy(current.id, field, confirmed, async value => {
              if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable. No fallback copy, automatic retry or clipboard read was attempted.');
              try { await navigator.clipboard.writeText(value); } catch { throw new Error('Clipboard write was refused or uncertain. Inspect your clipboard yourself; no automatic retry or clearing.'); }
            }); if (used === generation.current) setMessage('One selected value was copied. Clipboard history may retain it. This panel did not open, fill or submit an application.'); });
          }}>Copy reviewed {APPLICATION_FIELDS[field].label}</button>
        </div>)}
        <button disabled={busy} onClick={revoke}>Discard selected contact review</button>
      </section>}
    </>}
    {busy && <p role="status">Contact review operation pending. Navigating away discards approval; it cannot recall a clipboard write already dispatched.</p>}
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    <p>Reviews are memory-only and discarded on navigation, profile switch, disconnect, hidden page or reload. Closing cannot recall a response or clipboard write already dispatched. The clipboard is not automatically erased, and this panel cannot prevent other apps from reading it.</p>
  </section>;
}