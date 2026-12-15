import { t } from "./language.tsx";
import { useRef, useState } from "react";
import { api, fileToBase64 } from "./api.ts";
import { ChipInput } from "./common.tsx";

type Profile = {
  name: string; headline: string; email: string; phone: string; location: string; links: string[]; summary: string; skills: string[];
  experience: { title: string; company: string; location: string; start: string; end: string; bullets: string[] }[];
  education: { school: string; degree: string; field: string; end: string; details: string[] }[];
  projects: { name: string; description: string }[]; certifications: string[]; other: string[];
};
export interface ParsedResume { originalPdf?: string; fileName: string; text: string; profile: Profile }

const lines = (s: string) => s.split("\n").map(x => x.trim()).filter(Boolean);

/** Step 1: choose a PDF/DOCX; the server reads it and returns the parsed profile. */
export function ResumeUpload({ onParsed, compact = false }: { onParsed: (r: ParsedResume) => void; compact?: boolean }) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null), [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const read = async (f: File | undefined) => {
    if (!f) return;
    if (!/\.(pdf|docx)$/i.test(f.name)) { setErr("Choose a PDF or Word (.docx) file. Older .doc files: open in Word and save as .docx."); return; }
    if (f.size > 15 * 1024 * 1024) { setErr("That file is larger than 15 MB."); return; }
    setBusy(true); setErr(null);
    try {
      const data = await fileToBase64(f);
      const parsed = await api<ParsedResume>("/resume/parse", { method:"POST", body:{fileName:f.name,data} });
      onParsed({...parsed, originalPdf:/\.pdf$/i.test(f.name) && data.length < 999990 ? data : undefined});
    }
    catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };
  return (
    <div className={`dropzone ${drag ? "drag" : ""} ${compact ? "compact" : ""}`}
         onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
         onDrop={e => { e.preventDefault(); setDrag(false); read(e.dataTransfer.files[0]); }}>
      <div className="dz-icon" aria-hidden>📄</div>
      <p><strong>{busy ? "Reading your resume…" : t("Drop your resume here","Перетащите резюме сюда")}</strong></p>
      <p className="muted">{t("PDF or Word (.docx). It stays on this computer.","PDF или Word (.docx). Файл останется на этом компьютере.")}</p>
      <button className="filled" disabled={busy} onClick={() => input.current?.click()}>{t("Choose file","Выбрать файл")}</button>
      <input ref={input} type="file" hidden accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={e => read(e.target.files?.[0])} />
      {err && <p className="error" role="alert">{err}</p>}
    </div>
  );
}

