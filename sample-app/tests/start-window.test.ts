import {test} from "node:test";
import assert from "node:assert/strict";
import {interpretPrompt, jobMatches, titleMatches} from "../server/src/prompt.ts";
import {matchStart, parseStart} from "../server/src/start-window.ts";
import {DEFAULT_SEARCH, type Job} from "../server/src/types.ts";

const strict=parseStart("New grad SWE, DFW, start in 2027 strictly").start!;
test("employment year is independent of title variants, posting date and graduation",()=>{
  const prompt="new grad 2027 SWE start in 2027 strictly";
  const search={...DEFAULT_SEARCH,prompt,levels:["entry"],location:{dfw:true,cities:[],remoteUS:false}};
  const j={title:"Software Engineer",level:"entry",family:"swe",dfw:true,postedAt:"2026-12-10",description:"Start date: July 2027"} as Job;
  assert.ok(jobMatches(j,search));
  assert.ok(!jobMatches({...j,description:"Class of 2027. Start date January 2028."},search));
  assert.ok(!jobMatches({...j,title:"Data Analyst"},search));
  assert.ok(interpretPrompt(prompt).summary.includes("Employment start 2027 (strict)"));
  assert.ok(!parseStart("New grad SWE, graduation May 2027").start);
  assert.ok(!parseStart("2027 new grad SWE").start);
});
test("strict rejects unrelated dates, unknown starts and contradictory program timing",()=>{
  for(const text of ["", "Apply by June 2027","Graduation in Summer 2027","Applications start in 2027",
      "A hybrid work arrangement requires 40% in-office time each month, beginning in late 2027.",
      "Benefits begin January 2027", "Start immediately", "Start date in June 2028", "Internship ends August 2027"])
    assert.equal(matchStart("Software Engineer",text,strict),null,text);
  assert.equal(matchStart("2027 New Grad Software Engineer","",strict),null);
  assert.equal(matchStart("SWE Summer 2027","Start Date: September 2026",strict),null);
});
test("year or season in either source, including concrete dates",()=>{
  const prompt="SWE starting in Summer 2027 strictly";
  const it=interpretPrompt(prompt);
  assert.equal(it.levels,null);
  assert.equal(matchStart("SWE","Internship program (May 31 – August 5, 2027)",it.start!),null);
  assert.ok(matchStart("SWE","Internship program (May 31 – August 5, 2027)",strict));
  assert.ok(matchStart("SWE","Start dates: May 17, 2027 - August 6, 2027 June 14, 2027 - September 3, 2027",it.start!));
  assert.ok(titleMatches("Software Engineer",it,"swe"));
  for(const title of ["SWE – Summer 2027","2027 Summer Internship","Summer Intern 2027","SWE Summer2027","SWE - June 2027 start"])
    assert.ok(matchStart(title,"",it.start!),title);
  for(const text of ["Position starts June 7th, 2027","Start date: 2027-07-12","Starts on 08/16/2027","12-week internship during summer 2027"])
    assert.ok(matchStart("SWE",text,it.start!),text);
  for(const text of ["Start in 2027","Start in summer 2028","Starting May 2027","Fall 2027 start"])
    assert.equal(matchStart("SWE",text,it.start!),null,text);
  assert.ok(matchStart("SWE","October 2027 start",parseStart("SWE, start Fall 2027").start!));
  assert.ok(matchStart("SWE","Beginning Autumn 2027",parseStart("SWE, start Fall 2027").start!));
  assert.ok(matchStart("SWE","Beginning April 2027",parseStart("start in spring or summer 2027").start!));
});
test("agent quote must come from the actual request",()=>{
  const a={same:["Software Engineer"],adjacent:[],exclude:[],useAdjacent:false,startPhrase:"first day in 2027"};
  assert.equal(interpretPrompt("SWE, first day in 2027",a).start?.label,"2027");
  assert.equal(interpretPrompt("SWE",a).start,undefined);
});
