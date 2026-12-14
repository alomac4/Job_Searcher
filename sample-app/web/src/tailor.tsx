import { PdfPreview } from "./pdf-preview.tsx";
import { useEffect, useState } from "react";
import { api, fileToBase64 } from "./api.ts";

type Project = {name:string; url:string; skills:string; bullets:string[]; approved?:boolean};
type Draft = {titleOnly?:boolean;pdf?:string;result:string;before:string[];after:string[];missing:string[];selected:string[];warning?:string;model?:string};
// Reuse the user's reviewed library across jobs in this session.
let library: Project[] = [];
let source = "";
let owner = "";

export function Tailor({jobKey,jobName,onUse}: {jobKey?:string;jobName?:string;onUse?:(pdf:string)=>Promise<void>}) {
  const [ready,setReady] = useState(false);
  const [using,setUsing] = useState(false);
  const [opened,setOpened] = useState(false);
  const [template,setTemplate] = useState(source);
  const [projects,setProjects] = useState(library);
  const [username,setUsername] = useState(owner);
  const [description,setDescription] = useState("");
  const [useAI,setAI] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [draft,setDraft] = useState<Draft|null>(null);
  useEffect(()=>{
    if (!jobKey) return;
    let active=true;
    const timer=setTimeout(()=>{
      if (active) void execute(async()=>{
        const result=await api<Draft>("/resume/tailor",{method:"POST",body:{key:jobKey,template:"saved",projects:[],useAI:false}});
        if (active) setDraft(result);
      });
    },0);
    return ()=>{active=false;clearTimeout(timer);};
  },[jobKey]);
  async function applyReviewed(){
    if (!draft?.pdf || !onUse || !ready) return;
    setUsing(true);
    setError("");
    try { await onUse(draft.pdf); setOpened(true); }
    catch(e){setError((e as Error).message);}
    finally {setUsing(false);}
  }
  function update(rows:Project[]) {
    library = rows;
    setProjects(rows);
    setDraft(null);
  }
  async function execute(action:()=>Promise<void>) {
    setBusy(true);
    setReady(false);
    setOpened(false);
    setError("");
    setDraft(null);
    try { await action(); }
    catch(e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function importProjects() {
    const repos = await api<Project[]>("/projects/"+encodeURIComponent(username.trim()));
    owner = username;
    update(repos.map(repo=>projects.find(p=>p.url===repo.url) ?? repo));
    if (!repos.length) setError("No public repositories found.");
  }
  async function generate() {
    const body = {template, key:jobKey, description, useAI, projects:projects.filter(p=>p.approved)};
    setDraft(await api<Draft>("/resume/tailor",{method:"POST",body}));
  }
  function download() {
    if (!draft) return;
    const file = draft.pdf ? new Blob([Uint8Array.from(atob(draft.pdf),c=>c.charCodeAt(0))],{type:"application/pdf"}) :
      new Blob([draft.result],{type:"text/plain;charset=utf-8"});
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = "resume-"+(jobKey ?? "tailored").replace(/[^a-z0-9_-]/gi,"-")+(draft.pdf?".pdf":".tex");
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  return <section className="card">
    <h3>{jobName ?? "Tailor your resume"}</h3>
    {jobKey && <p>Projects and skills are ranked for this job. Your original resume stays unchanged.</p>}
    <details open={!jobKey || (!!error && !draft)}>
    <summary>{jobKey ? "Change source or include approved GitHub projects" : "Resume and projects"}</summary>
    <p className="muted small">Upload your filled Jake’s Resume PDF or LaTeX source. Only Projects and Skills change. Your file and reviewed projects are reused for this session.</p>
    <fieldset disabled={busy}>
      <label>Original PDF or .tex {template && " · loaded"}<input type="file" accept=".tex,.pdf" onChange={e=>{
        const file=e.target.files?.[0];
        if(file) void execute(async()=>{source=/\.pdf$/i.test(file.name) ? "pdf:"+await fileToBase64(file) : await file.text();setTemplate(source);});
      }}/></label>
      {!jobKey && <label>Job description<textarea rows={5} value={description} onChange={e=>{setDescription(e.target.value);setDraft(null);}}/></label>}
      <label>GitHub username<input placeholder="Public repositories, including older projects" value={username} onChange={e=>setUsername(e.target.value)}/></label>
      <button className="outlined" disabled={!username.trim()} onClick={()=>execute(importProjects)}>Load projects</button>
      {!!projects.length && <p>Check only projects you contributed to. Verify the skills and write one bullet per line describing your work.</p>}
      {projects.map((p,i)=>{
        const change=(patch:Partial<Project>)=>update(projects.map((row,n)=>n===i?{...row,...patch}:row));
        return <div key={p.url}>
          <label className="check"><input type="checkbox" checked={!!p.approved} onChange={e=>change({approved:e.target.checked})}/>{p.name}</label>
          {p.approved && <>
            <a href={p.url} target="_blank" rel="noreferrer">Review repository</a>
            <label>Skills used<input value={p.skills} onChange={e=>change({skills:e.target.value})}/></label>
            <label>Your contributions<textarea rows={3} value={p.bullets.join("\n")} onChange={e=>change({bullets:e.target.value.split("\n")})}/></label>
          </>}
        </div>;
      })}
      <label className="check"><input type="checkbox" checked={useAI} onChange={e=>{setAI(e.target.checked);setDraft(null);}}/>Use my AI provider to rank projects with similar keyword coverage</label>
      <p className="muted small">AI receives the posting and candidate project details. Local matching works without AI.</p>
      <button className="filled" disabled={!template||(!jobKey&&!description.trim())} onClick={()=>execute(generate)}>Create draft</button>
    </fieldset>
    </details>
    {busy && <p role="status">Preparing resume…</p>}
    {error && <p role="alert">{error}</p>}
    {draft && <>
      {draft.titleOnly && <p role="status">Only the job title was available for matching.</p>}
      <p>{draft.warning || draft.model || "Local matching"} · Matched keywords {draft.before.length} → {draft.after.length} of {draft.after.length+draft.missing.length}</p>
      <p>Matched · {draft.after.join(", ") || "None detected"}</p>
      <p>Missing · {draft.missing.join(", ") || "None detected"}</p>
      <ul>{draft.selected.map((s,i)=><li key={i}>{s}</li>)}</ul>
      {draft.pdf ? <PdfPreview pdf={draft.pdf} ready={()=>setReady(true)}/> :
        <textarea aria-label="Resume preview" readOnly rows={10} value={draft.result}/>}
      {draft.pdf && onUse && <>
        <p className="muted small">Review the PDF, then open the application. Choose “Attach reviewed resume” at the resume field. You submit the final form.</p>
        <button className="filled" disabled={!ready || using} onClick={applyReviewed}>{using ? "Opening…" : opened ? "Reopen application" : "Apply with this resume"}</button>{" "}
      </>}
      <button className="tonal" onClick={download}>Download {draft.pdf?"PDF":".tex"}</button>
      {!draft.pdf && <p className="muted small">Compile in your original LaTeX project to check line wrapping and page length.</p>}
    </>}
  </section>;
}
