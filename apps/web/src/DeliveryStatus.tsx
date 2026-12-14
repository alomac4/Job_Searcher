import { useEffect, useRef, useState } from 'react';
import type { Api } from './Talent';
import type { ReportDownload } from './report-download';

interface DeliveryRow {
  reportId: string; createdAt: string; jobCount: number; needsReviewCount: number; channel: string; state: string;
  attempts: number; recoveryRevision: number; retryAt: string | null; leaseUntil: string | null; canRetry: boolean;
  receiptAt: string | null; browserReceiptAt: string | null; file: { name: string; bytes: number; sha256: string } | null; error: string | null;
}
interface DeliveryPage { rows: DeliveryRow[]; family: 'legacy' | 'inventory'; nextCursor: string | null; label: string }
export function DeliveryStatus({ profileId, api, download }: { profileId: string; api: Api; download: ReportDownload }) {
  const [family, setFamily] = useState<'legacy' | 'inventory'>('legacy'); const [page, setPage] = useState<DeliveryPage | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [message, setMessage] = useState(''); const [selection, setSelection] = useState<DeliveryRow | null>(null); const [confirmed, setConfirmed] = useState(false);
  const epoch = useRef(0); const locked = useRef(false); const controller = useRef<AbortController | null>(null);
  const reviewEpoch = useRef<number | null>(null);
  useEffect(() => {
    const used = ++epoch.current; setPage(null); setSelection(null); setConfirmed(false); setError(''); setMessage(''); setBusy(true);
    void api<DeliveryPage>(`/profiles/${profileId}/delivery-status?family=${family}`).then(result => { if (used === epoch.current) setPage(result); })
      .catch(e => { if (used === epoch.current) setError((e as Error).message); }).finally(() => { if (used === epoch.current) setBusy(false); });
    return () => { epoch.current++; controller.current?.abort(); };
  }, [api, profileId, family]);
  useEffect(() => { const hide = () => { epoch.current++; setSelection(null); setConfirmed(false); setMessage(''); setBusy(false); controller.current?.abort(); }; const visibility = () => { if (document.visibilityState !== 'visible') hide(); };
    window.addEventListener('pagehide', hide); document.addEventListener('visibilitychange', visibility); return () => { window.removeEventListener('pagehide', hide); document.removeEventListener('visibilitychange', visibility); };
  }, []);
  async function action(fn: (used: number) => Promise<void>) {
    if (locked.current) return; locked.current = true; const used = epoch.current; setBusy(true); setError(''); setMessage('');
    try { await fn(used); } catch (e) { if (used === epoch.current) setError((e as Error).message); }
    finally { locked.current = false; if (used === epoch.current) setBusy(false); }
  }
  async function refresh(used: number) { const result = await api<DeliveryPage>(`/profiles/${profileId}/delivery-status?family=${family}`); if (used === epoch.current) { setPage(result); setSelection(null); setConfirmed(false); } }
  return <section className="card" aria-label="Local delivery operations"><h2>Local delivery operations</h2>
    <p>Local records and JSONL files are not email or mobile push. Browser acknowledgment does not prove human reading. No external destination/provider is configured by this panel.</p>
    <label>Delivery report family<select aria-label="Delivery report family" value={family} disabled={busy} onChange={event => { epoch.current++; controller.current?.abort(); setPage(null); setSelection(null); setConfirmed(false); setFamily(event.target.value as 'legacy' | 'inventory'); }}><option value="legacy">Verified-publication reports</option><option value="inventory">Public-inventory reports</option></select></label>
    <button disabled={busy} onClick={() => void action(refresh)}>Refresh delivery status</button>
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}{busy && <p role="status">Loading local delivery operation…</p>}
    {page && <><p>{page.label}</p>{!page.rows.length && <p>No delivery reports in this family.</p>}{page.rows.map(row => <article className="run" key={row.reportId} aria-label={`Delivery ${row.reportId}`}>
      <h3>{row.createdAt}</h3><p>Report {row.reportId}</p><p>{row.channel} · {row.state} · {row.jobCount} matches · {row.needsReviewCount} need review</p>
      <p>Attempts: {row.attempts} · Recovery revision: {row.recoveryRevision} · Next automatic retry: {row.retryAt ?? 'None recorded'}</p>
      <p>Local sink/file receipt: {row.receiptAt ?? 'None'} · Browser acknowledgment: {row.browserReceiptAt ?? 'None'}</p>
      {row.leaseUntil && <p>Active/recoverable lease until {row.leaseUntil}. No forced takeover.</p>}{row.error && <p className="warning">{row.error}</p>}
      {row.file && <p className="description">{row.file.name} · {row.file.bytes} bytes · SHA-256 {row.file.sha256}</p>}
      <button disabled={busy} onClick={() => void action(async used => { const next = new AbortController(); controller.current = next; await download(family, row.reportId, next.signal); if (used === epoch.current) setMessage('Complete JSONL download requested. This is not an email/push or human-read receipt.'); })}>Download full JSONL {row.reportId}</button>
      {row.canRetry && <button disabled={busy} onClick={() => { reviewEpoch.current = epoch.current; setSelection(row); setConfirmed(false); setMessage(''); }}>Review local retry {row.reportId}</button>}
    </article>)}
    {page.nextCursor && <button disabled={busy} onClick={() => void action(async used => { const next = await api<DeliveryPage>(`/profiles/${profileId}/delivery-status?family=${family}&before=${page.nextCursor}`); if (used === epoch.current) { setPage(next); setSelection(null); setConfirmed(false); } })}>Older delivery reports</button>}</>}
    {selection && <section aria-label="Confirm local delivery retry"><h3>Review one local-only retry</h3><p>Report {selection.reportId} · {selection.channel} · attempts {selection.attempts} · recovery revision {selection.recoveryRevision}. Inspect storage and permissions first. This queues local work only; it does not start the worker or repeat employer research.</p>
      <label className="check"><input type="checkbox" disabled={busy} checked={confirmed} onChange={event => setConfirmed(event.target.checked)}/>I approve retrying only this report's local delivery at the displayed revision</label>
      <button disabled={busy || !confirmed} onClick={() => void action(async used => { if (!confirmed || reviewEpoch.current !== epoch.current) throw new Error('Local retry review expired. Review the current report again.'); const selected = selection; reviewEpoch.current = null; setSelection(null); setConfirmed(false); const result = await api<{ label: string }>(`/profiles/${profileId}/delivery-retry`, 'POST', { family, reportId: selected.reportId, expectedAttempts: selected.attempts, expectedRecoveryRevision: selected.recoveryRevision, confirmed: true }); if (used !== epoch.current) return; setMessage(result.label); await refresh(used); })}>Queue confirmed local retry</button><button disabled={busy} onClick={() => { reviewEpoch.current = null; setSelection(null); setConfirmed(false); }}>Cancel local retry review</button>
    </section>}
  </section>;
}