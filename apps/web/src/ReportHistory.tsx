import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Api } from './Talent';
import type { ReportDownload } from './report-download';

interface Summary { _id: string; createdAt: string; newJobCount: number; discoveredJobCount?: number; readAt: string | null }
interface Job { employerJobId: string; title: string; description: string; location: string; country: string; workMode: string; applyUrl: string }
interface Discovery { _id: string; listing: Job; firstSeenAt: string }
interface Detail { report: Summary & { sourceStatuses: unknown; warnings: string[]; diagnostics: unknown }; jobs: Job[]; discovered: Discovery[]; nextJobsCursor: string | null; nextDiscoveriesCursor: string | null }
interface History { reports: Summary[]; nextCursor: string | null }
export function ReportHistory({ profileId, api, jobCard, download }: { profileId: string; api: Api; jobCard: (job: Job, firstSeen?: string) => ReactNode; download: ReportDownload }) {
  const [history, setHistory] = useState<History | null>(null); const [detail, setDetail] = useState<Detail | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [receipt, setReceipt] = useState('');
  const epoch = useRef(0); const locked = useRef(false); const controller = useRef<AbortController | null>(null); const detailGeneration = useRef(0);
  useEffect(() => {
    const used = ++epoch.current; setHistory(null); setDetail(null); setReceipt(''); setBusy(true);
    void api<History>(`/profiles/${profileId}/reports`).then(result => { if (used === epoch.current) setHistory(result); })
      .catch(e => { if (used === epoch.current) setError((e as Error).message); }).finally(() => { if (used === epoch.current) setBusy(false); });
    return () => { epoch.current++; controller.current?.abort(); };
  }, [api, profileId]);
  useEffect(() => {
    if (!detail) return; const used = epoch.current; const generation = detailGeneration.current; let live = true;
    void api(`/reports/${detail.report._id}/read`, 'POST').then(() => { if (live && used === epoch.current && generation === detailGeneration.current) setReceipt('Authenticated browser acknowledged rendering a report page, not the whole report, human reading, email or push.'); })
      .catch(e => { if (live && used === epoch.current) setError((e as Error).message); });
    return () => { live = false; };
  }, [api, detail?.report._id]);
  useEffect(() => {
    const hide = () => { epoch.current++; detailGeneration.current++; controller.current?.abort(); setBusy(false); setDetail(null); setReceipt(''); };
    const visibility = () => { if (document.visibilityState !== 'visible') hide(); };
    window.addEventListener('pagehide', hide); document.addEventListener('visibilitychange', visibility);
    return () => { window.removeEventListener('pagehide', hide); document.removeEventListener('visibilitychange', visibility); };
  }, []);
  async function action(fn: (used: number) => Promise<void>) {
    if (locked.current) return; locked.current = true; const used = epoch.current; setBusy(true); setError('');
    try { await fn(used); } catch (e) { if (used === epoch.current) setError((e as Error).message); }
    finally { locked.current = false; if (used === epoch.current) setBusy(false); }
  }
  return <section className="card" aria-label="Report history"><h2>Report history</h2><p>50 summaries per history page; up to 20 whole verified jobs and 20 separate first-observed records per detail page. Descriptions are never shortened. Older pages remain available; history is not an atomic snapshot.</p>
    {error && <p role="alert">{error}</p>}{busy && <p role="status">Loading report page…</p>}
    <button disabled={busy} onClick={() => void action(async used => { const result = await api<History>(`/profiles/${profileId}/reports`); if (used === epoch.current) { setHistory(result); detailGeneration.current++; setDetail(null); setReceipt(''); } })}>Refresh report history</button>
    {history && (!history.reports.length ? <p>No reports yet.</p> : history.reports.map(report => <button className="report-row" disabled={busy} key={report._id} onClick={() => void action(async used => { detailGeneration.current++; setDetail(null); setReceipt(''); const loaded = await api<Detail>(`/reports/${report._id}`); if (used === epoch.current) setDetail(loaded); })}><span>{new Date(report.createdAt).toLocaleString()} {!report.readAt && <b>· Unread</b>}</span><span>{report.newJobCount} verified · {report.discoveredJobCount ?? 0} first observed →</span></button>))}
    {history?.nextCursor && <button disabled={busy} onClick={() => void action(async used => { const result = await api<History>(`/profiles/${profileId}/reports?before=${history.nextCursor}`); if (used === epoch.current) { setHistory(result); detailGeneration.current++; setDetail(null); setReceipt(''); } })}>Older report history</button>}
    {detail && <section aria-label="Report details"><p>Report {detail.report._id}. Showing one bounded page of each record family.</p>{receipt && <p role="status">{receipt}</p>}
      <button disabled={busy} onClick={() => void action(async () => { const next = new AbortController(); controller.current = next; await download('legacy', detail.report._id, next.signal); })}>Download complete legacy JSONL</button>
      <h2>Verified-publication matches</h2>{detail.jobs.length ? detail.jobs.map(job => jobCard(job)) : <p>No new verified-publication matches on this page.</p>}
      {detail.nextJobsCursor && <button disabled={busy} onClick={() => void action(async used => { const loaded = await api<Detail>(`/reports/${detail.report._id}?after=${detail.nextJobsCursor}`); if (used === epoch.current) setDetail(previous => previous ? { ...previous, jobs: loaded.jobs, nextJobsCursor: loaded.nextJobsCursor } : null); })}>Next verified jobs page</button>}
      <h2>First observed — not necessarily newly published</h2>{detail.discovered.length ? detail.discovered.map(row => jobCard(row.listing, row.firstSeenAt)) : <p>No first-observed matches on this page.</p>}
      {detail.nextDiscoveriesCursor && <button disabled={busy} onClick={() => void action(async used => { const loaded = await api<Detail>(`/reports/${detail.report._id}?discoveriesAfter=${detail.nextDiscoveriesCursor}`); if (used === epoch.current) setDetail(previous => previous ? { ...previous, discovered: loaded.discovered, nextDiscoveriesCursor: loaded.nextDiscoveriesCursor } : null); })}>Next first-observed page</button>}
      <h2>Coverage and diagnostics</h2><pre>{JSON.stringify({ sources: detail.report.sourceStatuses, warnings: detail.report.warnings, diagnostics: detail.report.diagnostics }, null, 2)}</pre>
    </section>}
  </section>;
}