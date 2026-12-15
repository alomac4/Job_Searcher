import { t, option, ru } from "./language.tsx";
import { MarketPicker, type Market } from "./markets.tsx";
import { useState } from "react";
import { ChipInput } from "./common.tsx";

const modes={any:"Any arrangement",remote:"Remote",hybrid:"Hybrid",onsite:"On-site"};
export type Mode=keyof typeof modes;
export type Places={mode?:Mode;cities:string[];dfw?:boolean;remoteUS?:boolean};
export type Defaults={market?:Market;prompt:string;mode:Mode;cities:string[]};

export function whereText(l:Places) {
  if (!l.mode) return [l.dfw ? (l.cities.length ? l.cities.join(", ") : "Dallas–Fort Worth") : null,l.remoteUS?"Remote (US)":null].filter(Boolean).join(" + ");
  return [l.cities.join(" · ") || t("Any location","Любой регион"),l.mode==="any"?"":option(modes[l.mode])].filter(Boolean).join(" · ");
}

export function LocationFields({value,change}:{value:Places;change:(l:Places)=>void}) {
  return <fieldset><legend>{t("Location and work arrangement","Регион и формат работы")}</legend>
    <select aria-label="Work arrangement" value={value.mode??"legacy"} onChange={e=>change({mode:e.target.value as Mode,cities:value.cities})}>
      {!value.mode && <option disabled value="legacy">Saved area · {whereText(value)}</option>}
      {Object.entries(modes).map(([key,label])=><option key={key} value={key}>{option(label)}</option>)}
    </select>
    {value.mode && <>
      <ChipInput values={value.cities} allowComma onChange={cities=>change({...value,cities})} placeholder={t("City, region or country","Город, регион или страна")}/>
      <p className="muted small">{t("Press Enter after each place. Leave empty for all locations. Matches use the location wording in postings, so add alternate spellings separately.","После каждого города или региона нажмите Enter. Оставьте поле пустым для поиска по всем регионам. Например, Москва, СПб или Татарстан.")}</p>
    </>}
  </fieldset>;
}

export function SearchDefaults({initial,urls,save}:{initial?:Defaults;urls?:string[];save:(patch:object,msg:string)=>void}) {
  const [values,set]=useState<Defaults>(initial??{prompt:"",market:ru?"trudvsem":"boards",mode:"any",cities:[]});
  const [boards,setBoards]=useState((urls??[]).join("\n"));
  return <section className="card">
    <h3>{t("New search defaults","Настройки новых поисков")}</h3>
    <label>{t("Job titles or fields of work","Должности или сфера деятельности")}<input value={values.prompt} placeholder={t("Any role, or enter job titles","Все вакансии или конкретные должности")} onChange={e=>set({...values,prompt:e.target.value})}/></label>
    <MarketPicker value={values.market} prompt={values.prompt} cities={values.cities} change={market=>set({...values,market})}/>
    <LocationFields value={values} change={l=>set({...values,mode:l.mode??"any",cities:l.cities})}/>
    <p className="muted small">{t("These defaults apply to new searches. Existing searches keep their filters.","Сохранённые поиски сохранят свои фильтры.")}</p>
    <label>{t("Additional employer boards, one URL per line","Дополнительные сайты работодателей, по одной ссылке на строку")}
      <textarea rows={3} placeholder="https://jobs.lever.co/company" value={boards} onChange={e=>setBoards(e.target.value)}/>
    </label>
    <p className="muted small">{t("Add Greenhouse, Lever, Ashby, Workable or SmartRecruiters boards for any industry or region. All active searches check these boards.","Для поиска по сайтам работодателей поддерживаются Greenhouse, Lever, Ashby, Workable и SmartRecruiters.")}</p>
    <button className="filled" onClick={()=>save({searchDefaults:values,boardUrls:boards.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)},"Search defaults and boards saved.")}>{t("Save defaults and boards","Сохранить настройки")}</button>
  </section>;
}
