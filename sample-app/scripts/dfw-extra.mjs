import {ADAPTERS,setWantedTitles} from '../server/src/adapters.ts';
import {interpretPrompt,titleMatches} from '../server/src/prompt.ts';
import {role,location} from '../server/src/classify.ts';
import fs from 'node:fs';
const D='../.local/dfw-test-1211/',read=k=>JSON.parse(fs.readFileSync(D+k+'.json'));
const endpoints=read('employer-careers'),employers=read('employers'),seen=new Set(employers.flatMap(e=>e.sources.map(s=>s.kind+':'+s.token)));
const specs=Object.values(read('searches')).map(s=>interpretPrompt(s.prompt));
setWantedTitles(t=>specs.some(it=>titleMatches(t,it,'tech')));
const list=[];
for (const e of read('unresolved').employers){
 for(const a of endpoints[e.domain]?.ats??[]){
  const [kind,...rest]=a.split(':'),token=rest.join(':');
  if(seen.has(a)||!['greenhouse','ashby','lever','workday','bamboohr','paylocity','rippling'].includes(kind)||/SanAntonio|Austin|CorpusChristi|Oklahoma/i.test(token))continue;
  seen.add(a);list.push({name:e.name,kind,token});
 }
}
for(const e of employers)for(const s of e.sources)if(s.kind==='workday')list.push({...s,name:e.name});
const start=Date.now(),deadline=start+14*60000,output={start,discovered:list.filter(x=>!employers.some(e=>e.sources.some(s=>s.kind===x.kind&&s.token===x.token))).length,checks:[],jobs:[]};
async function worker(queue){
 for(const s of queue){
  if(Date.now()>=deadline)break;
  const check={...s};let blocked=false;
  try{
   const res=await ADAPTERS[s.kind](s,{known:new Set(),deadline,cacheDir:D+'extra-cache'});
   check.status=res.note??'ok';check.total=res.total;
   for(const j of res.jobs){
    const loc=location(j.locs);if(!loc.dfw)continue;
    output.jobs.push({...j,...role(j.title,j.description??''),...loc,company:j.company||res.name||s.name,sourceKey:s.kind+':'+s.token,key:s.kind+':'+s.token+':'+j.id,description:j.description??''});
   }
  }catch(e){check.status=e.message;blocked=e.status===429}
  output.checks.push(check);output.ms=Date.now()-start;
  fs.writeFileSync(D+'extra.json',JSON.stringify(output));
  if(blocked&&s.kind==='workday')break;
 }
}
await Promise.all([worker(list.filter(s=>s.kind!=='workday')),worker(list.filter(s=>s.kind==='workday'))]);
console.log({discovered:output.discovered,checks:output.checks.length,dfw:output.jobs.length,ms:output.ms});
