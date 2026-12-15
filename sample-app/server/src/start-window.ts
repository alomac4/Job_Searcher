// Employment timing, separate from the publication date.
const season = "(?:spring|summer|fall|autumn|winter)";
const year = "20\\d{2}";
const month = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const seasons = season+"(?:\\s*(?:or|and|/|&)\\s*"+season+")*";
const datedSeason = "(?:"+seasons+"[\\s-]+(?:of\\s+)?"+year+"|"+year+"[\\s-]+"+season+")";
const period = "(?:"+datedSeason+"|"+month+"\\.?\\s+(?:\\d{1,2}(?:st|nd|rd|th)?,?\\s+)?"+year+"|"+year+"-\\d\\d-\\d\\d|\\d{1,2}[/-]\\d{1,2}[/-]"+year+"|"+year+"|"+seasons+")";
const dates = new RegExp("\\b"+period+"\\b","gi");
const cue = "(?:start(?:s|ing)?|begin(?:s|ning)?|commenc(?:e|es|ing|ement)|joining|onboarding)(?:\\s+(?:work|employment|working|full[- ]time))?(?:\\s+(?:dates?|window|time|period|season|year))?";
const lead = cue+"\\b[\\s:=-]*(?:(?:is|will be|in|for|of|on|the|during|around|by|early|mid|late|strictly|only|expected|to be)\\b[\\s-]*)*";
interface Window { year?:string; seasons:string[]; month?:number }
export interface StartIntent { windows:Window[]; strict:boolean; label:string }
function parse(value:string):Window {
  const y=value.match(/\b20\d{2}\b/)?.[0];
  const ss=[...value.toLowerCase().matchAll(new RegExp("\\b"+season+"\\b","g"))].map(m=>m[0]==="autumn"?"fall":m[0]);
  const name=value.match(new RegExp("^"+month,"i"))?.[0];
  const m=name ? "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(name.toLowerCase().slice(0,3))+1 :
    Number(value.match(/^(?:20\d\d-)?(\d{1,2})[/-]/)?.[1]) || undefined;
  if (m && m<=12) ss.push(["winter","spring","summer","fall"][Math.floor(m%12/3)]!);
  return {year:y,seasons:ss,month:m};
}
function fits(a:Window,b:Window) {
  return (!a.year || a.year===b.year) && (!a.month || a.month===b.month) &&
    (!a.seasons.length || a.seasons.some(s=>b.seasons.includes(s)));
}

// Translate timing expressions only. Leave Russian role names intact.
function timing(text:string) {
  return text.replace(/(?<!\p{L})(?:начало работы|дата выхода(?: на работу)?|выход на работу|старт работы|приступить к работе|начать работу|старт)(?:\s+(?:в|с))?(?=[\s:—-]+(?:20\d\d|летом|лето|весной|весна|осенью|осень|зимой|зима))/giu,"start")
    .replace(/(?<!\p{L})(летом|лето|весной|весна|зимой|зима|осенью|осень)(?=\s+20\d\d)/giu,
      s=>({л:"summer",в:"spring",з:"winter",о:"fall"}[s[0]!.toLowerCase()]??s))
    .replace(/(20\d\d)\s+год(?:а|у)?(?!\p{L})/giu,"$1");
}
export function parseStart(prompt:string, agentPhrase=""): {roles:string; start?:StartIntent} {
  prompt=timing(prompt); agentPhrase=timing(agentPhrase);
  const windows:Window[]=[], labels:string[]=[];
  const strict=/строго|только|\b(strict(?:ly)?|only|must|required|mandatory)\b/i.test(prompt);
  const add=(phrase:string)=>{
    for (const hit of phrase.matchAll(dates)) { windows.push(parse(hit[0])); labels.push(hit[0]); }
    return " ";
  };
  const list=period+"(?:\\s*(?:or|/|and)\\s*"+period+")*";
  const explicit=new RegExp("\\b(?:"+lead+list+"|"+list+"\\s+"+cue+")\\b","gi");
  let roles=prompt.replace(explicit,add);
  // Trust only a verbatim quote of the request, never a year from the resume.
  if (!windows.length && agentPhrase && prompt.includes(agentPhrase) && !/graduat|class of|posted|deadline|apply by/i.test(agentPhrase))
    roles=roles.replace(agentPhrase,add);
  if (!windows.length) {
    roles=prompt.replace(new RegExp("\\b"+datedSeason+"\\b","gi"),
      (hit,index)=> /(?:graduat(?:e|ing|ion)|class of|posted|deadline|apply by)\s*(?:in\s*)?$/i.test(prompt.slice(0,index)) ||
        /^\s+(?:graduation|graduates?|class of)\b/i.test(prompt.slice(index+hit.length)) ? hit : add(hit));
  }
  if (!windows.length) return {roles:prompt};
  roles=roles.replace(/(?<!\p{L})(строго|только)(?!\p{L})/giu," ");
  roles=roles.replace(/\b(new[- ]grad(?:uate)?s?)\s+20\d\d\b/gi,"$1").replace(/\b20\d\d\s+(new[- ]grad(?:uate)?s?)\b/gi,"$1");
  roles=roles.replace(/\b(?:strict(?:ly)?|only|must|mandatory|required|please|that|which|should|will|can|to|date|starting|start)\b/gi," ");
  return {roles,start:{windows,strict,label:labels.join(" or ")}};
}

