import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Api } from './Talent';
import type { InventoryRun, InventoryJob } from '../../../packages/research/src/inventory';
import type { InventoryReport, InventoryReportItem } from '../../../packages/research/src/inventory-reports';
import type { InventoryOptions, PublicScope } from '../../../packages/research/src/inventory-policy';
import type { Listing } from '../../../packages/domain/src/index';
import './inventory.css';
import type { ManualApplicationTarget } from '../../../packages/talent/src/manual-application';
import type { ReportDownload } from './report-download';

interface SourceChoice { id: string; employer: string; live?: { entryUrl: string } }
interface InventoryPage { run: InventoryRun; jobs: (InventoryJob & { match: { status: string } | null; freshness: string; currentlyObserved: boolean })[]; nextCursor: string | null; query: string }
interface ReportPage { report: InventoryReport; jobs: InventoryReportItem[]; nextCursor: string | null }
const link = (value: string) => { try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined; } catch { return undefined; } };
function Job({ job, evidence, children, prepare }: { job: Listing; evidence: string; children?: ReactNode; prepare: (target: ManualApplicationTarget) => void }) {
  return <article className="job"><h3>{job.title}</h3><p>{job.employerJobId} · {job.location} · {job.country} · {job.workMode}</p>
    {children}<details><summary>Full published description and evidence</summary><p className="description">{job.description}</p><p>{evidence}</p>
      <p>{job.publicationEvidence ?? 'No verified publication timestamp.'}</p>{job.publicationObservation && <p>Publisher observation: {job.publicationObservation.value} ({job.publicationObservation.field})</p>}
      {job.remoteEligibility && <p>Remote eligibility: {job.remoteEligibility.countries.join(', ')}. {job.remoteEligibility.evidence}</p>}
      <pre>{JSON.stringify({ locations: job.locations, observedLocations: job.locationObservations, arrangement: job.locationArrangement, arrangementEvidence: job.locationArrangementEvidence }, null, 2)}</pre>
    </details><p><a href={link(job.sourceUrl)} target="_blank" rel="noopener noreferrer">Published listing</a> · <a href={link(job.applyUrl)} target="_blank" rel="noopener noreferrer">Application link (manual only)</a></p><button disabled={!link(job.applyUrl)} onClick={() => prepare(job)}>Prepare application contacts</button></article>;
}
export function Inventory({ profileId, sources, api, prepare, download }: { profileId: string; sources: SourceChoice[]; api: Api; prepare: (target: ManualApplicationTarget) => void; download: ReportDownload }) {
  const [runs, setRuns] = useState<InventoryRun[]>([]); const [reports, setReports] = useState<InventoryReport[]>([]);
  const [page, setPage] = useState<InventoryPage | null>(null); const [report, setReport] = useState<ReportPage | null>(null);
  const [sourceId, setSourceId] = useState(sources.find(source => source.live)?.id ?? ''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [consent, setConsent] = useState(false); const [receipt, setReceipt] = useState(''); const [issues, setIssues] = useState<unknown[] | null>(null);
  const epoch = useRef(0); const key = useRef(crypto.randomUUID()); const authorization = useRef<InventoryOptions | null>(null);
  const reportBefore = useRef<string | null>(null); const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const locked = useRef(false); const view = useRef(0); const controller = useRef<AbortController | null>(null);
  const [title, setTitle] = useState(''); const refreshing = useRef(false);
  const refresh = useCallback(async () => {
    if (refreshing.current) return; refreshing.current = true;
    const used = epoch.current; const before = reportBefore.current;
    try {
      const [saved, history] = await Promise.all([api<{ runs: InventoryRun[] }>(`/profiles/${profileId}/inventory?runsOnly=true`), api<{ reports: InventoryReport[]; nextCursor: string | null }>(`/profiles/${profileId}/inventory-report-history${before ? `?before=${before}` : ''}`)]);
      if (used !== epoch.current) return; setRuns(saved.runs); if (before === reportBefore.current) { setReports(history.reports); setHistoryCursor(history.nextCursor); }
    } finally { refreshing.current = false; }
  }, [api, profileId]);
  useEffect(() => { let active = true; void refresh().catch(e => { if (active) setError((e as Error).message); });
    const timer = setInterval(() => { void refresh().catch(e => { if (active) setError((e as Error).message); }); }, 4000);
    return () => { active = false; epoch.current++; view.current++; controller.current?.abort(); clearInterval(timer); };
  }, [refresh]);
  useEffect(() => { const hide = () => { view.current++; controller.current?.abort(); setReport(null); setPage(null); setTitle(''); setReceipt(''); setConsent(false); }; const visibility = () => { if (document.visibilityState !== 'visible') hide(); };
    window.addEventListener('pagehide', hide); document.addEventListener('visibilitychange', visibility); return () => { window.removeEventListener('pagehide', hide); document.removeEventListener('visibilitychange', visibility); };
  }, []);
  async function action(fn: () => Promise<void>) { if (locked.current) return; locked.current = true; const used = epoch.current; setError(''); setBusy(true); try { await fn(); } catch (e) { if (used === epoch.current) setError((e as Error).message); } finally { locked.current = false; if (used === epoch.current) setBusy(false); } }
  async function authorize(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const data = new FormData(event.currentTarget);
    await action(async () => {
      if (!authorization.current) {
        const delegated: PublicScope[] = JSON.parse(String(data.get('delegated') || '[]'));
        authorization.current = { sourceId, consent, requestKey: key.current, maxRequests: Number(data.get('requests')), maxBytes: Number(data.get('bytes')),
          dynamic: data.get('dynamic') === 'on', intervalMinutes: String(data.get('interval') || '').trim() ? Number(data.get('interval')) : null, delegated };
      }
      await api(`/profiles/${profileId}/inventory`, 'POST', authorization.current);
      authorization.current = null; key.current = crypto.randomUUID(); setConsent(false); await refresh();
    });
  }
  async function loadReport(id: string) {
    controller.current?.abort();
    const used = epoch.current; const generation = ++view.current; const saved = await api<ReportPage>(`/inventory-reports/${id}`);
    if (used !== epoch.current || generation !== view.current) return; setReport(saved); setPage(null); setReceipt('');
  }
  async function loadCollection(id: string, query = '', after = '') {
    controller.current?.abort(); const used = epoch.current; const generation = ++view.current;
    const params = new URLSearchParams(); if (query.trim()) params.set('title', query.trim()); if (after) params.set('after', after);
    const saved = await api<InventoryPage>(`/inventory/${id}${params.size ? `?${params}` : ''}`);
    if (used === epoch.current && generation === view.current) { setPage(saved); setReport(null); setIssues(null); if (!after) setTitle(saved.query); }
  }
  useEffect(() => {
    if (!report) return; let active = true;
    // After React commit: browser rendering evidence, not email/push or human reading.
    void api<{ label: string }>(`/inventory-reports/${report.report._id}/receipt`, 'POST', {}).then(value => { if (active) setReceipt(value.label); }).catch(e => { if (active) setError((e as Error).message); });
    return () => { active = false; };
  }, [api, report?.report._id]);
  return <section className="card inventory"><h2>Public job inventory</h2>
    <p>Enumerate the selected employer's unfiltered public jobs and full details before applying personal criteria. Batch limits pause durable work; they do not imply complete employer coverage. No employer login, AI sign-in, applications or resume transmission.</p>
    <p>No authorization is created automatically. Historical Amazon/Siemens pilot budgets remain consumed. The worker continues only the exact public scope and total budget authorized here.</p>
    {error && <p role="alert">{error}</p>}
    <form onSubmit={event => void authorize(event)}><fieldset disabled={busy || !!authorization.current}><legend>New public inventory authorization</legend>
      <label>Inventory employer<select value={sourceId} onChange={e => { setSourceId(e.target.value); setConsent(false); }}>{sources.filter(source => source.live).map(source => <option key={source.id} value={source.id}>{source.employer} — {source.live!.entryUrl}</option>)}</select></label>
      <p>Use an unfiltered entry URL. Selected-role/country Amazon queries are rejected for employer-wide collection.</p>
      <label>Total authorized GET attempts<input name="requests" type="number" min={1} max={100000} defaultValue={1000} required/></label>
      <label>Total authorized response bytes<input name="bytes" type="number" min={2000000} max={10000000000} defaultValue={200000000} required/></label>
      <label>Repeat completed inventory every N minutes (blank = one cycle)<input name="interval" type="number" min={5} max={10080}/></label>
      <p>Totals span batches and cycles, never renew automatically. Failed/crashed responses conservatively reserve up to 2 MB. Browser traversal may replay earlier load-more/scroll steps.</p>
      <label className="check"><input name="dynamic" type="checkbox" defaultChecked/>Allow isolated read-only load-more and scrolling (configured browser adapter only)</label>
      <label>Delegated public recruitment scopes (JSON)<textarea name="delegated" rows={5} defaultValue="[]"/></label>
      <p>Optional exact origin, path and employer-link evidence objects. Example: {'[{"origin":"https://boards-api.greenhouse.io","path":"/v1/boards/EMPLOYER/jobs","evidence":"Official careers page links this board"}]'}. No broad ATS/account permission; unsupported platforms remain incomplete.</p>
      <label className="check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)}/>I authorize this employer's unfiltered public inventory within these exact total budgets and delegated scopes</label>
    </fieldset><button disabled={busy || !sourceId || !consent}>{authorization.current ? 'Retry same authorization (no duplicate run)' : 'Authorize public inventory'}</button>
      {authorization.current && <button type="button" disabled={busy} onClick={() => { authorization.current = null; key.current = crypto.randomUUID(); setConsent(false); setError('Previous request may already exist. Refresh saved inventory before preparing another.'); }}>Unlock form for a separate request</button>}
    </form><button disabled={busy} onClick={() => void action(refresh)}>Refresh saved inventory (no employer requests)</button>
    <h3>Inventory runs</h3>{!runs.length && <p>No inventory authorization saved.</p>}
    {runs.map(run => <div className="run" key={run._id}><h3>{run.source.employer} · {run.status}</h3><p>{run.uniqueJobs} jobs · {run.remainingUrls} pending URLs · {run.pendingDetails} unfinished details · {run.requests}/{run.options.maxRequests} GETs · {run.bytes}/{run.options.maxBytes} bytes · cycle {run.cycle}</p>
      <p>{run.coverage}</p>{run.warnings.map(warning => <p className="warning" key={warning}>{warning}</p>)}
      <button disabled={busy} onClick={() => void action(() => loadCollection(run._id))}>View collected inventory</button>
      <button disabled={busy} onClick={() => void action(async () => { const next = new AbortController(); controller.current = next; await download('collected', run._id, next.signal); })}>Download collected JSONL for {run.source.employer}</button>
      <button disabled={busy} onClick={() => void action(async () => { setIssues((await api<{ issues: unknown[] }>(`/inventory/${run._id}/issues`)).issues); })}>View unresolved work</button>
      {run.status !== 'cancelled' && (['pause', 'resume', 'retry', 'cancel'] as const).map(control => <button key={control} disabled={busy} onClick={() => void action(async () => { await api(`/inventory/${run._id}/control`, 'POST', { action: control }); await refresh(); })}>{control} inventory</button>)}
    </div>)}
    {issues && <details open><summary>Unresolved work (first 100)</summary><pre>{JSON.stringify(issues, null, 2)}</pre></details>}
    {page && <section aria-label="Collected inventory"><h3>All collected jobs — {page.run.source.employer}</h3><p>No personal filter applied during collection. In-progress/blocked inventory stays visible; matching waits for observed frontier completion.</p>
      <form onSubmit={event => { event.preventDefault(); void action(() => loadCollection(page.run._id, title)); }}><label>Search collected job titles<input type="search" maxLength={100} disabled={busy} value={title} onChange={event => setTitle(event.target.value)}/></label><button disabled={busy}>Search entire collected inventory</button><button type="button" disabled={busy} onClick={() => void action(() => loadCollection(page.run._id))}>Clear collected title search</button></form>
      <p>Literal title search covers this entire saved collection, including historical records. {page.query && `Applied title: ${page.query}. `}It does not change collection, matching or reports.</p>
      <button disabled={busy} onClick={() => void action(async () => { const next = new AbortController(); controller.current = next; await download('collected', page.run._id, next.signal); })}>Download all collected inventory JSONL</button>
      <p>Download includes every stored collected job, not just this search or delivered matches. This is a mutable collection export, not a snapshot, completeness claim or delivery receipt. Browser downloads are limited to 64 MiB; larger exports require a trusted authenticated streaming client.</p>
      {!page.jobs.length && <p>No collected job titles match this search.</p>}
      {page.jobs.map(row => <Job key={row._id} job={row.listing} evidence={row.descriptionEvidence} prepare={prepare}><p>{row.match?.status ?? 'Matching deferred until enumeration completes'} · {row.freshness} · {row.currentlyObserved ? 'observed this cycle' : 'historical; not confirmed this cycle'}</p></Job>)}
      <p>Each continuation replaces the displayed inventory jobs. Reopen the collection to start from its first page; no growing job list is retained.</p>
      {page.nextCursor && <button disabled={busy} onClick={() => void action(() => loadCollection(page.run._id, page.query, page.nextCursor!))}>Load more inventory jobs</button>}
    </section>}
    <h3>Delivered inventory reports</h3><p>The worker writes complete local JSONL reports with full descriptions, links and keyword evidence and verifies the bytes. File-ready is not email/push receipt. Opening a report records browser receipt. No AI connection required.</p>
    <p>50 summaries per history page. Whole descriptions are byte-bounded, not shortened; JSONL export retains all stored report records.</p>
    <button disabled={busy} onClick={() => void action(async () => { reportBefore.current = null; await refresh(); })}>Newest inventory reports</button>
    {reports.map(saved => <button className="report-row" disabled={busy} key={saved._id} onClick={() => void action(() => loadReport(saved._id))}><span>{saved.createdAt} · {saved.delivery} {saved.browserReceiptAt ? '· browser acknowledged' : ''}{saved.deliveryError && <span> · {saved.deliveryError} Next retry: {saved.deliveryRetryAt} · Attempts: {saved.deliveryAttempts}</span>}</span><span>{saved.newJobCount} matches · {saved.needsReviewCount} need eligibility review</span></button>)}
    {historyCursor && <button disabled={busy} onClick={() => void action(async () => { reportBefore.current = historyCursor; await refresh(); })}>Older inventory report history</button>}
    {report && <section aria-label="Inventory report details"><h3>Inventory report</h3><p>{report.report.label}</p><p>{report.report.coverage}</p>{receipt && <p role="status">{receipt}</p>}
      <button disabled={busy} onClick={() => void action(async () => { const next = new AbortController(); controller.current = next; await download('inventory', report.report._id, next.signal); })}>Download complete inventory JSONL</button>
      {report.report.file && <p>Local delivery: {report.report.file.name} · {report.report.file.bytes} bytes · SHA-256 {report.report.file.sha256}</p>}
      {!report.jobs.length && <p>No new matching or needs-review jobs; previous employer IDs are suppressed.</p>}
      {report.jobs.map(row => <Job key={row._id} job={row.listing} evidence={row.descriptionEvidence} prepare={prepare}><p>{row.match.status} · {row.freshness}</p><p>{row.match.location.explanation}</p>
        <details><summary>Evidence-based job keywords and resume suggestions</summary><p>{row.analysis.basis}. Suggestions never assert qualifications or edit your resume.</p>
          {row.analysis.skills.map(skill => <p key={skill.skill}><b>{skill.skill}</b>: {skill.evidence} (job text offsets {skill.start}–{skill.end})</p>)}
          {row.analysis.suggestions.map(item => <p key={item.skill}>{item.skill}: {item.action}</p>)}<p>Confirmed skill overlap: {row.analysis.matched.join(', ') || 'None established'} · {row.analysis.fit}</p>
        </details></Job>)}
      {report.nextCursor && <button disabled={busy} onClick={() => void action(async () => { const used = epoch.current; const generation = view.current; const next = await api<ReportPage>(`/inventory-reports/${report.report._id}?after=${report.nextCursor}`); if (used === epoch.current && generation === view.current) setReport({ ...next, jobs: next.jobs }); })}>Load more report jobs</button>}
    </section>}
  </section>;
}