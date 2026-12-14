import {test} from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {expandTitles,DEFAULT_AI} from "../server/src/ai.ts";
import {jobMatches,interpretPrompt} from "../server/src/prompt.ts";
import {DEFAULT_SEARCH,type Job} from "../server/src/types.ts";
import {freshMatches} from "../server/src/monitor.ts";

test("agent identifies unusual timing once and recurring checks compare locally",async()=>{
  let calls=0;
  const stub=createServer(async(req,res)=>{
    calls++;
    for await (const _ of req) { /* consume request */ }
    const answer={same:["Application Developer"],adjacent:[],exclude:[],note:"",startPhrase:"first day in 2027"};
    res.end(JSON.stringify({message:{content:JSON.stringify(answer)}}));
  });
  await new Promise<void>(resolve=>stub.listen(0,"127.0.0.1",resolve));
  try {
    const a=stub.address();
    assert.ok(a && typeof a==="object");
    const prompt="SWE, first day in 2027 strictly";
    const expansion=await expandTitles(prompt,null,{...DEFAULT_AI,provider:"ollama",ollamaUrl:"http://127.0.0.1:"+a.port},null,".");
    assert.equal(interpretPrompt(prompt,expansion).start?.label,"2027");
    const now="2026-12-11T10:00:00.000Z";
    const search={...DEFAULT_SEARCH,prompt,expansion,enabled:true,createdAt:now,updatedAt:now,lastRunAt:null,name:"SWE"};
    const job={title:"Application Developer",dfw:true,family:"swe",level:"entry",description:"Start Date: January 2027",
      postedAt:now,postedPrecision:"exact",firstSeenAt:now,lastSeenAt:now} as Job;
    assert.ok(jobMatches(job,search));
    const jobs=[job,{...job,description:"Must graduate in 2027."}];
    assert.equal(freshMatches(jobs,search,Date.parse(now)).length,1);
    assert.equal(freshMatches(jobs,search,Date.parse(now)+3600000).length,1);
    assert.equal(calls,1);
  }finally{stub.close();}
});