// Normalize a shared year once so May 31 – August 5, 2027 is a May start.
const sharedYear = new RegExp("\\b("+month+"(?:\\s+\\d{1,2}(?:st|nd|rd|th)?)?)\\s*(?:[-–—/]|through|to)\\s*(?:late\\s+)?("+month+"(?:\\s+\\d{1,2}(?:st|nd|rd|th)?)?,?\\s+(20\\d{2}))\\b","gi");
const programRange = /(?:internship|co-op|apprenticeship|program)(?: program)?(?: (?:dates|duration))?\s*[:(]?\s*(?:early |late )?$/i;
const beforeStart=new RegExp("\\b"+lead+"$","i");
const afterStart=/^\s*(?:[-–—:]\s*)?(?:start(?:s|ing)?(?: dates?)?|onboarding|intake|cohort|program launch)\b/i;
const other=/\b(?:graduat(?:e[ds]?|ing|ion)|class of|deadline|apply by|applications? (?:open|close|due)|posted|expires?|ends?|fiscal year|copyright|enroll(?:ed|ment)|degree)\b(?:\s+(?:in|by|is|of|before|on|date|from|the|between|expected|through|and|or))*[\s:,-]*$/i;
const unrelated=/\b(?:in[- ]office|hybrid (?:work|schedule)|work arrangement|return to office|relocation|office move|benefits?|coverage|vesting|bonus|lease|construction|renovation|project timeline|application (?:period|window)|interview process|enrollment|training course)\b[^.;!?]{0,85}$/i;
const program=/\b(?:internship|intern|co-op|rotation(?:al)? program|graduate program|development program|apprenticeship)\b/i;
export function matchStart(title:string,description:string,intent:StartIntent):string|null {
  let inferred:string|null=null, explicit=false;
  for(const [source,text] of [["Title",title],["Description",description || ""]] as const) {
    const normalized=timing(text).replace(sharedYear,"$1 $3 – $2")
      .replace(/\b(spring|summer|fall|winter|autumn)(?=20\d\d\b)/gi,"$1 ")
      .replace(/\b(20\d\d)(?=spring|summer|fall|winter|autumn)/gi,"$1 ")
      .replace(/\b(spring|summer|fall|winter|autumn)\s+(intern(?:ship)?)\s+(20\d\d)\b/gi,"$1 $3 $2");
    for(const hit of normalized.matchAll(dates)){
      const p=parse(hit[0]);
      const left=normalized.slice(Math.max(0,hit.index-110),hit.index);
      const right=normalized.slice(hit.index+hit[0].length,hit.index+hit[0].length+70);
      const start=beforeStart.exec(left);
      const suffix=afterStart.exec(right);
      if(start && !/^start dates?\b/i.test(start[0]) && unrelated.test(left.slice(0,start.index))) continue;
      if(start && /^(?:\s+)(?:applications?|interviews?|benefits?|enrollment|recruitment)\b/i.test(right)) continue;
      if(start && /\b(?:applications?|interviews?|recruiting|registration|benefits|coverage|bonus|not|cannot|won't)\s+(?:will\s+)?$/i.test(left.slice(0,start.index))) continue;
      if (!start && (other.test(left) || /^\s+(?:graduat(?:ion|es?)|deadline|class of|posting|application deadline)\b/i.test(right))) continue;
      const range = programRange.test(left) && /^\s*[-–—]/.test(right);
      const option = /\bstart dates?\s*:[^.;]{1,94}(?:20\d\d\s+|\s+or\s+)$/i.test(left) && !/[-–—]\s*$/.test(left);
      if(start || suffix || range || option) explicit=true;
      if (!intent.windows.some(w=>fits(w,p))) continue;
      if (start || suffix || range || option) return source+" · "+(start?.[0]??"")+hit[0]+(suffix?.[0]??"");
      if(!p.year) continue;
      const programDate = /(?:internship|co-op|rotation(?:al)? program|development program|apprenticeship)(?: program| opportunity)?\s*(?:(?:during|for|in)\s+(?:the\s+)?)?$/i.test(left)
        || /^\s+(?:(?:paid|full-time|software|engineering|technology)\s+){0,3}(?:internship|co-op|rotation(?:al)? program|development program|apprenticeship)\b/i.test(right);
      if ((source==="Title" && p.seasons.length) || (source==="Title" && program.test(text)) || (programDate && p.seasons.length) ||
          (!intent.strict && source==="Title" && /\bnew[- ]grad(?:uate)?\b/i.test(text)))
        inferred=source+" · "+hit[0]+" (program timing)";
    }
  }
  return explicit ? null : inferred;
}
