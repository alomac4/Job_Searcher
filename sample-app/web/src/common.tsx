import { t } from "./language.tsx";
import { createContext, useContext, useEffect, useState } from "react";
import { Tailor } from "./tailor.tsx";
import { api, postedLabel, LEVELS, label } from "./api.ts";

/** Inside the Android app: its apply screen (WebView with the shared autofill script). */
export const androidApp = (window as any).JobMonitorAndroid as { openReviewed?: (url:string,details:string,pdf:string)=>void; openApply(url: string, detailsJson: string): void; forgetPc(): void } | undefined;

export const FAMILY: Record<string, string> = { swe: "Software", pm: "Product / project", tech: "Tech / IT / data", other:"Other roles" };

export interface AppCtx { now: number; savedKeys: Set<string>; toggleSave: (key: string, fromSearch?: string | null) => Promise<void>; toast: (s: string) => void; autofill: boolean }
export const Ctx = createContext<AppCtx>(null as unknown as AppCtx);
export const useApp = () => useContext(Ctx);

export function useLoad<T>(path: string | null, deps: unknown[] = []): [T | null, string | null, () => void] {
  const [data, setData] = useState<T | null>(null), [err, setErr] = useState<string | null>(null), [n, setN] = useState(0);
  useEffect(() => {
    if (!path) { setData(null); return; }
    let live = true;
    api<T>(path).then(d => { if (live) { setData(d); setErr(null); } }).catch(e => live && setErr(e.message));
    return () => { live = false; };
  }, [path, n, ...deps]);
  return [data, err, () => setN(x => x + 1)];
}

