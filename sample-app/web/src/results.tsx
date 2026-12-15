import { t } from "./language.tsx";
import { useEffect, useState } from "react";
import { api, ago, PERIODS, LEVELS, label } from "./api.ts";
import { Empty, JobCard, useApp, useLoad } from "./common.tsx";

/** Previous searches: every run of every search, and the jobs each run found. */
export function PreviousPage({ refresh, searchId, setSearchId, initialReport }: { initialReport: string | null; refresh: number; searchId: string | null; setSearchId: (id: string | null) => void }) {
  const { now } = useApp();
  const [searches] = useLoad<any[]>("/searches", [refresh]);
  const [reports, err] = useLoad<any[]>(`/reports${searchId ? `?searchId=${searchId}` : ""}`, [refresh]);
  const [openId, setOpenId] = useState<string | null>(initialReport);
  const [report, setReport] = useState<any>(null);
  const [hideEmpty, setHideEmpty] = useState(true);
  const [sortByFit, setSortByFit] = useState(false);
  const selectSearch = (id: string | null) => { setOpenId(null); setSearchId(id); };
  useEffect(() => {
    let active = true;
    if (openId) api(`/reports/${openId}`).then(r => { if (active) setReport(r); }).catch(() => { /* Retry on reconnect. */ });
    return () => { active = false; };
  }, [openId, refresh]);
  useEffect(() => { setReport(null); }, [openId]);
  // Searches that were deleted still have their reports: list them by the name stored with the report.
  const names = new Map<string, string>([...(reports ?? []).map(r => [r.searchId, r.searchName] as [string, string]), ...(searches ?? []).map(s => [s.id, s.name] as [string, string])]);
  const shown = (reports ?? []).filter(r => !hideEmpty || r.jobCount);

  return (
    <div className="results">
      <aside className="filter-list" aria-label="Searches">
        <button className={!searchId ? "on" : ""} onClick={() => selectSearch(null)}>{t("All searches","Все поиски")}</button>
        {[...names].map(([id, name]) => <button key={id} className={searchId === id ? "on" : ""} onClick={() => selectSearch(id)}>{name}</button>)}
      </aside>
      <div>
        {report ? (
          <>
            <button className="text" onClick={() => setOpenId(null)}>← Back to runs</button>
            <div className="report-head">
              <div>
                <h2>{report.searchName}</h2>
                <p className="muted">{new Date(report.createdAt).toLocaleString()} · {report.spec.startDate ? "Since " + report.spec.startDate : label(PERIODS, report.spec.postedWithinHours).toLowerCase()} · “{report.spec.prompt}”</p>
              </div>
            </div>
            <p>{report.summary}</p>
            <p className="muted small">Checked {report.coverage.sourcesPolled} of {report.coverage.sourcesPlanned} job sources
              {report.coverage.sourcesBlocked ? ` · ${report.coverage.sourcesBlocked} refused automated requests and were left alone` : ""}
              {report.coverage.sourcesDeferred ? ` · ${report.coverage.sourcesDeferred} continue on the next run` : ""}
              {report.coverage.sourcesFailed ? ` · ${report.coverage.sourcesFailed} failed` : ""}</p>
            {!!report.keywordSuggestions.length && (
              <div className="card tip">
                <h3>Skills these jobs ask for that your resume doesn't mention</h3>
                <p className="keywords">{report.keywordSuggestions.map((k: any) => <span key={k.keyword} className="missing">{k.keyword} · {k.jobs}</span>)}</p>
                <p className="muted small">Add only what you can honestly claim.</p>
              </div>
            )}
            {!!report.jobs.length && <FitBar report={report} setReport={setReport} sortByFit={sortByFit} setSortByFit={setSortByFit} />}
            {(sortByFit ? [...report.jobs].sort((a: any, b: any) => (b.fit?.score ?? -1) - (a.fit?.score ?? -1)) : report.jobs)
              .map((j: any) => <JobCard key={j.key} j={j} fromSearch={report.searchId} />)}
          </>
        ) : (
          <>
            <div className="section-head">
              <h2>{searchId ? names.get(searchId) : t("Previous searches","История поиска")}</h2>
              <label className="check"><input type="checkbox" checked={hideEmpty} onChange={e => setHideEmpty(e.target.checked)} /> Hide runs with no new jobs</label>
            </div>
            {err && <p className="error">{err}</p>}
            {searchId && <SearchStats searchId={searchId} refresh={refresh} />}
            {reports && !shown.length && <Empty title={t("No results yet","Пока нет результатов")}>{t("Each time a search runs, the new jobs that fit it are kept here. A job appears only once per search.","Здесь появятся подходящие вакансии без повторов.")}</Empty>}
            {shown.map(r => (
              <button key={r.id} className="card row" onClick={() => setOpenId(r.id)}>
                <div>
                  <strong>{r.jobCount} job{r.jobCount === 1 ? "" : "s"}</strong> <span className="muted">· {r.searchName} · {ago(r.createdAt, now)}</span>
                  <p>{r.summary}</p>
                </div>
                <span aria-hidden className="chev">›</span>
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/** AI fit scores for a report's jobs, 25 at a time; then an option to list the best fits first. */
function FitBar({ report, setReport, sortByFit, setSortByFit }: { report: any; setReport: (r: any) => void; sortByFit: boolean; setSortByFit: (b: boolean) => void }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const left = report.jobs.filter((j: any) => !j.fit).length;
  const score = async () => {
    setBusy(true);
    try { const r = await api(`/reports/${report.id}/fit`, { method: "POST" }); setReport(r); setSortByFit(true); toast(`Scored with ${r.fitModel}.${r.remaining ? ` ${r.remaining} left: press again.` : ""}`); }
    catch (e: any) { toast(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="row-inline fitbar">
      {report.spec.autoFit && left > 0 && <span className="muted small">{left} awaiting scores</span>}
      {left > 0 && <button className="tonal" disabled={busy} onClick={score}>{busy ? "Scoring… (up to a minute)" : `Score fit with AI${left > 25 ? " (next 25)" : ""}`}</button>}
      {left < report.jobs.length && <label className="check"><input type="checkbox" checked={sortByFit} onChange={e => setSortByFit(e.target.checked)} /> Best fit first</label>}
      <span className="muted small">The AI compares each posting with the role part of your resume (no name or contact details).</span>
    </div>
  );
}

/** Descriptive statistics for one search across all its runs. */
function SearchStats({ searchId, refresh }: { searchId: string; refresh: number }) {
  const [s] = useLoad<any>(`/searches/${searchId}/stats`, [refresh]);
  if (!s) return null;
  const pct = (n: number) => s.jobsReported ? `${Math.round((n / s.jobsReported) * 100)}%` : "—";
  const maxWeek = Math.max(1, ...s.weekly.map((w: any) => w.jobs));
  return (
    <section className="card stats">
      <h3>{t("This search so far","Статистика поиска")}</h3>
      <div className="stat-row">
        <div><strong>{s.jobsReported}</strong><span>jobs found in {s.runsWithJobs} of {s.runs} runs</span></div>
        <div><strong>{s.companies}</strong><span>employers</span></div>
        <div><strong>{s.openNow.total}</strong><span>matching jobs open now ({s.openNow.entry} entry level)</span></div>
        <div><strong>{s.experience.median ?? "—"}</strong><span>median years asked ({s.experience.stated} jobs state it)</span></div>
      </div>
      <div className="grid2">
        <div>
          <h4>{t("Most requested skills","Востребованные навыки")}</h4>
          <ul className="bars">{s.skills.slice(0, 12).map((k: any) => (
            <li key={k.skill}><span className={k.onResume ? "" : "missing"}>{k.skill}</span><i style={{ width: `${k.share}%` }} /><b>{k.share}%</b></li>))}</ul>
          {!!s.missing.length && <p className="muted small">Highlighted: not on your resume. Add only what you can honestly claim.</p>}
        </div>
        <div>
          <h4>{t("New jobs per week","Новые вакансии по неделям")}</h4>
          <div className="spark" role="img" aria-label={`Jobs per week: ${s.weekly.map((w: any) => w.jobs).join(", ")}`}>
            {s.weekly.map((w: any) => <span key={w.week} title={`Week of ${w.week}: ${w.jobs}`} style={{ height: `${Math.max(4, (w.jobs / maxWeek) * 100)}%` }} />)}
          </div>
          <h4>{t("Where and what level","Регион и уровень")}</h4>
          <p className="small">Remote {pct(s.location.remote)}{s.byCity.length ? ` · ${s.byCity.slice(0, 4).map(([c, n]: any) => `${c} ${n}`).join(", ")}` : ""}</p>
          <p className="small">{s.byLevel.map(([l, n]: any) => `${label(LEVELS, l)} ${n}`).join(" · ")}</p>
          {s.citizenship > 0 && <p className="small">{pct(s.citizenship)} mention US citizenship or clearance</p>}
          <h4>{t("Top employers","Ведущие работодатели")}</h4>
          <p className="small">{s.topCompanies.slice(0, 8).map(([c, n]: any) => `${c} (${n})`).join(", ") || "—"}</p>
        </div>
      </div>
    </section>
  );
}

const STATUSES: [string, string][] =[["saved", "Saved"], ["applied", "Applied"], ["interviewing", "Interviewing"], ["offer", "Offer"], ["rejected", "Not selected"]];

/** Saved jobs from any search, with a status and notes. */
export function SavedPage({ refresh }: { refresh: number }) {
  const { toast } = useApp();
  const [list, err, reload] = useLoad<any[]>("/saved", [refresh]);
  const [status, setStatus] = useState("");
  const update = async (key: string, body: object) => { try { await api(`/saved/${encodeURIComponent(key)}`, { method: "PUT", body }); reload(); } catch (e: any) { toast(e.message); } };
  const shown = (list ?? []).filter(s => !status || s.status === status);
  const counts = Object.fromEntries(STATUSES.map(([k]) => [k, (list ?? []).filter(s => s.status === k).length]));
  return (
    <div>
      <div className="section-head">
        <h2>{t("Saved jobs","Избранное")}</h2>
        <div className="chips">
          <button className={`filter ${!status ? "on" : ""}`} onClick={() => setStatus("")}>All · {list?.length ?? 0}</button>
          {STATUSES.map(([k, v]) => <button key={k} className={`filter ${status === k ? "on" : ""}`} onClick={() => setStatus(k)}>{v} · {counts[k]}</button>)}
        </div>
      </div>
      {err && <p className="error">{err}</p>}
      {list && !shown.length && <Empty title={list.length ? t("Nothing with this status","Нет вакансий с таким статусом") : t("No saved jobs","Нет сохранённых вакансий")}>{t("Press ☆ Save on any job in Previous searches to keep it here.","Нажмите «☆ Сохранить» в истории поиска.")}</Empty>}
      {shown.map(s => (
        <JobCard key={s.key} j={s.job}>
          <div className="saved-meta">
            <label>Status
              <select value={s.status} onChange={e => update(s.key, { status: e.target.value })}>{STATUSES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            </label>
            <label className="grow">Notes
              <textarea rows={2} defaultValue={s.note} placeholder="Recruiter, referral, deadline…" onBlur={e => e.target.value !== s.note && update(s.key, { note: e.target.value })} />
            </label>
          </div>
        </JobCard>
      ))}
    </div>
  );
}
