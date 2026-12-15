import { experienceExamples, interpretPrompt } from "../../server/src/prompt.ts";
import { ru, t, option } from "./language.tsx";
import { marketName, MarketPicker, type Market } from "./markets.tsx";
import { useEffect, useRef, useState } from "react";
import { api, ago, inTime, FREQUENCIES, PERIODS, LEVELS, label } from "./api.ts";
import { LocationFields, whereText, type Places, type Defaults } from "./locations.tsx";
import { ChipInput, Empty, useApp, useLoad } from "./common.tsx";

interface Expansion { same: string[]; adjacent: string[]; exclude: string[]; useAdjacent: boolean; source: string; model: string | null; note: string; generatedAt: string; error?: string }
interface Spec { manualLevels?:boolean; experienceTerms?:string[]; market?:Market; startDate?: string | null; autoFit?: boolean; name: string; prompt: string; levels: string[]; location: Places; postedWithinHours: number; intervalMinutes: number; hideCitizenship: boolean; expansion: Expansion | null }
const BLANK: Spec = { name: "", prompt: "", levels: LEVELS.map(([k])=>k), location: { mode:"any", cities: [] }, postedWithinHours: 24, intervalMinutes: 60, hideCitizenship: false, expansion: null };
const SOURCE: Record<string, string> = { "claude-code": "Claude (your subscription, via Claude Code)", "claude-api": "Claude (API key)", codex: "Codex (ChatGPT)", "local-openai": "local chat server", ollama: "local model (Ollama)", "built-in": "built-in title list" };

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
      <legend>{t("Other job titles for this work","Другие названия должности")}</legend>
      {!value ? (
        <p className="muted small">{t("Employers title the same job differently (\"Application Developer\", \"Programmer Analyst\", \"SDE I\"…). An AI agent reads your request and resume and lists the wordings to look for. If you skip this, it runs when you start the search.","ИИ предложит похожие названия должностей по вашему запросу и резюме. Если пропустить этот шаг, подбор начнётся при запуске поиска.")}</p>
      ) : (
        <p className="small">
          <b>{total} wordings</b>, {value.exclude.length} excluded · by {SOURCE[value.source] ?? value.source}
          {value.note && <span className="muted"> — {value.note}</span>}
          {value.error && <span className="warn-text"> ({value.error})</span>}
          {" "}<button className="text" onClick={() => setOpen(!open)}>{open ? t("Hide","Скрыть") : t("Review and edit","Проверить и изменить")}</button>
        </p>
      )}
      {value && open && (
        <div className="wording-lists">
          <label>{t("Same work — titles to look for","Искать также")}<ChipInput values={value.same} onChange={v => onChange({ ...value, same: v })} placeholder="Add a title" /></label>
          {!!value.adjacent.length && (
            <div>
              <label className="check"><input type="checkbox" checked={value.useAdjacent} onChange={e => onChange({ ...value, useAdjacent: e.target.checked })} /> {t("Also look for related roles your resume fits","Включить смежные должности")}</label>
              {value.useAdjacent && <ChipInput values={value.adjacent} onChange={v => onChange({ ...value, adjacent: v })} placeholder="Add a related title" />}
              {!value.useAdjacent && <p className="muted small">{value.adjacent.join(" · ")}</p>}
            </div>
          )}
          <label>{t("Skip titles containing","Исключить слова")}<ChipInput values={value.exclude} onChange={v => onChange({ ...value, exclude: v })} placeholder="Add a word or phrase" /></label>
        </div>
      )}
      <button className="outlined" disabled={busy || !prompt.trim()} onClick={generate}>{busy ? t("Asking the agent… (up to a minute)","Подбираем названия…") : value ? t("Write them again","Подобрать заново") : t("Find other job titles","Подобрать похожие названия")}</button>
      {err && <p className="error">{err}</p>}
    </fieldset>
  );
}
const EXAMPLES = ["Associate SWE","Registered nurse","Warehouse associate","Accountant","Teacher","Restaurant manager","Software engineer, start in 2027 strictly","Any role"];

