import type { RawJob, PollContext, PollResult } from "./adapters.ts";
import { stripHtml } from "./classify.ts";
import { roleTerms, interpretPrompt } from "./prompt.ts";
import { russianPlace } from "./places.ts";
import { parseStart } from "./start-window.ts";
import type { Search } from "./types.ts";

export type HhAuth = { token:string; email:string };
type Board = "hh" | "trudvsem";
const regions: Record<string,string> = {
  "москва":"77","московская область":"50","санкт-петербург":"78","ленинградская область":"47",
  "екатеринбург":"66","новосибирск":"54","казань":"16","нижний новгород":"52","краснодар":"23",
  "сочи":"23","самара":"63","уфа":"02","челябинск":"74","ростов-на-дону":"61","пермь":"59",
  "красноярск":"24","омск":"55","воронеж":"36","волгоград":"34","тюмень":"72","калининград":"39"
};
const text = (v: unknown) => typeof v === "string" ? stripHtml(v).trim() : "";
export function listing(board:Board, row:any, parent = ""): RawJob | null {
  const hh = board === "hh";
  const v = hh ? row : row?.vacancy;
  if (!v?.id) return null;
  const title = text(hh ? v.name : v["job-name"]);
  const url = hh ? v.alternate_url : v.vac_url;
  if (!title || typeof url !== "string" || !(hh ? /^https:\/\/(?:[\w-]+\.)*hh\.ru\/vacancy\//i : /^https?:\/\/(?:www\.)?trudvsem\.ru\/vacancy\//i).test(url)) return null;
  const raw = hh ? v.published_at : v["creation-date"];
  const valid = typeof raw === "string" && Number.isFinite(Date.parse(raw));
  const exact = valid && /T.*(?:Z|[+-]\d\d:?\d\d)$/.test(raw);
  const address = v.addresses?.address;
  const city = text((Array.isArray(address) ? address[0] : address)?.location).split(",").slice(0,3).join(",");
  const format = hh ? [v.schedule?.name,...(v.work_format ?? []).map((w:any)=>w.name)].filter(Boolean).join(" ") : v.schedule;
  const details = hh ? [v.snippet?.requirement,v.snippet?.responsibility,v.experience?.name] :
    [v.duty,v.requirements,v.requirement?.qualification,v.qualification];
  return { id:String(v.id),title,url:url.replace(/^http:/,"https:"),company:text(hh?v.employer?.name:v.company?.name),
    via:hh?"hh.ru":"Работа России",locs:[hh?v.area?.name:v.region?.name,hh?parent:city,"Россия",text(format)],
    description:details.map(text).filter(Boolean).join("\n"),postedText:null,
    postedAt:valid ? exact ? new Date(raw).toISOString() : raw.slice(0,10) : null,postedPrecision:valid ? exact?"exact":"date":"unknown" };
}

type Area = {id:string;name:string;areas:Area[]};
let tree:{at:number;areas:Area}|undefined;
export async function russianJobs(board:Board, ctx: PollContext): Promise<PollResult> {
  const hh=board==="hh";
  const searches=(ctx.searches??[]).filter(s=>s.market===board||s.market==="both");
  const auth=ctx.hh;
  if(hh && !auth) throw Error("hh.ru · Укажите токен и почту в настройках / Configure API access in Settings");
  const headers:Record<string,string> = {};
  if(hh && auth) {
    headers.Authorization="Bearer "+auth.token;
    headers["HH-User-Agent"]="JobMonitor/1.0 ("+auth.email+")";
  }
  async function read(url:string) {
    const res=await fetch(url,{headers,redirect:"error",signal:AbortSignal.timeout(40000)});
    if(!res.ok) throw Error((hh?"hh.ru":"Работа России")+" HTTP "+res.status);
    return res.json() as Promise<any>;
  }
  const ids=new Map<string,string>(),parents=new Map<string,string>();
  if(hh && searches.some(s=>s.location.cities.length)) {
    if(!tree || Date.now()-tree.at>86400000) tree={areas:await read("https://api.hh.ru/areas/113"),at:Date.now()};
    const visit=(a:Area,parent="")=>{
      ids.set(russianPlace(a.name),a.id);
      parents.set(a.id,parent);
      for(const child of a.areas??[]) visit(child,a.name);
    };
    visit(tree.areas);
  }
  const urls=new Set<string>();
  for(const s of searches) {
    const intent=interpretPrompt(s.prompt,s.expansion);
    const terms=intent.signals.length ? intent.titles : roleTerms(parseStart(s.prompt,s.expansion?.startPhrase).roles);
    const cities=s.location.cities.map(russianPlace);
    const areas=cities.map(c=>hh?ids.get(c):regions[c]);
    const targets=!areas.length || areas.includes(undefined) ? [undefined] : areas;
    for(const term of terms.length?terms:[""]) for(const area of targets) {
      const url=new URL(hh?"https://api.hh.ru/vacancies":"https://opendata.trudvsem.ru/api/v1/vacancies"+(area?"/region/"+area.padEnd(13,"0"):""));
      if(term) url.searchParams.set("text",term);
      url.searchParams.set(hh?"per_page":"limit","100");
      if(hh) {
        url.searchParams.set("area",area??"113");
        url.searchParams.set("order_by","publication_time");
        if(term) url.searchParams.set("search_field","name");
      }
      urls.add(url.href);
    }
  }
  const jobs=new Map<string,RawJob>();
  let partial=false, requests=0;
  // Read the first page of each query before requesting older pages.
  const queue=[...urls].map(url=>({url,page:0}));
  while(queue.length && requests<30 && Date.now()<ctx.deadline) {
    const {url,page}=queue.shift()!;
    if(requests++) await new Promise(r=>setTimeout(r,500));
    let response;
    try { response=await read(url+"&"+(hh?"page":"offset")+"="+page); }
    catch(e) { if(!jobs.size) throw e; partial=true; break; }
    const list=hh?response.items:response.results?.vacancies;
    if(!Array.isArray(list)) throw Error(board+" · Некорректный ответ / Unexpected response");
    for(const row of list) {
      const j=listing(board,row,parents.get(row?.area?.id));
      if(j) jobs.set(j.id,j);
    }
    const more=hh?page+1<response.pages:(page+1)*100<response.meta?.total;
    if(more && list.length) {
      if(page<19) queue.push({url,page:page+1});
      else partial=true;
    }
  }
  return {jobs:[...jobs.values()],total:jobs.size,note:partial||queue.length?"Неполная выдача / Partial results":undefined};
}
