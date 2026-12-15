import { useSyncExternalStore } from "react";

const key="job-monitor-language";
const read=()=>localStorage.getItem(key) ?? (navigator.language.startsWith("ru")?"ru":"en");
export let ru=read()==="ru";
document.documentElement.lang=ru?"ru":"en";
const listeners=new Set<()=>void>();
function subscribe(fn:()=>void){ listeners.add(fn); return ()=>{listeners.delete(fn);}; }
export function useLanguage(){return useSyncExternalStore(subscribe,()=>ru);}
export const t=(english:string,russian:string)=>ru?russian:english;

export function Language() {
  useLanguage();
  return <button className="outlined language" aria-label={t("Switch to Russian","Переключить на английский")} onClick={()=>{
    ru=!ru;
    document.documentElement.lang=ru?"ru":"en";
    localStorage.setItem(key,document.documentElement.lang);
    listeners.forEach(fn=>fn());
  }}>{t("Русский","English")}</button>;
}

export function option(v:string){
  if(!ru) return v;
  const named:Record<string,string>={
    "Every hour":"Каждый час","Every 30 minutes":"Каждые 30 минут","Every 15 minutes":"Каждые 15 минут",
    "Every 3 hours":"Каждые 3 часа","Every 6 hours":"Каждые 6 часов","Every 12 hours":"Каждые 12 часов",
    "Once a day":"Раз в день","Once a week":"Раз в неделю","Last hour":"За час",
    "Internship":"Стажировка","Entry level":"Начальный уровень","≤ 2 years asked":"Опыт до 2 лет",
    "Level not stated":"Уровень не указан","Mid / senior":"Средний и старший уровни",
    "Search":"Поиск","Previous searches":"История поиска","Saved jobs":"Избранное",
    "Any arrangement":"Любой формат","Hybrid":"Гибрид","On-site":"На месте","Remote":"Удалённо"
  };
  return named[v]??v.replace(/^Last (\d+) hours$/,"За $1 ч").replace(/^Last (\d+) days$/,"За $1 дн.");
}