function Keywords({spec}:{spec:Spec}) {
  const it=interpretPrompt(spec.prompt,spec.expansion);
  const generated=it.variants;
  const titles=it.titles.flatMap(x=>x==="swe"?["SWE","Software Engineer","Software Developer","Software Development Engineer","SDE"]:[x]);
  const jobs=[...new Map([...titles,...generated].map(x=>[x.toLowerCase(),x])).values()];
  const all=spec.levels.length===LEVELS.length;
  const russian:Record<string,string[]>={entry:["Младший","Начинающий","Junior"],"entry-by-description":["Без опыта","0–2 года"],intern:["Стажёр","Стажировка"],"mid-senior":["Старший","Ведущий","Senior"]};
  const terms=all?[]:spec.levels.flatMap(k=>(ru?russian:experienceExamples)[k]??[]);
  const groups=[
    [t("Job keywords","Ключевые слова должности"),jobs.length?jobs:[t("Any role","Все вакансии")]],
    [t("Experience keywords","Ключевые слова опыта"),all?[t("Any experience","Любой опыт")]:[...terms,...(spec.experienceTerms??[]),...(spec.levels.includes("unspecified")?[t("Level not stated","Уровень не указан")]:[])]]
  ] as const;
  return <div className="keyword-preview">
    {groups.map(([label,items],i)=><div key={i}>
      <strong>{label}</strong>
      <div className="chips">{items.slice(0,10).map((x,n)=><span key={n} className={i?"chip good":"chip"}>{x}</span>)}</div>
      {items.length>10 && <details><summary>+{items.length-10}</summary><div className="chips">{items.slice(10).map((x,n)=><span key={n} className="chip">{x}</span>)}</div></details>}
    </div>)}
    <small>{t("A job must match both groups. Each group accepts any of its alternatives.","Вакансия должна соответствовать обеим группам. Достаточно одного варианта в каждой группе.")}</small>
  </div>;
}

