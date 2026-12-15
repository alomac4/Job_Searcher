import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { ADAPTERS, precisionOf } from "../server/src/adapters.ts";
import { DEFAULT_SEARCH, type Search } from "../server/src/types.ts";
import { runMonitor } from "../server/src/monitor.ts";
import { openStore } from "../server/src/store.ts";
import { DEFAULT_AI, localModels, expandTitles, builtinExpansion } from "../server/src/ai.ts";
import { placeMatches } from "../server/src/places.ts";
import { interpretPrompt, titleMatches } from "../server/src/prompt.ts";

test("occupation and location filters work independently of DFW and tech",()=>{
  for(const title of ["Warehouse associate","Security guard","Delivery driver","护士","Cashier"]){
    assert.deepEqual(builtinExpansion(title).same,[]);
    assert.ok(titleMatches(title,interpretPrompt(title),"other"));
  }
  assert.ok(titleMatches("Baker",interpretPrompt("Any role"),"other"));
  const j={location:"Remote - Montréal, Canada",city:null,dfw:false,remoteUS:false};
  assert.ok(placeMatches(j,{...DEFAULT_SEARCH.location,mode:"remote",cities:["Montreal"]}));
  assert.ok(!placeMatches(j,{...DEFAULT_SEARCH.location,mode:"onsite"}));
  assert.ok(!placeMatches(j,{dfw:true,remoteUS:true,cities:[]}));
});

test("custom employer search persists and returns only Toronto nurses",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"neutral-search-"));
  let {store}=await openStore(dir);
  const original=ADAPTERS.greenhouse;
  try {
    await store.saveSettings({...await store.getSettings(),boardUrls:["https://job-boards.greenhouse.io/example"],
      searchDefaults:{prompt:"Registered nurse",mode:"any",cities:["Toronto"]}});
    await store.close();
    ({store}=await openStore(dir));
    const defaults=(await store.getSettings()).searchDefaults!;
    const now=new Date().toISOString();
    const s:Search={...DEFAULT_SEARCH,id:"1",name:"Nursing",enabled:true,prompt:defaults.prompt,
      location:{...DEFAULT_SEARCH.location,cities:defaults.cities},createdAt:now,updatedAt:now,lastRunAt:null};
    await store.saveSearch(s);
    const jobs=["Toronto, ON, Canada","London, UK","Toronto, ON, Canada"].map((city,i)=>({
      id:String(i),title:i===2?"Baker":"Registered Nurse",locs:[city],url:"https://example.test/"+i,
      description:"Full time",...precisionOf(now),postedText:null}));
    ADAPTERS.greenhouse=async()=>({jobs,total:jobs.length});
    await runMonitor(store,{searches:[s],trigger:"schedule",cacheDir:dir,emit(){}});
    const result=(await store.reports())[0]!.jobs;
    assert.equal(result.length,1);
    assert.match(result[0]!.location,/Toronto/);
    assert.equal(result[0]!.title,"Registered Nurse");
  } finally { ADAPTERS.greenhouse=original; await store.close(); await rm(dir,{recursive:true,force:true}); }
});

test("local model lists and structured title generation stay on loopback",async()=>{
  const server=createServer((req,res)=>{
    const data=req.url==="/api/tags"?{models:[{name:"ollama-test"}]}:req.url==="/v1/models"?{data:[{id:"local-chat"}]}:
      {choices:[{message:{content:JSON.stringify({startPhrase:"",same:["Registered Nurse"],adjacent:[],exclude:[],note:"Nursing"})}}]};
    res.end(JSON.stringify(data));
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{
    const addr=server.address();
    assert.ok(addr && typeof addr!=="string");
    const url="http://127.0.0.1:"+addr.port;
    assert.deepEqual(await localModels("ollama",url),["ollama-test"]);
    assert.deepEqual(await localModels("local-openai",url),["local-chat"]);
    await assert.rejects(localModels("local-openai","https://example.test"));
    const result=await expandTitles("nurse",null,{...DEFAULT_AI,provider:"local-openai",localUrl:url,localModel:"local-chat"},null,".");
    assert.deepEqual(result.same,["Registered Nurse"]);
  } finally { server.close(); }
});
