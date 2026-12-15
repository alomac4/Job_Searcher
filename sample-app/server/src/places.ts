import type { Job, SearchSpec } from "./types.ts";
type Scope = SearchSpec["location"];
type Place = Pick<Job,"location"|"dfw"|"remoteUS"|"city"> & Partial<Pick<Job,"description"|"title">>;
export const russianPlace = (value:string) => value.toLowerCase().trim()
  .replace(/ё/g,"е").replace(/^(?:г\.?\s+|город\s+)/,"")
  .replace(/^(?:russia|russian federation|российская федерация|рф)$/,"россия")
  .replace(/^(?:moscow|мск|москве|москву)$/,"москва")
  .replace(/^(?:st\.? petersburg|saint petersburg|спб|питер|санкт[- ]петербург[е]?)$/,"санкт-петербург")
  .replace(/^kazan$/,"казань").replace(/^novosibirsk$/,"новосибирск").replace(/^yekaterinburg$/,"екатеринбург");
const normalized = (s:string) => " "+russianPlace(s).normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase()
  .replace(/[^\p{L}\d]+/gu," ").trim()
  .replace(/\b(united states(?: of america)?|u s a|usa|u s)\b/g,"us")
  .replace(/\b(united kingdom|u k)\b/g,"uk")+" ";
export const isRemote = (s:string) => /удал[её]н|дистанционн|из дома|\b(remote|work from home|worldwide|anywhere|telecommut\w*|virtual|wfh)\b/i.test(s);
export function placeMatches(j: Place,l:Scope) {
  if(!l.mode) {
    // Saved searches from older builds retain their original radius and remote eligibility.
    return !!((l.dfw && j.dfw && (!l.cities.length || l.cities.some(c=>c.toLowerCase()===j.city?.toLowerCase()))) ||
      (l.remoteUS && j.remoteUS && !/\b(?:excluding Texas|except Texas|Texas residents (?:are )?(?:ineligible|excluded)|cannot (?:reside|work) in Texas)\b/i.test(j.location+" "+(j.description??""))));
  }
  const raw=j.location??"";
  const format=raw+" "+(j.title??"");
  const hybrid=/гибрид|\bhybrid\b/i.test(format);
  const remote=!hybrid && !/(?:без удал|не удал)|\b(?:non[- ]remote|no remote|not remote)\b/i.test(format) && isRemote(format);
  if(l.mode==="remote" && !remote || l.mode==="hybrid" && !hybrid || l.mode==="onsite" && (remote||hybrid||!raw.trim())) return false;
  if (!l.cities.length) return true;
  const parts=raw.split(/\s*;\s*/).map(normalized);
  return l.cities.some(c=>{
    const wanted=normalized(c);
    if (wanted===" dfw " || wanted===" dallas fort worth ") return j.dfw;
    return wanted.trim() && parts.some(p=>p.includes(wanted));
  });
}