function SearchForm({ editing, status, onDone, defaults }: { status:any; editing: any | null; onDone: (msg: string) => void; defaults?:Defaults }) {
  const blank:Spec=defaults ? {...BLANK,market:defaults.market,prompt:defaults.prompt,location:{mode:defaults.mode,cities:defaults.cities}} : {...BLANK,market:ru?"trudvsem":"boards"};
  if (!editing) { blank.levels=interpretPrompt(blank.prompt).levels??BLANK.levels; blank.manualLevels=false; }
  const [s, setS] = useState<Spec>(editing ? { ...BLANK, ...editing } : blank);
  useEffect(()=>{if(!editing && !defaults) setS(x=>x.prompt || x.location.cities.length ? x : {...x,market:ru?"trudvsem":"boards"});},[ru]);
  function changePrompt(prompt:string) {
    const auto=interpretPrompt(prompt).levels;
    setS({...s,prompt,expansion:null,manualLevels:false,levels:auto??BLANK.levels,experienceTerms:auto?.join()===interpretPrompt(s.prompt).levels?.join()?s.experienceTerms:[]});
    setPreview(null);
  }
  const [preview, setPreview] = useState<any>(null), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => { setS(editing ? { ...BLANK, ...editing } : blank);  setErr(null); }, [editing?.id, JSON.stringify(defaults)]);
  // Live interpretation + how many jobs already collected would match.
  useEffect(() => {
    clearTimeout(timer.current);
    if (!s.prompt.trim()) { setPreview(null); return; }
    let stale=false;
    timer.current = window.setTimeout(() => api("/searches/preview", { method: "POST", body: s }).then(p => {
      if(!stale) setPreview(p);
    }).catch(() => {}), 400);
    return () => { stale=true; clearTimeout(timer.current); };
  }, [s.prompt, s.experienceTerms, s.manualLevels, s.market, s.levels.join(), JSON.stringify(s.location), s.postedWithinHours, s.startDate, s.hideCitizenship, JSON.stringify(s.expansion)]);

  const toggleLevel = (v: string) => { setS({ ...s, manualLevels:true, levels: s.levels.includes(v) ? s.levels.filter(x => x !== v) : [...s.levels, v] }); };
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      if (editing) {
        const stale = s.prompt !== editing.prompt && (!s.expansion || s.expansion.generatedAt === editing.expansion?.generatedAt);
        await api(`/searches/${editing.id}`, { method: "PUT", body: stale ? { ...s, expansion: undefined } : s }); onDone(t("Search updated.","Поиск обновлён."));
      }
      else { await api("/searches", { method: "POST", body: s }); onDone(t("Search created. It is running now; results appear under Previous searches.","Поиск запущен. Результаты появятся в истории поиска.")); setS(blank); }
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="card form">
      <h2>{editing ? `${t("Edit","Изменить")} «${editing.name}»` : t("New search","Новый поиск")}</h2>
      <label className="big">{t("What roles do you want?","Какие вакансии вас интересуют?")}
        <textarea rows={3} value={s.prompt} placeholder={t("Enter any job title, or type “Any role”","Введите должность или «Все вакансии»")} onChange={e => changePrompt(e.target.value)} />
      </label>
      {!s.prompt && <p className="examples">{t("Try","Например")} · {(ru?["Бухгалтер","Менеджер проектов","Разработчик","Медсестра","Все вакансии"]:EXAMPLES).map(x => <button key={x} className="chip-btn" onClick={() => changePrompt(x)}>{x}</button>)}</p>}
      {!!s.prompt.trim() && <Keywords spec={s}/>}
      {preview && (
        <p className="interpretation">
          <span>{ru?s.prompt:preview.interpretation}</span>
          {ru&&!preview.error ? <span> · Найдено за период · {preview.inPeriod}</span> : preview.error ? <span className="muted"> · {preview.error}</span>
            : <span className="muted"> · {preview.inPeriod} already-found job{preview.inPeriod === 1 ? "" : "s"} in this period, {preview.anyTime} at any time{preview.sample?.length ? `, e.g. ${preview.sample.slice(0, 2).map((x: any) => `${x.title} (${x.company})`).join("; ")}` : ""}</span>}
        </p>
      )}

      <WordingPanel key={s.prompt} prompt={s.prompt} value={s.expansion} onChange={e => setS({ ...s, expansion: e })} />

      <fieldset><legend>{t("Experience level","Опыт работы")}</legend>
        <div className="chips">{LEVELS.map(([k, v]) => <button key={k} className={`filter ${s.levels.includes(k) ? "on" : ""}`} aria-pressed={s.levels.includes(k)} onClick={() => toggleLevel(k)}>{option(v)}</button>)}</div>
        {s.manualLevels && <button className="text" onClick={()=>setS({...s,manualLevels:false,levels:interpretPrompt(s.prompt).levels??BLANK.levels})}>{t("Use levels from prompt","Определить уровень по запросу")}</button>}
        {!!s.levels.length && !s.levels.includes("unspecified") && <label>{t("Other experience wording in titles","Другие обозначения опыта в названиях вакансий")}
          <ChipInput values={s.experienceTerms??[]} onChange={experienceTerms=>setS({...s,experienceTerms})} placeholder={t("Add a phrase and press Enter","Введите фразу и нажмите Enter")}/>
          <small>{t("Also include matching roles with an unclassified level if the title contains one of these phrases.","Также учитывать должности без определённого уровня, если в названии есть одна из этих фраз.")}</small>
        </label>}
      </fieldset>

      <MarketPicker value={s.market} cities={s.location.cities} prompt={s.prompt} change={market=>setS({...s,market})}/>
      {(s.market==="hh"||s.market==="both")&&!status?.hhReady && <p role="alert">{t("Connect hh.ru in Settings first.","Сначала подключите hh.ru в настройках.")}</p>}
      <LocationFields value={s.location} change={location=>setS({...s,location})}/>

      <div className="grid2">
        <label>{t("How often to search","Частота поиска")}
          <select value={s.intervalMinutes} onChange={e => setS({ ...s, intervalMinutes: Number(e.target.value) })}>{FREQUENCIES.map(([k, v]) => <option key={k} value={k}>{option(v)}</option>)}</select>
        </label>
        <label>{t("Initial lookback","За какой период")}
          <select disabled={!!s.startDate} value={s.postedWithinHours} onChange={e => setS({ ...s, postedWithinHours: Number(e.target.value) })}>{PERIODS.map(([k, v]) => <option key={k} value={k}>{option(v)}</option>)}</select>
        </label>
        <label>{t("Or posted since (UTC)","Или с даты публикации (UTC)")}
          <input type="date" value={s.startDate ?? ""} max={new Date().toISOString().slice(0, 10)} onChange={e => setS({ ...s, startDate: e.target.value || null })} />
        </label>
      </div>
      <p className="muted small">{t("This date filters when jobs were posted. For an employment start, type “start in Summer 2027 strictly” in the role prompt. Later runs catch up after missed checks. Undated jobs already on a new board are skipped.","Фильтр по дате публикации. Для поиска по дате начала работы напишите «начало работы летом 2027 строго». Объявления без даты при первой проверке пропускаются.")}</p>
      <label className="check"><input type="checkbox" checked={!!s.autoFit} onChange={e => setS({ ...s, autoFit: e.target.checked })} /> {t("Automatically score new matches with AI","Оценивать подходящие вакансии с помощью ИИ")}</label>
      <p className="muted small">{t("Sends shortlisted job details and a resume summary to your configured provider in batches of up to 25. This can use subscription or API credits. Reports remain available while scores are pending.","Выбранный ИИ получит описание вакансий и краткое резюме. Запросы расходуют лимиты подписки или API.")}</p>
      <label className="check"><input type="checkbox" checked={s.hideCitizenship} onChange={e => setS({ ...s, hideCitizenship: e.target.checked })} /> {t("Hide jobs that require US citizenship or a security clearance","Скрывать вакансии с требованием гражданства США или допуска")}</label>
      <label>{t("Name (optional)","Название поиска (необязательно)")}<input value={s.name} placeholder={s.prompt.slice(0, 60) || t("Named after the roles","По названию должности")} onChange={e => setS({ ...s, name: e.target.value })} /></label>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="form-actions">
        {editing && <button className="outlined" onClick={() => onDone("")}>{t("Cancel","Отмена")}</button>}
        <button className="filled" disabled={busy || !s.prompt.trim()} onClick={submit}>{busy ? (s.expansion ? t("Saving…","Сохранение…") : t("Writing title wordings…","Подбор названий…")) : editing ? t("Save changes","Сохранить") : t("Start search","Начать поиск")}</button>
      </div>
    </div>
  );
}

