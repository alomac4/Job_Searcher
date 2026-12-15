import { useState } from "react";
import { api } from "./api.ts";
import { t } from "./language.tsx";

export type Market="boards"|"hh"|"trudvsem"|"both";
export function marketName(m?:Market){
  return m==="hh"?"hh.ru":m==="trudvsem"?"Работа России":m==="both"?"hh.ru + Работа России":t("Employer boards and feeds","Сайты работодателей и агрегаторы");
}
export function MarketPicker({value,change,prompt,cities}:{value?:Market;change:(m:Market)=>void;prompt:string;cities:string[]}){
  const area:Record<string,string>={"москва":"1","мск":"1","moscow":"1","санкт-петербург":"2","спб":"2","казань":"88","екатеринбург":"3","новосибирск":"4"};
  const city=cities[0]?.toLowerCase()??"";
  const url=new URL("https://hh.ru/search/vacancy");
  url.searchParams.set("area",area[city]??"113");
  if(!/^(?:any role|любая работа|все вакансии)$/i.test(prompt.trim())) url.searchParams.set("text",prompt.trim());
  return <div className="market">
    <label>{t("Job sources","Источники вакансий")}
      <select value={value??"boards"} onChange={e=>change(e.target.value as Market)}>
        {(["boards","trudvsem","hh","both"] as const).map(m=><option key={m} value={m}>{marketName(m)}</option>)}
      </select>
    </label>
    {value && value!=="boards" && <p className="small muted">
      {t("Russian sources only. Enter job titles in Russian, separated by commas. The selected services receive these terms and region filters. hh.ru automation needs API access in Settings.",
        "Поиск только по российским источникам. Введите должности через запятую. Выбранные сервисы получат поисковые фразы и регион. Для автоматического поиска на hh.ru укажите токен в настройках.")}{" "}
      <a href={url.href} target="_blank" rel="noreferrer">{t("Open hh.ru","Открыть hh.ru")} · {area[city]?cities[0]:t("Russia","Россия")} ↗</a>
    </p>}
  </div>;
}

export function HhSettings({status,refresh}:{status:any;refresh:()=>void}){
  const [token,setToken]=useState(""),[email,setEmail]=useState(""),[message,show]=useState("");
  async function save(remove=false){
    try{
      await api("/hh",{method:"PUT",body:{token:remove?null:token.trim(),email:email.trim()}});
      setToken("");setEmail("");refresh();show(remove?t("Removed","Удалено"):t("Saved","Сохранено"));
    } catch(e){show((e as Error).message);}
  }
  return <section className="card"><h3>hh.ru · {status?.hhReady?t("API configured","Доступ настроен"):t("API access","Доступ к API")}</h3>
    <p className="small">{t("Работа России needs no key. For automatic hh.ru searches, use your authorized access token and app contact email. Job Monitor encrypts both on your PC.",
    "Для «Работы России» ключ не нужен. Для автоматического поиска на hh.ru укажите токен доступа и контактную почту приложения. Они хранятся на ПК в зашифрованном виде.")} <a href="https://dev.hh.ru/" target="_blank" rel="noreferrer">dev.hh.ru ↗</a></p>
    {status?.thisPc && status?.ai?.canStoreKey ? <>
      <label>{t("App contact email","Почта приложения")}<input type="email" value={email} onChange={e=>setEmail(e.target.value)}/></label>
      <label>{t("Access token","Токен доступа")}<input type="password" autoComplete="off" value={token} onChange={e=>setToken(e.target.value)}/></label>
      <button className="outlined" disabled={!token.trim()||!email.trim()} onClick={()=>save()}>{t("Save access","Сохранить")}</button>
      {status.hhReady&&<button className="text danger" onClick={()=>save(true)}>{t("Remove access","Удалить доступ")}</button>}
    </>:<p>{t("Set up on the desktop app.","Настройте доступ в приложении на ПК.")}</p>}
    {message && <p role="status">{message}</p>}
  </section>;
}