export function JobCard({ j, fromSearch = null, children }: { j: any; fromSearch?: string | null; children?: React.ReactNode }) {
  const { now, savedKeys, toggleSave, autofill, toast } = useApp();
  const preview = async () => {
    try {
      if (androidApp) androidApp.openApply(j.url, "null");
      else await api("/apply", { method: "POST", body: { url: j.url, preview: true } });
    } catch (e: any) { toast(e.message); }
  };
  const useReviewed = async (reviewedPdf:string) => {
    if (androidApp) {
      if (reviewedPdf.length>350000) throw Error("This PDF is too large to pass to the Android application. Use the desktop app instead.");
      if (!androidApp.openReviewed) throw Error("Install the updated Android app to attach the reviewed resume.");
      androidApp.openReviewed(j.url, JSON.stringify(await api("/applicant")),reviewedPdf);
    } else await api("/apply",{method:"POST",body:{url:j.url,reviewedPdf}});
  };
  const applyHere = () => androidApp
    ? api("/applicant").then(a => androidApp.openApply(j.url, JSON.stringify(a))).catch(e => toast(e.message))
    : api("/apply", { method: "POST", body: { url: j.url } }).catch(e => toast(e.message));
  const [open, setOpen] = useState(false), [desc, setDesc] = useState<string | null>(null);
  const saved = savedKeys.has(j.key);
  const [tailoring, setTailoring] = useState(false);
  const toggle = async () => {
    setOpen(!open);
    if (desc == null) api(`/jobs/${encodeURIComponent(j.key)}`).then(d => setDesc(d.description || "No description was published with this posting.")).catch(e => setDesc(e.message));
  };
  return (
    <article className="card job">
      <div className="job-head">
        <div className="job-title">
          <h3>{autofill && /^https:\/\//i.test(j.url)
            ? <button className="job-link" onClick={preview} title="View posting inside Job Monitor without autofill">{j.title}</button>
            : <a className="job-link" href={j.url} target="_blank" rel="noreferrer">{j.title}</a>}</h3>
          <p className="muted">{j.company} · {j.location}</p>
        </div>
        <div className="actions">
          <button className={saved ? "tonal" : "outlined"} onClick={() => toggleSave(j.key, fromSearch)} aria-pressed={saved}>{saved ? t("★ Saved","★ В избранном") : t("☆ Save","☆ Сохранить")}</button>
          {autofill
            ? <><button className="filled" onClick={applyHere} title="Opens the application in Job Monitor and fills in your details. You review and submit.">{t("Apply · autofill","Отклик · автозаполнение")}</button>
                <a className="outlined" href={j.url} target="_blank" rel="noreferrer" title="Open in your web browser">↗</a></>
            : <a className="filled" href={j.url} target="_blank" rel="noreferrer">{t("Apply ↗","Откликнуться ↗")}</a>}
        </div>
      </div>
      {j.startEvidence && <p className="fit good">Employment start · {j.startEvidence}</p>}
      {j.fit && (
        <p className={`fit ${j.fit.score >= 70 ? "good" : j.fit.score >= 45 ? "" : "low"}`} title="AI estimate from your resume and the posting">
          <strong>Fit {j.fit.score}</strong> · {j.fit.reason}
        </p>
      )}
      <div className="chips">
        {j.startup && <span className="chip">Startup source</span>}
        {/remote|worldwide|work from home/i.test(j.location) && <span className="chip">Check location eligibility</span>}
        <span className={`chip ${j.postedPrecision === "exact" ? "good" : ""}`}>{postedLabel(j, now)}</span>
        {j.via && <a className="chip" href={j.url} target="_blank" rel="noreferrer" title="Found on this job site; the link goes to its listing">via {j.via}</a>}
        <span className="chip">{FAMILY[j.family] ?? j.family}</span>
        <span className="chip">{label(LEVELS, j.level)}</span>
        {j.citizenOrClearance && <span className="chip warn">US citizenship / clearance</span>}
      </div>
      {!!j.keywords?.length && (
        <p className="keywords" title="Skills named in the posting. Highlighted ones are not on your resume.">
          {j.keywords.map((k: string) => <span key={k} className={j.missingKeywords?.includes(k) ? "missing" : ""}>{k}</span>)}
        </p>
      )}
      {children}
      <button className="text" onClick={()=>setTailoring(!tailoring)}>{tailoring ? t("Close resume preview","Закрыть просмотр") : t("Rework resume","Адаптировать резюме")}</button>
      {tailoring && <Tailor key={j.key} jobKey={j.key} jobName={j.company+" · "+j.title} onUse={autofill ? useReviewed : undefined}/>}
      <button className="text" onClick={toggle}>{open ? t("Hide description","Скрыть описание") : t("Show description","Показать описание")}</button>
      {open && <p className="desc">{desc ?? "Loading…"}</p>}
    </article>
  );
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return <div className="empty"><h3>{title}</h3>{children}</div>;
}

/** Editable list of short strings shown as chips. */
export function ChipInput({ values, onChange, placeholder, suggestions, allowComma }: { allowComma?:boolean; values: string[]; onChange: (v: string[]) => void; placeholder: string; suggestions?: string[] }) {
  const [v, setV] = useState("");
  const listId = suggestions ? `dl-${placeholder.replace(/\W/g, "")}` : undefined;
  const add = () => { const x = v.trim(); if (x && !values.some(y => y.toLowerCase() === x.toLowerCase())) onChange([...values, x]); setV(""); };
  return (
    <div className="chip-input">
      {values.map(s => <span key={s} className="chip removable">{s}<button aria-label={`Remove ${s}`} onClick={() => onChange(values.filter(x => x !== s))}>×</button></span>)}
      <input value={v} list={listId} placeholder={placeholder} onChange={e => setV(e.target.value)}
             onKeyDown={e => { if (e.key === "Enter" || (!allowComma && e.key === ",")) { e.preventDefault(); add(); } else if (e.key === "Backspace" && !v && values.length) onChange(values.slice(0, -1)); }}
             onBlur={add} />
      {suggestions && <datalist id={listId}>{suggestions.map(s => <option key={s} value={s} />)}</datalist>}
    </div>
  );
}
