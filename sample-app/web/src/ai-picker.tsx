import { t } from "./language.tsx";
import { useState } from "react";
import { api } from "./api.ts";
import { useLoad } from "./common.tsx";

const options = [
  ["codex","ChatGPT","Use Codex on your PC"],
  ["claude-code","Claude","Use Claude Code on your PC"],
  ["ollama","Ollama","Choose an installed local model"],
  ["local-openai","Local server","LM Studio, llama.cpp or compatible"],
  ["none","No AI","Search and rank keywords locally"],
  ["auto","Automatic","Claude Code, then paid API if set"],
  ["claude-api","Claude API","Separate usage-based billing"],
] as const;
type Provider = typeof options[number][0];
type Config = {provider:Provider; claudeCodePath:string;codexPath?:string;ollamaUrl:string;ollamaModel:string;localUrl:string;localModel:string};
type Props = { status:any; onSaved:()=>void; startup?:boolean };
export const providerLabel=(provider:string)=>options.find(o=>o[0]===provider)?.[1] ?? "Choose AI";

export function AiPicker(props:Props) {
  const [config,error,retry]=useLoad<Config>("/ai");
  if(error) return <p role="alert">{error} <button className="outlined" onClick={retry}>Retry</button></p>;
  return config ? <ProviderForm {...props} initial={config}/> : <p role="status">Loading AI options…</p>;
}

