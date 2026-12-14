import { useEffect, useRef, useState } from "react";
import { api, ago, inTime, FREQUENCIES, PERIODS, LEVELS, label } from "./api.ts";
import { ChipInput, Empty, useApp, useLoad } from "./common.tsx";

interface Expansion { same: string[]; adjacent: string[]; exclude: string[]; useAdjacent: boolean; source: string; model: string | null; note: string; generatedAt: string; error?: string }
interface Spec { startDate?: string | null; autoFit?: boolean; name: string; prompt: string; levels: string[]; location: { dfw: boolean; cities: string[]; remoteUS: boolean }; postedWithinHours: number; intervalMinutes: number; hideCitizenship: boolean; expansion: Expansion | null }
const BLANK: Spec = { name: "", prompt: "", levels: ["entry", "intern", "entry-by-description", "unspecified"], location: { dfw: true, cities: [], remoteUS: true }, postedWithinHours: 24, intervalMinutes: 60, hideCitizenship: false, expansion: null };
const SOURCE: Record<string, string> = { "claude-code": "Claude (your subscription, via Claude Code)", "claude-api": "Claude (API key)", ollama: "local model (Ollama)", "built-in": "built-in title list" };

/** Other ways employers title the same work: written by the agent, editable here, used by every run of the search. */
function WordingPanel({ prompt, value, onChange }: { prompt: string; value: Expansion | null; onChange: (e: Expansion | null) => void }) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null), [open, setOpen] = useState(false);
  const generate = async () => {
    setBusy(true); setErr(null);
    try { const e = await api<Expansion>("/expand", { method: "POST", body: { prompt } }); onChange({ ...e, useAdjacent: value?.useAdjacent ?? false }); setOpen(true); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const total = value ? value.same.length + (value.useAdjacent ? value.adjacent.length : 0) : 0;
  return (
    <fieldset className="wording">
      <legend>Other job titles for this work</legend>
      {!value ? (
        <p className="muted small">Employers title the same job differently ("Application Developer", "Programmer Analyst", "SDE I"…). An AI agent reads your request and resume and lists the wordings to look for. If you skip this, it runs when you start the search.</p>
      ) : (
        <p className="small">
          <b>{total} wordings</b>, {value.exclude.length} excluded · by {SOURCE[value.source] ?? value.source}
          {value.note && <span className="muted"> — {value.note}</span>}
          {value.error && <span className="warn-text"> ({value.error})</span>}
          {" "}<button className="text" onClick={() => setOpen(!open)}>{open ? "Hide" : "Review and edit"}</button>
        </p>
      )}
      {value && open && (
        <div className="wording-lists">
          <label>Same work — titles to look for<ChipInput values={value.same} onChange={v => onChange({ ...value, same: v })} placeholder="Add a title" /></label>
          {!!value.adjacent.length && (
            <div>
              <label className="check"><input type="checkbox" checked={value.useAdjacent} onChange={e => onChange({ ...value, useAdjacent: e.target.checked })} /> Also look for related roles your resume fits</label>
              {value.useAdjacent && <ChipInput values={value.adjacent} onChange={v => onChange({ ...value, adjacent: v })} placeholder="Add a related title" />}
              {!value.useAdjacent && <p className="muted small">{value.adjacent.join(" · ")}</p>}
            </div>
          )}
          <label>Skip titles containing<ChipInput values={value.exclude} onChange={v => onChange({ ...value, exclude: v })} placeholder="Add a word or phrase" /></label>
        </div>
      )}
      <button className="outlined" disabled={busy || !prompt.trim()} onClick={generate}>{busy ? "Asking the agent… (up to a minute)" : value ? "Write them again" : "Find other job titles"}</button>
      {err && <p className="error">{err}</p>}
    </fieldset>
  );
}
const EXAMPLES = ["New grad SWE, start in 2027 strictly", "Entry level software engineer, junior developer", "Associate product manager or product analyst", "Data analyst, business intelligence analyst", "IT support, help desk, desktop support", "SWE intern, summer 2027"];

const whereText = (l: Spec["location"]) => [l.dfw ? (l.cities.length ? l.cities.join(", ") : "Dallas–Fort Worth") : null, l.remoteUS ? "Remote (US)" : null].filter(Boolean).join(" + ");

function SearchForm({ editing, onDone, cities }: { editing: any | null; onDone: (msg: string) => void; cities: string[] }) {
  const [s, setS] = useState<Spec>(editing ? { ...BLANK, ...editing } : BLANK);
  const [levelsTouched, setLevelsTouched] = useState(!!editing);
  const [preview, setPreview] = useState<any>(null), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => { setS(editing ? { ...BLANK, ...editing } : BLANK); setLevelsTouched(!!editing); setErr(null); }, [editing?.id]);
  // Live interpretation + how many jobs already collected would match.
  useEffect(() => {
    clearTimeout(timer.current);
    if (!s.prompt.trim()) { setPreview(null); return; }
    timer.current = window.setTimeout(() => api("/searches/preview", { method: "POST", body: s }).then(p => {
      setPreview(p);
      if (!levelsTouched && p.suggestedLevels) setS(x => ({ ...x, levels: [...new Set([...p.suggestedLevels, ...(p.suggestedLevels.includes("mid-senior") ? [] : ["unspecified"])])] }));
    }).catch(() => {}), 400);
    return () => clearTimeout(timer.current);
  }, [s.prompt, s.levels.join(), s.location.dfw, s.location.remoteUS, s.location.cities.join(), s.postedWithinHours, s.startDate, s.hideCitizenship, JSON.stringify(s.expansion)]);

  const toggleLevel = (v: string) => { setLevelsTouched(true); setS({ ...s, levels: s.levels.includes(v) ? s.levels.filter(x => x !== v) : [...s.levels, v] }); };
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      if (editing) {
        const stale = s.prompt !== editing.prompt && s.expansion?.generatedAt === editing.expansion?.generatedAt;
        await api(`/searches/${editing.id}`, { method: "PUT", body: stale ? { ...s, expansion: undefined } : s }); onDone("Search updated.");
      }
      else { await api("/searches", { method: "POST", body: s }); onDone("Search created. It is running now; results appear under Previous searches."); setS(BLANK); setLevelsTouched(false); }
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="card form">
      <h2>{editing ? `Edit “${editing.name}”` : "New search"}</h2>
      <label className="big">What roles do you want?
        <textarea rows={3} value={s.prompt} placeholder="e.g. Entry level software engineer, junior developer or data analyst" onChange={e => setS({ ...s, prompt: e.target.value })} />
      </label>
      {!s.prompt && <p className="examples">Try: {EXAMPLES.map(x => <button key={x} className="chip-btn" onClick={() => setS({ ...s, prompt: x })}>{x}</button>)}</p>}
      {preview && (
        <p className="interpretation">
          <span>{preview.interpretation}</span>
          {preview.error ? <span className="muted"> · {preview.error}</span>
            : <span className="muted"> · {preview.inPeriod} already-found job{preview.inPeriod === 1 ? "" : "s"} in this period, {preview.anyTime} at any time{preview.sample?.length ? `, e.g. ${preview.sample.slice(0, 2).map((x: any) => `${x.title} (${x.company})`).join("; ")}` : ""}</span>}
        </p>
      )}

      <WordingPanel prompt={s.prompt} value={s.expansion} onChange={e => setS({ ...s, expansion: e })} />

      <fieldset><legend>Experience level</legend>
        <div className="chips">{LEVELS.map(([k, v]) => <button key={k} className={`filter ${s.levels.includes(k) ? "on" : ""}`} aria-pressed={s.levels.includes(k)} onClick={() => toggleLevel(k)}>{v}</button>)}</div>
      </fieldset>

      <fieldset><legend>Location</legend>
        <label className="check"><input type="checkbox" checked={s.location.dfw} onChange={e => setS({ ...s, location: { ...s.location, dfw: e.target.checked } })} /> Dallas–Fort Worth (11 counties)</label>
        {s.location.dfw && <div className="indent"><ChipInput values={s.location.cities} onChange={v => setS({ ...s, location: { ...s.location, cities: v } })} placeholder="All DFW cities — or add specific ones (Fort Worth, Plano…)" suggestions={cities} /></div>}
        <label className="check"><input type="checkbox" checked={s.location.remoteUS} onChange={e => setS({ ...s, location: { ...s.location, remoteUS: e.target.checked } })} /> Remote, anywhere in the US</label>
      </fieldset>

      <div className="grid2">
        <label>How often to search
          <select value={s.intervalMinutes} onChange={e => setS({ ...s, intervalMinutes: Number(e.target.value) })}>{FREQUENCIES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label>Initial lookback
          <select disabled={!!s.startDate} value={s.postedWithinHours} onChange={e => setS({ ...s, postedWithinHours: Number(e.target.value) })}>{PERIODS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        <label>Or posted since (UTC)
          <input type="date" value={s.startDate ?? ""} max={new Date().toISOString().slice(0, 10)} onChange={e => setS({ ...s, startDate: e.target.value || null })} />
        </label>
      </div>
      <p className="muted small">This date filters when jobs were posted. For an employment start, type “start in Summer 2027 strictly” in the role prompt. Later runs catch up after missed checks. Undated jobs already on a new board are skipped.</p>
      <label className="check"><input type="checkbox" checked={!!s.autoFit} onChange={e => setS({ ...s, autoFit: e.target.checked })} /> Automatically score new matches with AI</label>
      <p className="muted small">Sends shortlisted job details and a resume summary to your configured provider in batches of up to 25. This can use subscription or API credits. Reports remain available while scores are pending.</p>
      <label className="check"><input type="checkbox" checked={s.hideCitizenship} onChange={e => setS({ ...s, hideCitizenship: e.target.checked })} /> Hide jobs that require US citizenship or a security clearance</label>
      <label>Name (optional)<input value={s.name} placeholder={s.prompt.slice(0, 60) || "Named after the roles"} onChange={e => setS({ ...s, name: e.target.value })} /></label>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="form-actions">
        {editing && <button className="outlined" onClick={() => onDone("")}>Cancel</button>}
        <button className="filled" disabled={busy || !s.prompt.trim()} onClick={submit}>{busy ? (s.expansion ? "Saving…" : "Writing title wordings…") : editing ? "Save changes" : "Start search"}</button>
      </div>
    </div>
  );
}

export function SearchPage({ refresh, openResults }: { refresh: number; openResults: (searchId: string, reportId?: string) => void }) {
  const { now, toast } = useApp();
  const [list, err, reload] = useLoad<any[]>("/searches", [refresh]);
  const [cities] = useLoad<{ name: string }[]>("/cities");
  const [editing, setEditing] = useState<any | null>(null);
  const act = async (fn: () => Promise<unknown>, msg?: string) => { try { await fn(); if (msg) toast(msg); reload(); } catch (e: any) { toast(e.message); } };
  return (
    <div className="two-col">
      <SearchForm editing={editing} cities={(cities ?? []).map(c => c.name)} onDone={m => { setEditing(null); if (m) toast(m); reload(); }} />
      <div>
        <h2>Your searches</h2>
        {err && <p className="error">{err}</p>}
        {list && !list.length && <Empty title="No searches yet">Describe the roles you want on the left. The first results come from jobs already collected; new postings are checked on your schedule.</Empty>}
        {list?.map(s => (
          <div key={s.id} className={`card search ${s.enabled ? "" : "paused"}`}>
            <div className="job-head">
              <div>
                <h3>{s.name}</h3>
                <p className="muted small">{s.interpretation}</p>
              </div>
              <label className="switch" title={s.enabled ? "Pause" : "Resume"}>
                <input type="checkbox" checked={s.enabled} onChange={e => act(() => api(`/searches/${s.id}`, { method: "PUT", body: { enabled: e.target.checked } }), e.target.checked ? "Search resumed." : "Search paused.")} />
                <span>{s.enabled ? "On" : "Paused"}</span>
              </label>
            </div>
            <div className="chips">
              <span className="chip">{whereText(s.location)}</span>
              <span className="chip">{s.startDate ? "Since " + s.startDate : label(PERIODS, s.postedWithinHours)}</span>
              <span className="chip">{label(FREQUENCIES, s.intervalMinutes)}</span>
              <span className="chip">{s.levels.map((l: string) => label(LEVELS, l)).join(", ")}</span>
            </div>
            <p className="status-line">
              {s.running ? <span className="live">● Searching now…</span> : s.queued ? <span className="live">Waiting for the current run…</span>
                : s.enabled ? <>Next run {inTime(s.nextRunAt, now)}</> : <>Paused</>}
              {s.lastRunAt && <> · last run {ago(s.lastRunAt, now)}</>}
              {" · "}{s.jobsFound} job{s.jobsFound === 1 ? "" : "s"} found in {s.reports} run{s.reports === 1 ? "" : "s"}
            </p>
            {s.lastReport?.pendingScores > 0 && <p className="muted small" role="status">
              Latest report available · {s.lastReport.pendingScores} of {s.lastReport.jobs} scores pending{!s.enabled || !s.autoFit ? " (automatic scoring paused)" : ""}
            </p>}
            <div className="card-actions">
              {s.lastReport && <button className="tonal" onClick={() => openResults(s.id, s.lastReport.id)}>Latest report · {s.lastReport.jobs} new</button>}
              <button className="outlined" onClick={() => openResults(s.id)}>All results</button>
              <button className="outlined" disabled={s.running || s.queued} onClick={() => act(async () => {
                const result = await api(`/searches/${s.id}/run`, { method: "POST" });
                toast(result.queued ? "Queued on your PC." : "Searching on your PC. You can leave this screen.");
              })}>Run now</button>
              <button className="text" onClick={() => { setEditing(s); window.scrollTo({ top: 0, behavior: "smooth" }); }}>Edit</button>
              <button className="text danger" onClick={() => { if (confirm(`Delete “${s.name}”? Its previous results stay in Previous searches.`)) act(() => api(`/searches/${s.id}`, { method: "DELETE" }), "Search deleted."); }}>Delete</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
