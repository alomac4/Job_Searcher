import { useEffect, useState } from 'react';
import type { Api } from './Talent';
import type { EmployerPilot as Employer, PilotResult, PilotRequest } from '../../../packages/research/src/employer-pilot';
interface SavedPilot { _id: string; employer: Employer; status: string; startedAt: string; requests: PilotRequest[]; result?: Omit<PilotResult, 'passes'>; label: string }
export function EmployerPilot({ profileId, api }: { profileId: string; api: Api }) {
  const [employer, setEmployer] = useState<Employer>('amazon'); const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [pilots, setPilots] = useState<SavedPilot[]>([]);
  const [requestKey, setRequestKey] = useState<string | null>(null);
  useEffect(() => { let active = true; setPilots([]); setConsent(false); setRequestKey(null); setError('');
    void api<{ pilots: SavedPilot[] }>(`/profiles/${profileId}/employer-pilots`).then(value => { if (active) setPilots(value.pilots); }).catch(e => { if (active) setError((e as Error).message); });
    return () => { active = false; };
  }, [api, profileId]);
  return <section className="card"><h2>Bounded live employer pilot</h2>
    <p>Public careers GETs only: Amazon (www.amazon.jobs) or Siemens (jobs.siemens.com). Each explicitly requested pilot permits at most 10 GETs and 10 MB of response bodies, across up to two discovery passes. Amazon uses a selected US software-engineer query; Siemens uses its public unfiltered search, not an approved geographic or role scope. No login, applications, resume sharing, candidate approval or automatic schedules.</p>
    <p>Saved results are partial observations, not qualified employers or complete inventory. Missing US-remote evidence remains unknown. A request error is not permission to repeat a pilot; checking the same request key does not dispatch again.</p>
    {error && <p role="alert">{error}</p>}
    <label>Named pilot employer<select aria-label="Named pilot employer" disabled={busy || !!requestKey} value={employer} onChange={e => { setEmployer(e.target.value as Employer); setConsent(false); }}><option value="amazon">Amazon public careers</option><option value="siemens">Siemens public careers</option></select></label>
    <label className="check"><input type="checkbox" disabled={busy || !!requestKey} checked={consent} onChange={e => setConsent(e.target.checked)}/>I authorize this named public GET pilot within the limits above</label>
    <button disabled={busy || !consent} onClick={() => { if (busy) return; const key = requestKey ?? crypto.randomUUID(); setRequestKey(key); setBusy(true); setError('');
      void (async () => { try { await api(`/profiles/${profileId}/employer-pilots`, 'POST', { employer, consent: true, requestKey: key });
        const saved = await api<{ pilots: SavedPilot[] }>(`/profiles/${profileId}/employer-pilots`); setPilots(saved.pilots);
      } catch (e) { setError((e as Error).message); } finally { setBusy(false); } })();
    }}>{requestKey ? 'Check the same pilot request (no repeat dispatch)' : 'Run explicitly authorized public pilot'}</button>
    {requestKey && <button disabled={busy} onClick={() => { setRequestKey(null); setConsent(false); }}>Prepare a separate pilot (requires new consent)</button>}
    <button disabled={busy} onClick={() => { setBusy(true); setError(''); void api<{ pilots: SavedPilot[] }>(`/profiles/${profileId}/employer-pilots`).then(value => setPilots(value.pilots)).catch(e => setError((e as Error).message)).finally(() => setBusy(false)); }}>Refresh saved pilots (no employer requests)</button>
    {pilots.map(pilot => <details key={pilot._id}><summary>{pilot.employer} · {pilot.status} · {pilot.startedAt} · {pilot.requests.length} attempted GETs</summary>
      <p>{pilot.label}</p>{pilot.result && <><p>{pilot.result.reviews.length} distinct observed jobs; {pilot.result.receivedBytes.toLocaleString()} response-body bytes; {pilot.result.duplicateObservations} duplicate observations. {pilot.result.label}</p>
        {pilot.result.reviews.map(job => <div className="run" key={job.employerJobId}><h3>{job.title}</h3><p>{job.sourceUrl}</p><p>Role: {job.role} · Country: {job.country} · Remote: {job.remote} · Publication: {job.freshness}</p></div>)}</>}
      <p>Request provenance (no page HTML rendered)</p>{pilot.requests.map((request, i) => <p key={i}>{request.attemptedAt} · {request.url} · {request.outcome} · HTTP {request.status ?? 'unknown'} · {request.bytes} bytes</p>)}
    </details>)}
  </section>;
}