function ProviderForm({initial,status,startup,onSaved}:Props & {initial:Config}) {
  const [draft,set]=useState(initial);
  const [models,setModels]=useState<string[]>([]);
  const [key,setKey]=useState("");
  const [busy,setBusy]=useState("");
  const [message,notify]=useState("");
  const [error,fail]=useState("");
  const [removed,setRemoved]=useState(false);
  const ai=removed?{...status?.ai,hasApiKey:false}:status?.ai;
  const p=draft.provider;
  const local=p==="ollama" || p==="local-openai";
  const address=p==="ollama"?"ollamaUrl":"localUrl";
  const model=p==="ollama"?"ollamaModel":"localModel";
  const program=p==="codex"?"codexPath":"claudeCodePath";
  const detected=p==="codex"?ai?.codex:ai?.claudeCode;
  function change(patch:Partial<Config>) {
    set({...draft,...patch});
    if(patch.provider || address in patch) setModels([]);
    if(patch.provider) setKey("");
    fail(""); notify("");
  }
  async function run(name:string,action:()=>Promise<void>) {
    setBusy(name);fail("");notify("");
    try { await action(); } catch(e) { fail((e as Error).message); } finally { setBusy(""); }
  }
  async function discover() {
    const {models:found}=await api<{models:string[]}>("/ai/models",{method:"POST",body:{provider:p,address:draft[address].trim()}});
    setModels(found);
    if(!found.length) throw Error("Server connected. Load a chat model on your PC, then try again.");
    if (!found.includes(draft[model])) set({...draft,[model]:found[0]});
    notify("Found "+found.length+" model"+(found.length===1?"":"s")+". Choose a chat model that supports structured JSON.");
  }
  async function save() {
    if (local && !draft[model].trim()) throw Error("Choose a model or enter its name.");
    if (p==="claude-api" && !ai?.hasApiKey && !key.trim()) throw Error("Enter a Claude API key or select a different provider.");
    if ((p==="auto" || p==="claude-api") && key.trim()) {
      await api("/ai/key",{method:"PUT",body:{key:key.trim()}}); setKey(""); setRemoved(false);
    }
    const result=await api("/settings",{method:"PUT",body:{ai:{...draft,configured:true}}});
    set(result.ai);
    notify("Saved. New AI requests will use "+providerLabel(p)+".");
    onSaved();
  }
  return <section className="card provider">
    <h2>{startup?t("Choose how to use AI","Выберите сервис ИИ"):t("AI provider","Сервис ИИ")}</h2>
    <p className="muted">{t("Your PC handles requests for both desktop and phone. You can change this choice in your profile.","Запросы с телефона и компьютера обрабатываются на ПК. Выбор можно изменить в профиле.")}</p>
    <fieldset disabled={!!busy}>
      <legend className="small">{t("Choose one option","Выберите вариант")}</legend>
      <div className="provider-options">{options.map(([value,name,hint])=>
        <label key={value} className={p===value?"selected":""}>
          <input type="radio" name="provider" value={value} checked={p===value} onChange={()=>change({provider:value})}/>
          <span><strong>{t(name,({none:"Без ИИ",auto:"Автоматически","local-openai":"Локальный сервер"} as Record<string,string>)[value]??name)}</strong><small>{t(hint,({none:"Поиск по ключевым словам",auto:"Claude Code, затем платный API при наличии ключа",codex:"Через Codex на ПК","claude-code":"Через Claude Code на ПК",ollama:"Установленная модель","local-openai":"LM Studio, llama.cpp и аналоги","claude-api":"Отдельная оплата за запросы"})[value])}</small></span>
        </label>
      )}</div>
      {(p==="codex" || p==="claude-code" || p==="auto") && <>
        <p className="small">{p==="codex"?"Codex":"Claude Code"} {detected?"detected":"not detected"}. Sign in on the PC with your {p==="codex"?"ChatGPT":"Claude"} account. Detection checks installation only.</p>
        <details><summary>{t("Program location","Расположение программы")}</summary>
          <label>Optional executable path<input value={draft[program]??""} placeholder={detected || "Find automatically"} onChange={e=>change({[program]:e.target.value})}/></label>
        </details>
      </>}
      {local && <>
        <p className="small">Start {p==="ollama"?"Ollama":"your OpenAI-compatible server"} on the PC. Finding models reads the model list without sending resume data.</p>
        <label>{t("Server address on this PC","Адрес сервера на этом ПК")}<input value={draft[address]} onChange={e=>change({[address]:e.target.value})}/></label>
        <button className="outlined" onClick={()=>run("find",discover)}>{busy==="find"?"Connecting…":t("Find models","Найти модели")}</button>
        {models.length>0 && <label>{t("Available models","Доступные модели")}<select value={models.includes(draft[model])?draft[model]:""} onChange={e=>change({[model]:e.target.value})}>
          <option value="" disabled>Custom model</option>{models.map(m=><option key={m}>{m}</option>)}
        </select></label>}
        <label>{t("Model name or ID","Название или ID модели")}<input value={draft[model]} onChange={e=>change({[model]:e.target.value})}/></label>
      </>}
      {(p==="auto" || p==="claude-api") && <>
        {ai?.canStoreKey && status.thisPc ? <label>Claude API key · billed separately
          <input type="password" autoComplete="off" placeholder={ai.hasApiKey?"Key configured":"Optional for Automatic"} value={key} onChange={e=>setKey(e.target.value)}/>
        </label> : <p className="small">{ai?.hasApiKey?"API key configured.":"Configure an API key on the PC to use API billing."}</p>}
        {ai?.canStoreKey && status.thisPc && ai.hasApiKey && <button className="text danger" onClick={()=>run("remove",async()=>{
          await api("/ai/key",{method:"PUT",body:{key:null}});setKey("");setRemoved(true);notify("Stored key removed."); if(!startup)onSaved();
        })}>Remove stored key</button>}
      </>}
      <p className="muted small">{p==="none"?t("Job monitoring, keyword matching and form autofill still work. AI fit scores and draft answers are unavailable.","Поиск вакансий и автозаполнение доступны. Оценка вакансий и подготовка ответов с ИИ отключены."):t("AI features may send job details, application questions and relevant resume content to the selected provider. Subscription usage limits or API charges may apply.","Выбранный сервис может получить описание вакансии, вопросы анкеты и данные резюме. Возможны расходы по подписке или API.")}</p>
      {error && <p role="alert" className="error">{error}</p>}
      {message && <p role="status">{message}</p>}
      <div className="form-actions"><button className="filled" onClick={()=>run("save",save)}>{busy==="save"?"Saving…":startup?t("Save and continue","Сохранить и продолжить"):t("Save AI choice","Сохранить выбор")}</button></div>
    </fieldset>
  </section>;
}