/** Step 2: show what was read and let the user correct everything before saving. */
export function ResumeEditor({ initial, onSaved, onReplace, saveLabel = "Save resume" }: { initial: ParsedResume; onSaved: () => void; onReplace?: () => void; saveLabel?: string }) {
  const [p, setP] = useState<Profile>(initial.profile);
  const nextProject = useRef(0);
  const newProject = (project = { name: "", description: "" }) => ({ ...project, id: nextProject.current++ });
  const [projects, setProjects] = useState(() => initial.profile.projects.length
    ? initial.profile.projects.map(project => newProject(project)) : [newProject()]);
  function editProject(id: number, patch: Partial<Profile["projects"][number]>) {
    setProjects(rows => rows.map(row => row.id === id ? { ...row, ...patch } : row));
  }
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null), [showText, setShowText] = useState(false);
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => setP({ ...p, [k]: v });
  const setAt = <K extends "experience" | "education">(k: K, i: number, patch: Partial<Profile[K][number]>) => set(k, p[k].map((x, j) => j === i ? { ...x, ...patch } : x) as Profile[K]);
  const move = <K extends "experience" | "education">(k: K, i: number, d: number) => { const xs = [...p[k]]; const [x] = xs.splice(i, 1); xs.splice(i + d, 0, x!); set(k, xs as Profile[K]); };
  const save = async () => {
    setBusy(true); setErr(null);
    try { await api("/resume", { method: "PUT", body: { fileName: initial.fileName, text: initial.text, originalPdf:initial.originalPdf, profile: { ...p, projects: projects.map(({name, description}) => ({name: name.trim(), description: description.trim()})).filter(row => row.name || row.description) } } }); onSaved(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="resume-editor">
      <div className="editor-bar">
        <div><h2>{t("Check your resume details","Проверьте данные резюме")}</h2><p className="muted">Read from <b>{initial.fileName || "your resume"}</b>. Fix anything that was read wrong. These details are used to compare skills and, later, to fill in applications.</p></div>
        <div className="actions">
          {onReplace && <button className="outlined" onClick={onReplace}>{t("Use a different file","Выбрать другой файл")}</button>}
          <button className="filled" disabled={busy} onClick={save}>{busy ? "Saving…" : t(saveLabel,"Сохранить резюме")}</button>
        </div>
      </div>
      {err && <p className="error">{err}</p>}

      <section className="card">
        <h3>Contact</h3>
        <div className="grid2">
          <label>Full name<input value={p.name} onChange={e => set("name", e.target.value)} /></label>
          <label>{t("Headline","Должность")}<input value={p.headline} placeholder="Professional title or area of work" onChange={e => set("headline", e.target.value)} /></label>
          <label>Email<input type="email" value={p.email} onChange={e => set("email", e.target.value)} /></label>
          <label>Phone<input value={p.phone} onChange={e => set("phone", e.target.value)} /></label>
          <label>{t("Location","Местоположение")}<input value={p.location} placeholder="City, region or country" onChange={e => set("location", e.target.value)} /></label>
          <label>Links (one per line)<textarea rows={2} value={p.links.join("\n")} onChange={e => set("links", lines(e.target.value))} /></label>
        </div>
      </section>

      <section className="card">
        <h3>{t("Summary","О себе")}</h3>
        <textarea rows={3} value={p.summary} onChange={e => set("summary", e.target.value)} />
      </section>

      <section className="card">
        <h3>Skills <span className="muted small">({p.skills.length})</span></h3>
        <ChipInput values={p.skills} onChange={v => set("skills", v)} placeholder="Add a skill and press Enter" />
      </section>

      <section className="card">
        <div className="section-head"><h3>{t("Experience","Опыт работы")}</h3><button className="text" onClick={() => set("experience", [...p.experience, { title: "", company: "", location: "", start: "", end: "", bullets: [] }])}>+ Add position</button></div>
        {!p.experience.length && <p className="muted">No positions were found. Add them here.</p>}
        {p.experience.map((x, i) => (
          <div key={i} className="entry">
            <div className="grid3">
              <label>Job title<input value={x.title} onChange={e => setAt("experience", i, { title: e.target.value })} /></label>
              <label>Company<input value={x.company} onChange={e => setAt("experience", i, { company: e.target.value })} /></label>
              <label>{t("Location","Местоположение")}<input value={x.location} onChange={e => setAt("experience", i, { location: e.target.value })} /></label>
              <label>Start<input value={x.start} placeholder="May 2024" onChange={e => setAt("experience", i, { start: e.target.value })} /></label>
              <label>End<input value={x.end} placeholder="Present" onChange={e => setAt("experience", i, { end: e.target.value })} /></label>
            </div>
            <label>What you did (one point per line)<textarea rows={Math.max(3, x.bullets.length + 1)} value={x.bullets.join("\n")} onChange={e => setAt("experience", i, { bullets: lines(e.target.value) })} /></label>
            <div className="entry-actions">
              <button className="text" disabled={i === 0} onClick={() => move("experience", i, -1)}>↑ Up</button>
              <button className="text" disabled={i === p.experience.length - 1} onClick={() => move("experience", i, 1)}>↓ Down</button>
              <button className="text danger" onClick={() => set("experience", p.experience.filter((_, j) => j !== i))}>{t("Remove","Удалить")}</button>
            </div>
          </div>
        ))}
      </section>

      <section className="card">
        <div className="section-head"><h3>{t("Education","Образование")}</h3><button className="text" onClick={() => set("education", [...p.education, { school: "", degree: "", field: "", end: "", details: [] }])}>+ Add school</button></div>
        {!p.education.length && <p className="muted">No education was found. Add it here.</p>}
        {p.education.map((x, i) => (
          <div key={i} className="entry">
            <div className="grid3">
              <label>School<input value={x.school} onChange={e => setAt("education", i, { school: e.target.value })} /></label>
              <label>Degree<input value={x.degree} placeholder="B.S." onChange={e => setAt("education", i, { degree: e.target.value })} /></label>
              <label>Field of study<input value={x.field} onChange={e => setAt("education", i, { field: e.target.value })} /></label>
              <label>Graduation<input value={x.end} placeholder="May 2025" onChange={e => setAt("education", i, { end: e.target.value })} /></label>
            </div>
            <label>Details (GPA, honors, coursework — one per line)<textarea rows={2} value={x.details.join("\n")} onChange={e => setAt("education", i, { details: lines(e.target.value) })} /></label>
            <div className="entry-actions"><button className="text danger" onClick={() => set("education", p.education.filter((_, j) => j !== i))}>{t("Remove","Удалить")}</button></div>
          </div>
        ))}
      </section>

      <section className="card project-editor">
        <h3>{t("Projects","Проекты")}</h3>
        {projects.map(({id, name, description}, i) => (
          <div className="entry" key={id} role="group" aria-label={`Project ${i + 1}`}>
            <div className="project-heading">
              <strong>{t("Project","Проект")} {i + 1}</strong>
              <button className="text danger" aria-label={`Remove project ${i + 1}`} onClick={() => setProjects(projects.filter(row => row.id !== id))}>{t("Remove","Удалить")}</button>
            </div>
            <div className="project-fields">
              <label>{t("Project name","Название проекта")}<input value={name} placeholder={t("Enter a project name","Введите название проекта")} onChange={e => editProject(id, { name: e.target.value })} /></label>
              <label>{t("Description","Описание")}<textarea rows={3} value={description} placeholder={t("What did you do, and what was the result?","Что вы сделали и какого результата добились?")} onChange={e => editProject(id, { description: e.target.value })} /></label>
            </div>
          </div>
        ))}
        <button className="outlined add-project" onClick={e => {
          const section = e.currentTarget.parentElement;
          setProjects([...projects, newProject()]);
          requestAnimationFrame(() => section?.querySelectorAll("input")[projects.length]?.focus());
        }}><span aria-hidden="true">+</span> {t("Add project","Добавить проект")}</button>
      </section>

      <section className="card grid2">
        <label>Certifications (one per line)<textarea rows={4} value={p.certifications.join("\n")} onChange={e => set("certifications", lines(e.target.value))} /></label>
        <label>Other (awards, activities…)<textarea rows={4} value={p.other.join("\n")} onChange={e => set("other", lines(e.target.value))} /></label>
      </section>

      <button className="text" onClick={() => setShowText(!showText)}>{showText ? "Hide" : "Show"} the text read from the file</button>
      {showText && <pre className="raw">{initial.text}</pre>}
      <div className="editor-bar bottom"><span /><button className="filled" disabled={busy} onClick={save}>{busy ? "Saving…" : t(saveLabel,"Сохранить резюме")}</button></div>
    </div>
  );
}

import { Tailor } from "./tailor.tsx";
/** Resume page after onboarding: edit the saved profile or import a new file. */
export function ResumePage({ resume, onSaved }: { resume: ParsedResume | null; onSaved: () => void }) {
  const [draft, setDraft] = useState<ParsedResume | null>(resume);
  const [replacing, setReplacing] = useState(!resume);
  if (replacing || !draft) return (
    <div className="narrow">
      <h2>{t("Import your resume","Загрузите резюме")}</h2>
      <Tailor />
      <ResumeUpload onParsed={r => { setDraft(r); setReplacing(false); }} />
      {resume && <button className="text" onClick={() => setReplacing(false)}>{t("Cancel","Отмена")}</button>}
    </div>
  );
  return <><div className="narrow"><Tailor /></div><ResumeEditor key={draft.fileName + draft.text.length} initial={draft} onReplace={() => setReplacing(true)} onSaved={onSaved} /></>;
}
