import test from "node:test";
import assert from "node:assert/strict";
import { role } from "../server/src/classify.ts";
import { interpretPrompt, jobMatches, titleMatches } from "../server/src/prompt.ts";
import { DEFAULT_SEARCH, type Job } from "../server/src/types.ts";
import { DEFAULT_AI, expandTitles } from "../server/src/ai.ts";

function posting(title:string,description=""):Job {
  const r=role(title,description);
  return {...r,title,description,location:"",family:r.family??"other",sourceKey:"lever:example"} as Job;
}

test("associate SWE requires software work and entry-level evidence together",async()=>{
  const prompt="associate SWE";
  const expansion=await expandTitles(prompt,null,{...DEFAULT_AI,provider:"none"},null,".");
  expansion.same.push("Associate","Warehouse Associate","Junior","Retail Sales Associate");
  const s={...DEFAULT_SEARCH,prompt,expansion};
  const it=interpretPrompt(prompt,expansion);
  assert.deepEqual(it.titles,["swe"]);
  assert.deepEqual(it.levels,["entry","entry-by-description"]);
  for(const title of ["Associate SWE","Software Engineer I","Junior Software Developer","New Grad Software Engineer","SDE 1"])
    assert.ok(jobMatches(posting(title),s),title);
  assert.ok(jobMatches(posting("Software Engineer","Requires 0–2 years of experience."),s));
  for(const title of ["Sales Associate","Warehouse Associate","Junior Accountant","Senior Software Engineer","Software Engineer II","SWE Intern","Software Developer"])
    assert.ok(!jobMatches(posting(title),s),title);
  assert.ok(!jobMatches(posting("Associate Software Engineer","Requires 5 years of experience"),s));
  assert.ok(jobMatches(posting("Software Developer"),{...s,manualLevels:true,levels:["unspecified"]}));
  const custom={...s,experienceTerms:["Launch cohort"]};
  assert.ok(jobMatches(posting("Software Engineer - Launch cohort"),custom));
  assert.ok(!jobMatches(posting("Retail Associate - Launch cohort"),custom));
  assert.ok(!jobMatches(posting("Senior SWE - Launch cohort"),custom));
});

test("experience terms leave occupational nouns and Russian roles intact",()=>{
  for(const prompt of ["SWE associate","Associate / Junior SWE","SWE, associate","SWE 0-2 years of experience","Software Engineer I","младший разработчик"]) {
    const it=interpretPrompt(prompt);
    assert.deepEqual(it.levels,["entry","entry-by-description"],prompt);
    assert.ok(!titleMatches("Retail Associate",it,"other"));
  }
  for(const prompt of ["sales associate","warehouse associate","staff accountant","data entry clerk"]) {
    const it=interpretPrompt(prompt);
    assert.deepEqual(it.titles,[prompt]);
    assert.equal(it.levels,null);
    assert.ok(titleMatches(prompt,it,"other"));
  }
  assert.deepEqual(interpretPrompt("senior SWE").levels,["mid-senior"]);
});
