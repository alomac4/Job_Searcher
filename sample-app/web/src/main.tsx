import { StrictMode, useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, AuthError, setToken, subscribe, token, forgetToken, ago } from "./api.ts";
import { Ctx, androidApp, useLoad } from "./common.tsx";
import { ResumeEditor, ResumePage, ResumeUpload, type ParsedResume } from "./resume.tsx";
import { SearchPage } from "./search.tsx";
import { PreviousPage, SavedPage } from "./results.tsx";
import "./style.css";

type Page = "search" | "previous" | "saved" | "resume" | "settings";
const NAV: [Page, string, string][] = [["search", "Search", "🔍"], ["previous", "Previous searches", "🗂️"], ["saved", "Saved jobs", "★"]];

function useNow(ms = 30000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

function Connect({ onDone }: { onDone: () => void }) {
  const [v, setV] = useState(""), [err, setErr] = useState<string | null>(null);
  const pair = async () => {
    setErr(null);
    try {
      const r = await fetch("/api/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: v }) });
      const b = await r.json().catch(() => ({}));
      if (!r.ok || !b.token) { setErr(b.error ?? `HTTP ${r.status}`); return; }
      setToken(b.token); onDone();
    } catch (e: any) { setErr(e.message); }
  };
  return (
    <main className="onboarding"><div className="card narrow">
      <h1>Connect to Job Monitor</h1>
      <p>On your PC open Job Monitor → Settings → Phone and other devices → <strong>Show pairing code</strong>, then type the 6 digits here.</p>
      <input value={v} onChange={e => setV(e.target.value)} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" aria-label="Pairing code" />
      <button className="filled" disabled={v.replace(/\D/g, "").length !== 6} onClick={pair}>Connect</button>
      {err && <p className="error">{err}</p>}
    </div></main>
  );
}

/** PC only: a short-lived code a phone trades for the access token. */
function PairingCode({ toast }: { toast: (m: string) => void }) {
  const [p, setP] = useState<{ code: string; expiresAt: string } | null>(null);
  const now = useNow(1000);
  const left = p ? Math.max(0, Date.parse(p.expiresAt) - now) : 0;
  const start = () => api("/pair/start", { method: "POST" }).then(setP).catch(e => toast(e.message));
  return p && left > 0
    ? <p>Pairing code: <strong style={{ fontSize: "1.6em", letterSpacing: ".15em" }}>{p.code}</strong> <span className="muted small">valid {Math.ceil(left / 60000)} more min, once</span></p>
    : <button className="outlined" onClick={start}>Show pairing code</button>;
}

/** First launch: import the resume (PDF/DOCX), review the parsed details, then continue to the app. */
function Onboarding({ onDone }: { onDone: () => void }) {
  const [parsed, setParsed] = useState<ParsedResume | null>(null);
  return (
    <main className="onboarding">
      {!parsed ? (
        <div className="narrow">
          <div className="brand big"><img src="/icon.svg" alt="" width={40} height={40} /> Job Monitor</div>
          <h1>Let's start with your resume</h1>
          <p className="muted">Job Monitor reads it to compare your skills with each job and, later, to fill in applications. You'll be able to check and correct everything it reads.</p>
          <ResumeUpload onParsed={setParsed} />
          <button className="text" onClick={onDone}>Skip for now</button>
        </div>
      ) : (
        <div className="wide"><ResumeEditor initial={parsed} saveLabel="Save and continue" onReplace={() => setParsed(null)} onSaved={onDone} /></div>
      )}
    </main>
  );
}

function AiSection({ s, status, save, toast, onChanged }: { s: any; status: any; save: (patch: object, msg?: string) => void; toast: (m: string) => void; onChanged: () => void }) {
  const [key, setKey] = useState(""), [ollama, setOllama] = useState({ url: s.ai.ollamaUrl, model: s.ai.ollamaModel });
  const ai = status?.ai;
  const setKeyNow = async (k: string | null) => {
    try { await api("/ai/key", { method: "PUT", body: { key: k } }); setKey(""); toast(k ? "API key saved (encrypted for your Windows account)." : "API key removed."); onChanged(); }
    catch (e: any) { toast(e.message); }
  };
  return (
    <section className="card">
      <h3>AI for job title wordings and fit scores</h3>
      <p className="muted small">When you create a search, an agent lists the other titles employers use for the same work and the titles to skip. On request or when automatic scoring is enabled, it scores how well each job fits your resume. Only role details from your resume are sent (headline, skills, past job titles, degree) — never your name or contact details.</p>
      <label>Use
        <select value={s.ai.provider} onChange={e => save({ ai: { ...s.ai, provider: e.target.value } })}>
          <option value="auto">Automatic: Claude Code if installed, otherwise a Claude API key</option>
          <option value="claude-code">Claude Code — your Claude subscription</option>
          <option value="claude-api">Claude API key — pay per use</option>
          <option value="codex">Codex CLI — your ChatGPT subscription</option>
          <option value="ollama">Local model (Ollama) — free, runs on this PC</option>
          <option value="none">No AI — built-in title list only</option>
        </select>
      </label>
      <ul className="ai-status small">
        <li>{ai?.claudeCode ? <>✓ Claude Code found. It uses your Claude subscription (counts toward its usage limits). <span className="muted">{ai.claudeCode}</span></> : <>✗ Claude Code not found. Install it (or the VS Code extension) and sign in with your Claude account.</>}</li>
        <li>{ai?.hasApiKey ? "✓ Claude API key saved." : "✗ No Claude API key."}</li>
        {s.ai.provider === "codex" && <li>{ai?.codex ? <>✓ Codex CLI found. It uses your ChatGPT plan (counts toward its usage limits). <span className="muted">{ai.codex}</span></> : <>✗ Codex CLI not found. Install it with <code>npm install -g @openai/codex</code>, then run <code>codex login</code> once.</>}</li>}
      </ul>
      {s.ai.provider === "codex" && (
        <label>Codex program (leave empty to find it automatically)
          <input defaultValue={s.ai.codexPath ?? ""} placeholder="C:\Users\you\AppData\Roaming\npm\codex.cmd" onBlur={e => e.target.value !== (s.ai.codexPath ?? "") && save({ ai: { ...s.ai, codexPath: e.target.value } })} />
        </label>
      )}
      {(s.ai.provider === "claude-code" || s.ai.provider === "auto") && (
        <label>Claude Code program (leave empty to find it automatically)
          <input defaultValue={s.ai.claudeCodePath} placeholder="C:\Users\you\.local\bin\claude.exe" onBlur={e => e.target.value !== s.ai.claudeCodePath && save({ ai: { ...s.ai, claudeCodePath: e.target.value } })} />
        </label>
      )}
      {(s.ai.provider === "claude-api" || s.ai.provider === "auto") && (ai?.canStoreKey ? (
        <div className="row-inline">
          <label className="grow">Claude API key (from console.anthropic.com — billed separately from a Claude subscription)
            <input type="password" autoComplete="off" value={key} placeholder={ai?.hasApiKey ? "•••••••• saved" : "sk-ant-…"} onChange={e => setKey(e.target.value)} />
          </label>
          <button className="filled" disabled={!key.trim()} onClick={() => setKeyNow(key)}>Save key</button>
          {ai?.hasApiKey && <button className="text danger" onClick={() => setKeyNow(null)}>Remove</button>}
        </div>
      ) : <p className="muted small">To use an API key here, set ANTHROPIC_API_KEY before starting the server.</p>)}
      {s.ai.provider === "ollama" && (
        <div className="grid2">
          <label>Ollama address<input value={ollama.url} onChange={e => setOllama({ ...ollama, url: e.target.value })} onBlur={() => save({ ai: { ...s.ai, ollamaUrl: ollama.url } })} /></label>
          <label>Model<input value={ollama.model} onChange={e => setOllama({ ...ollama, model: e.target.value })} onBlur={() => save({ ai: { ...s.ai, ollamaModel: ollama.model } })} /></label>
        </div>
      )}
    </section>
  );
}

const APPLICANT_FIELDS: [string, string, string?][] = [
  ["firstName", "First name"], ["lastName", "Last name"], ["preferredName", "Preferred name"], ["email", "Email", "email"], ["phone", "Phone", "tel"],
  ["address1", "Street address"], ["city", "City"], ["state", "State"], ["postalCode", "ZIP code"], ["country", "Country"],
  ["linkedin", "LinkedIn URL", "url"], ["github", "GitHub URL", "url"], ["website", "Website / portfolio", "url"],
  ["school", "School or university"], ["degree", "Degree"], ["major", "Major or field of study"], ["graduation", "Graduation month and year"],
  ["race", "Race (optional, exact choice only)"], ["notice", "Notice period"], ["salary", "Desired annual salary (USD)"], ["startDate", "Available to start", "date"], ["howHeard", "How did you hear about us"],
];
const YES_NO: [string, string][] = [["authorizedUS", "Legally authorized to work in the US?"], ["needsSponsorship", "Will you need visa sponsorship, now or later?"], ["over18", "At least 18 years old?"], ["relocate", "Willing to relocate?"], ["travel", "Willing to travel?"], ["onsite", "Willing to work on-site?"], ["hybrid", "Willing to work hybrid?"], ["disability","Do you have a disability? (optional)"], ["veteran","Are you a veteran? (optional)"], ["hispanic","Hispanic or Latino? (optional)"]];

/** Details application forms ask for: the apply window fills them in. */
function ApplicantSection({ toast, autofill, finish }: { finish?: () => void; toast: (m: string) => void; autofill: boolean }) {
  const [a, setA] = useState<any>(null);
  useEffect(() => { api("/applicant").then(setA).catch(e => toast(e.message)); }, []);
  const [saving, setSaving] = useState(false);
  if (!a) return <p role="status">Loading application details…</p>;
  const saveNow = async () => { try { setSaving(true); setA(await api("/applicant", { method: "PUT", body: a })); toast("Application details saved."); finish?.(); } catch (e: any) { toast(e.message); } finally { setSaving(false); } };
  return (
    <section className="card">
      <h3>Application details (autofill)</h3>
      <p className="muted small">{autofill
        ? "“Apply · autofill” opens the employer's application inside Job Monitor and fills empty fields with these details, page after page. You check every answer, attach your resume and submit yourself. Leave voluntary questions blank to skip them. Draft with AI uses the question, job posting and resume evidence. Review each draft before inserting it."
        : "Autofill works in the desktop app on your PC and in the Android app. Here you can still keep these details ready."}</p>
      <div className="grid2">
        {APPLICANT_FIELDS.map(([k, l, type]) => <label key={k}>{l}<input type={type ?? "text"} value={a[k] ?? ""} onChange={e => setA({ ...a, [k]: e.target.value })} /></label>)}
        {YES_NO.map(([k, l]) => (
          <label key={k}>{l}
            <select value={a[k] ?? ""} onChange={e => setA({ ...a, [k]: e.target.value })}><option value="">Leave for me to answer</option><option value="yes">Yes</option><option value="no">No</option></select>
          </label>
        ))}
      </div>
      <button className="filled" disabled={saving} onClick={saveNow}>{saving ? "Saving…" : finish ? "Save and continue" : "Save details"}</button>
      <p className="muted small">Kept in Job Monitor's data folder on this PC and used only to fill forms you open.</p>
    </section>
  );
}

function SettingsPage({ status, onChanged, toast }: { status: any; onChanged: () => void; toast: (s: string) => void }) {
  const [s, , reload] = useLoad<any>("/settings");
  const [busy, setBusy] = useState(false);
  if (!s) return null;
  const save = async (patch: object, msg = "Saved.") => {
    try { const r = await api("/settings", { method: "PUT", body: { ...s, ...patch } }); reload(); onChanged(); toast(r.restartNeeded ? `${msg} Restart Job Monitor for this to take effect.` : msg); }
    catch (e: any) { toast(e.message); }
  };
  const importNow = async () => { setBusy(true); try { const r = await api("/research/import", { method: "POST" }); toast(`Loaded ${r.employers} employers.`); onChanged(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } };
  const st = status?.sourceStatus ?? {};
  return (
    <div className="narrow settings">
      <h2>Settings</h2>
      <section className="card">
        <h3>Employers searched</h3>
        <p>{status?.employers?.toLocaleString() ?? "…"} employers with {status?.sources?.toLocaleString() ?? "…"} job sources. {Object.entries(st).map(([k, v]) => `${v} ${k}`).join(" · ")}</p>
        <p className="muted small">Each search reads the employers' own career sites and job boards directly. Sites that refuse automated requests are left alone.
          {status?.estimate ? ` A full pass takes about ${status.estimate.fullPassMinutes} min; each run reads for up to ${s.runBudgetMinutes} min and continues where it stopped.` : ""}</p>
        <fieldset><legend>Include employers in tier</legend>
          {[["A", "A · has hired entry-level"], ["B", "B · hires tech/PM in DFW"], ["C", "C · likely"]].map(([t, l]) => (
            <label key={t} className="check"><input type="checkbox" checked={s.tiers.includes(t)} onChange={e => save({ tiers: e.target.checked ? [...s.tiers, t] : s.tiers.filter((x: string) => x !== t) })} /> {l}</label>
          ))}
        </fieldset>
        <label>Read job sources for up to
          <select value={s.runBudgetMinutes} onChange={e => save({ runBudgetMinutes: Number(e.target.value) })}>{[5, 10, 20, 30, 60].map(m => <option key={m} value={m}>{m} minutes per run</option>)}</select>
        </label>
        <button className="outlined" disabled={busy} onClick={importNow}>{busy ? "Loading…" : "Reload employer research"}</button>
        <p className="muted small">From {status?.researchDir}</p>
      </section>
      <AiSection s={s} status={status} save={save} toast={toast} onChanged={onChanged} />
      <ApplicantSection toast={toast} autofill={!!status?.autofill || !!androidApp} />
      <section className="card">
        <h3>Phone and other devices</h3>
        <label className="check"><input type="checkbox" checked={s.lan} onChange={e => save({ lan: e.target.checked })} /> Allow devices on my home network to connect</label>
        {status?.thisPc && s.lan !== status.listeningOnLan && <p role="status">Quit Job Monitor from the system tray and reopen it to apply this change.</p>}
        {androidApp && <p><button className="outlined" onClick={() => androidApp?.forgetPc()}>Connect this phone to a different PC</button></p>}
        {status?.listeningOnLan && status.lanUrls.length ? (
          <><p>In the Job Monitor Android app (or your phone's browser), enter this PC's address and a pairing code.</p>
            <ul>{status.lanUrls.map((u: string) => <li key={u}><code>{u.replace(/^http:\/\/|\/$/g, "")}</code></li>)}</ul>
            {status.thisPc && <PairingCode toast={toast} />}
            <p className="muted small">Addresses starting with 100. are Tailscale: they work away from home when the phone is on your tailnet. Allow Job Monitor through Windows Firewall for private networks only. The PC must be on for the phone to work.</p></>
        ) : <p className="muted small">Off: only this computer can use Job Monitor. Switch it on to connect the Android app.</p>}
      </section>
      <section className="card">
        <h3>Notifications</h3>
        <button className="outlined" onClick={() => Notification.requestPermission().then(p => toast(`Notifications: ${p}`))}>Allow notifications</button>
        <p className="muted small">You get a notification when a search finds new jobs. Job Monitor keeps running in the system tray after you close the window.</p>
      </section>
      <button className="text danger" onClick={() => { forgetToken(); location.reload(); }}>Disconnect this device</button>
    </div>
  );
}

function App() {
  const [authed, setAuthed] = useState(!!token());
  const [page, setPage] = useState<Page>("search");
  const [status, setStatus] = useState<any>(null);
  const [resume, setResume] = useState<ParsedResume | null | undefined>(undefined);
  const [reviewed, setReviewed] = useState(() => localStorage.getItem("applicationSetup") === "1");
  const [onboarded, setOnboarded] = useState(() => localStorage.getItem("onboarded") === "1");
  const [progress, setProgress] = useState<any>(null);
  const [toastMsg, setToast] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [resultsFor, setResultsFor] = useState<string | null>(null);
  const [initialReport, setInitialReport] = useState<string | null>(null);
  const [disconnected, setDisconnected] = useState(false);
  const showResults = (search: string | null, report?: string) => {
    setResultsFor(search);
    setInitialReport(report ?? null);
    setPage("previous");
  };
  const [savedKeys, setSavedKeys] = useState<Set<string>>(new Set());
  const now = useNow();
  const bump = () => setRefresh(x => x + 1);

  const loadStatus = useCallback(() => api("/status").then(s => { setStatus(s); setProgress(s.progress ?? (s.running ? { planned: s.running.sourcesPlanned } : null)); }).catch(e => { if (e instanceof AuthError) { forgetToken(); setAuthed(false); } }), []);
  const loadResume = useCallback(() => api("/resume").then(r => setResume(r)).catch(() => setDisconnected(true)), []);
  const loadSaved = useCallback(() => api<any[]>("/saved").then(xs => setSavedKeys(new Set(xs.map(x => x.key)))).catch(() => {}), []);
  useEffect(() => { if (authed) { loadStatus(); loadResume(); loadSaved(); } }, [authed, refresh]);
  useEffect(() => {
    if (!authed) return;
    return subscribe(e => {
      if (e.type === "hello") {
        setDisconnected(false);
        setProgress(e.progress ?? (e.running ? { planned: e.running.sourcesPlanned } : null));
        bump();
      }
      if (e.type === "sync") bump();
      if (e.type === "disconnected") setDisconnected(true);
      if (e.type === "run-started") { setProgress({ polled: 0, planned: e.run.sourcesPlanned, newJobs: 0 }); bump(); }
      if (e.type === "run-progress") setProgress(e);
      if (e.type === "fit-updated") {
        bump();
        const ready = e.completed ?? [];
        if (ready.length === 1) setToast(`${ready[0].searchName} · All ${ready[0].jobs} fit scores are ready.`);
        if (ready.length > 1) setToast(`Fit scores are ready for ${ready.length} reports.`);
      }
      if (e.type === "run-finished") { setProgress(null); bump(); }
      if (e.type === "report") {
        bump();
        if (!e.report.jobs) return;
        setToast(e.report.summary);
        if ("Notification" in window && Notification.permission === "granted") {
          const n = new Notification("Job Monitor", { body: e.report.summary, tag: e.report.id });
          n.onclick = () => { window.focus(); showResults(e.report.searchId, e.report.id); };
        }
      }
    });
  }, [authed]);
  useEffect(() => { if (toastMsg) { const t = setTimeout(() => setToast(null), 7000); return () => clearTimeout(t); } }, [toastMsg]);

  const ctx = useMemo(() => ({
    now, savedKeys, toast: setToast, autofill: !!status?.autofill || !!androidApp,
    toggleSave: async (key: string, fromSearch?: string | null) => {
      try {
        if (savedKeys.has(key)) { await api(`/saved/${encodeURIComponent(key)}`, { method: "DELETE" }); setToast("Removed from saved jobs."); }
        else { await api("/saved", { method: "POST", body: { key, fromSearch } }); setToast("Saved."); }
        await loadSaved(); bump();
      } catch (e: any) { setToast(e.message); }
    },
  }), [now, savedKeys, status?.autofill]);

  if (!authed) return <Connect onDone={() => setAuthed(true)} />;
  if (resume === undefined) return <p role="status">{disconnected ? "Reconnecting to Job Monitor on your PC…" : "Connecting to Job Monitor…"}</p>;
  if (!resume && !onboarded) return <Ctx.Provider value={ctx}><Onboarding onDone={() => { localStorage.setItem("onboarded", "1"); setOnboarded(true); loadResume(); }} /></Ctx.Provider>;

  if (!reviewed && status?.applicantReviewed === false) {
    const finish = () => { localStorage.setItem("applicationSetup", "1"); setReviewed(true); loadStatus(); };
    return <main className="onboarding"><div className="wide">
      <h1>Set up application autofill</h1>
      <p>Check the details from your resume and add answers you want to reuse. Leave anything job-specific blank. You can edit these later in Settings.</p>
      <button className="text" onClick={finish}>Skip for now</button>
      {toastMsg && <p role="alert">{toastMsg}</p>}
      <ApplicantSection toast={setToast} autofill={!!status.autofill || !!androidApp} finish={finish} />
    </div></main>;
  }
  const running = !!progress;
  return (
    <Ctx.Provider value={ctx}>
      <div className="app">
        <nav className="sidebar" aria-label="Sections">
          <div className="brand"><img src="/icon.svg" alt="" width={28} height={28} /> Job Monitor</div>
          {NAV.map(([k, l, i]) => (
            <button key={k} className={page === k ? "on" : ""} onClick={() => { if (k === "previous") showResults(null); else setPage(k); }}>
              <span aria-hidden className="ico">{i}</span>{l}{k === "saved" && savedKeys.size ? <span className="badge">{savedKeys.size}</span> : null}
            </button>
          ))}
          <div className="spacer" />
          <button className={page === "resume" ? "on" : ""} onClick={() => setPage("resume")}><span aria-hidden className="ico">👤</span>{resume?.profile.name || "My resume"}</button>
          <button className={page === "settings" ? "on" : ""} onClick={() => setPage("settings")}><span aria-hidden className="ico">⚙️</span>Settings</button>
        </nav>
        <div className="main">
          <header className="statusbar">
            {disconnected ? <span role="status">Reconnecting to the PC… Displayed results may be outdated.</span> : running
              ? <span className="live">● Checking job sources {progress.polled ?? 0}/{progress.planned ?? "…"}{progress.employer ? ` · ${progress.employer}` : ""}{progress.newJobs ? ` · ${progress.newJobs} new postings` : ""}</span>
              : <span className="muted">{status?.lastRun ? `Last checked ${ago(status.lastRun.finishedAt, now)}` : "Not checked yet"} · {status?.employers?.toLocaleString() ?? "…"} employers</span>}
            {!resume && <button className="text" onClick={() => setPage("resume")}>Add your resume to compare skills</button>}
          </header>
          <main className="content">
            {page === "search" && <SearchPage refresh={refresh} openResults={showResults} />}
            {page === "previous" && <PreviousPage key={initialReport ?? "history"} initialReport={initialReport} refresh={refresh} searchId={resultsFor} setSearchId={setResultsFor} />}
            {page === "saved" && <SavedPage refresh={refresh} />}
            {page === "resume" && <ResumePage resume={resume} onSaved={() => { setToast("Resume saved."); loadResume(); }} />}
            {page === "settings" && <SettingsPage status={status} onChanged={bump} toast={setToast} />}
          </main>
        </div>
        {toastMsg && <div className="toast" role="status" onClick={() => setToast(null)}>{toastMsg}</div>}
      </div>
    </Ctx.Provider>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