export function SearchPage({ status, refresh, openResults, defaults }: { status:any; defaults?:Defaults; refresh: number; openResults: (searchId: string, reportId?: string) => void }) {
  const { now, toast } = useApp();
  const [list, err, reload] = useLoad<any[]>("/searches", [refresh]);
  const [editing, setEditing] = useState<any | null>(null);
  const act = async (fn: () => Promise<unknown>, msg?: string) => { try { await fn(); if (msg) toast(msg); reload(); } catch (e: any) { toast(e.message); } };
  return (
    <div className="two-col">
      <SearchForm status={status} editing={editing} defaults={defaults} onDone={m => { setEditing(null); if (m) toast(m); reload(); }} />
      <div>
        <h2>{t("Your searches","Ваши поиски")}</h2>
        {err && <p className="error">{err}</p>}
        {list && !list.length && <Empty title={t("No searches yet","Пока нет поисков")}>{t("Describe the roles you want on the left. The first results come from jobs already collected; new postings are checked on your schedule.","Укажите должность и регион. Новые вакансии будут проверяться по расписанию.")}</Empty>}
        {list?.map(s => (
          <div key={s.id} className={`card search ${s.enabled ? "" : "paused"}`}>
            <div className="job-head">
              <div>
                <h3>{s.name}</h3>
                <p className="muted small">{ru?s.prompt:s.interpretation}</p>
              </div>
              <label className="switch" title={s.enabled ? "Pause" : "Resume"}>
                <input type="checkbox" checked={s.enabled} onChange={e => act(() => api(`/searches/${s.id}`, { method: "PUT", body: { enabled: e.target.checked } }), e.target.checked ? "Search resumed." : "Search paused.")} />
                <span>{s.enabled ? t("On","Включён") : t("Paused","Пауза")}</span>
              </label>
            </div>
            {["trudvsem","hh"].map(k=>(s.market===k||s.market==="both") && status?.sourceNotes?.[k] && <p key={k} role="alert">{marketName(k as Market)} · {status.sourceNotes[k]}</p>)}
            <div className="chips">
              <span className="chip">{marketName(s.market)}</span>
              <span className="chip">{whereText(s.location)}</span>
              <span className="chip">{s.startDate ? "Since " + s.startDate : option(label(PERIODS, s.postedWithinHours))}</span>
              <span className="chip">{option(label(FREQUENCIES, s.intervalMinutes))}</span>
              <span className="chip">{s.levels.map((l: string) => option(label(LEVELS, l))).join(", ")}</span>
            </div>
            <p className="status-line">
              {s.running ? <span className="live">{t("● Searching now…","● Идёт поиск…")}</span> : s.queued ? <span className="live">{t("Waiting for the current run…","В очереди…")}</span>
                : s.enabled ? <>{t("Next run","Следующий запуск")} {inTime(s.nextRunAt, now)}</> : <>{t("Paused","Пауза")}</>}
              {s.lastRunAt && <> · {t("last run","последний запуск")} {ago(s.lastRunAt, now)}</>}
              {" · "}{ru?`Найдено вакансий — ${s.jobsFound}, проверок — ${s.reports}`:`${s.jobsFound} jobs found in ${s.reports} runs`}
            </p>
            {s.lastReport?.pendingScores > 0 && <p className="muted small" role="status">
              Latest report available · {s.lastReport.pendingScores} of {s.lastReport.jobs} scores pending{!s.enabled || !s.autoFit ? " (automatic scoring paused)" : ""}
            </p>}
            <div className="card-actions">
              {s.lastReport && <button className="tonal" onClick={() => openResults(s.id, s.lastReport.id)}>{t("Latest report","Последний отчёт")} · {s.lastReport.jobs}</button>}
              <button className="outlined" onClick={() => openResults(s.id)}>{t("All results","Все результаты")}</button>
              <button className="outlined" disabled={s.running || s.queued} onClick={() => act(async () => {
                const result = await api(`/searches/${s.id}/run`, { method: "POST" });
                toast(result.queued ? "Queued on your PC." : "Searching on your PC. You can leave this screen.");
              })}>{t("Run now","Запустить")}</button>
              <button className="text" onClick={() => { setEditing(s); window.scrollTo({ top: 0, behavior: "smooth" }); }}>{t("Edit","Изменить")}</button>
              <button className="text danger" onClick={() => { if (confirm(ru?`Удалить поиск «${s.name}»? Прежние результаты сохранятся.`:`Delete “${s.name}”? Its previous results stay in Previous searches.`)) act(() => api(`/searches/${s.id}`, { method: "DELETE" }), "Search deleted."); }}>{t("Delete","Удалить")}</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
