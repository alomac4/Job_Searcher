import { useEffect, useRef, useState, type ReactNode } from 'react';
import { explainLocation } from '../../../packages/domain/src/locations';
import type { Api } from './Talent';
import type { ReportDownload } from './report-download';

type LocationProfile = Parameters<typeof explainLocation>[0];
type Job = Parameters<typeof explainLocation>[1] & { employerJobId: string; title: string; description: string; applyUrl: string; locationObservations?: string[] };
interface Page { observations: { _id: string; listing: Job; firstSeenAt: string; lastSeenAt: string }[]; nextCursor: string | null; label: string; query: string }
export function ObservedJobs({ profileId, profile, api, jobCard, resetLocation, download }: { profileId: string; profile: LocationProfile; api: Api; jobCard: (job: Job, firstSeen: string) => ReactNode; resetLocation: () => Promise<void>; download: ReportDownload }) {
  const [page, setPage] = useState<Page | null>(null); const [query, setQuery] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const generation = useRef(0); const locked = useRef(false); const cursor = useRef<string | null>(null); const previous = useRef<(string | null)[]>([]);
  const applied = useRef('');
  const controller = useRef<AbortController | null>(null); const [downloading, setDownloading] = useState(false);
  async function load(before: string | null, history: (string | null)[], title = applied.current) {
    if (locked.current) return; locked.current = true; const used = ++generation.current; setBusy(true); setError('');
    const params = new URLSearchParams(); if (before) params.set('before', before); if (title.trim()) params.set('title', title.trim());
    try { const result = await api<Page>(`/profiles/${profileId}/observation-history${params.size ? `?${params}` : ''}`);
      if (used !== generation.current) return; applied.current = result.query; cursor.current = before; previous.current = history; setPage(result);
    } catch (e) { if (used === generation.current) setError((e as Error).message); }
    finally { if (used === generation.current) { locked.current = false; setBusy(false); } }
  }
  useEffect(() => {
    void load(null, []);
    const hide = () => { generation.current++; controller.current?.abort(); setDownloading(false); locked.current = false; setBusy(false); setPage(null); setQuery(''); applied.current = ''; previous.current = []; cursor.current = null; };
    const visibility = () => { if (document.visibilityState !== 'visible') hide(); };
    window.addEventListener('pagehide', hide); document.addEventListener('visibilitychange', visibility);
    return () => { generation.current++; controller.current?.abort(); window.removeEventListener('pagehide', hide); document.removeEventListener('visibilitychange', visibility); };
  }, [profileId, api]);
  return <section className="card" aria-label="Observed job navigation"><h2>Observed jobs</h2>
    <p>20 whole jobs per page, with a serialized byte limit. Older pages replace the rendered jobs rather than growing this page. Current observations are not all verified matches; rescans can change ordering. Restart from newest after a scan.</p>
    <button disabled={downloading} onClick={() => { if (controller.current && !controller.current.signal.aborted) return; const next = new AbortController(); controller.current = next; setDownloading(true); setError(''); void download('observed', profileId, next.signal).catch(e => { if (!next.signal.aborted) setError((e as Error).message); }).finally(() => { if (controller.current === next) { controller.current = null; setDownloading(false); } }); }}>Download all current observations JSONL</button>
    <p>Export includes all current observations for this profile, even unreported jobs and titles outside this search; old discovery snapshots are excluded. Not an atomic snapshot, verified matches or a delivery receipt. Browser download limit: 64 MiB; use a trusted authenticated streaming client for larger exports.</p>
    <button disabled={busy} onClick={() => void load(null, [])}>Newest observed jobs</button>
    {previous.current.length > 0 && <button disabled={busy} onClick={() => void load(previous.current.at(-1)!, previous.current.slice(0, -1))}>Previous observed jobs page</button>}
    {page?.nextCursor && <button disabled={busy} onClick={() => void load(page.nextCursor, [...previous.current, cursor.current])}>Older observed jobs</button>}
    <form onSubmit={event => { event.preventDefault(); void load(null, [], query); }}><label>Filter observed job titles<input type="search" maxLength={100} value={query} onChange={event => setQuery(event.target.value)} disabled={busy}/></label><button disabled={busy}>Search all observed job titles</button><button type="button" disabled={busy} onClick={() => { setQuery(''); void load(null, [], ''); }}>Clear observed title search</button></form>
    <p className="muted">Literal title search covers all saved observations for this profile, not only the current page. {page?.query && `Applied title: ${page.query}. `}Searching starts at the newest matching job; pagination keeps the applied search. Draft changes apply only when you search.</p>
    {profile.searchArea && <><p>Confirmed geographic boundaries are active. City-only evidence remains uncertain.</p><button disabled={busy} onClick={() => { setError(''); void resetLocation().catch(e => setError((e as Error).message)); }}>Return to city-name matching</button></>}
    {busy && <p role="status">Loading whole observed jobs…</p>}{error && <p role="alert">{error}</p>}
    {page && !page.observations.length && <p>{page.query ? 'No stored observed job titles match this search.' : 'No observed jobs yet. Run a scan from Overview.'}</p>}
    {page?.observations.map(row => { const result = explainLocation(profile, row.listing); return <div key={row._id}>
      {jobCard(row.listing, row.firstSeenAt)}<details className="run"><summary>Location eligibility and alternatives: {result.status}</summary><p>{result.explanation}</p>{result.locations.map((location, i) => <p key={i}>{location.status}: {location.location}, {location.country}</p>)}{row.listing.locationObservations?.map((value, i) => <p key={i}>Unresolved location observation: {value}</p>)}</details>
    </div>; })}
  </section>;
}