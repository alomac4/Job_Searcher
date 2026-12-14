import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { draftApplicationAnswer, DEFAULT_AI } from "../server/src/ai.ts";
import { parseResume } from "../server/src/resume.ts";

test("application drafts send resume evidence without contact details or saved voluntary answers", async () => {
  let request = "";
  const stub = createServer(async (req,res) => {
    for await (const chunk of req) request += chunk;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({message:{content:JSON.stringify({answer:"I built a dashboard."})}}));
  });
  await new Promise<void>(resolve => stub.listen(0,"127.0.0.1",resolve));
  try {
    const address = stub.address();
    assert.ok(address && typeof address === "object");
    const p = parseResume("Jordan Rivera\njordan@example.org\nSkills\nPython");
    p.projects = ["Built a dashboard"];
    Object.assign(p, {race:"private-race",address1:"private-street",veteran:"private-status"});
    const result = await draftApplicationAnswer("Tell us about a project",300,"Analyst role",p,
      {...DEFAULT_AI,provider:"ollama",ollamaUrl:"http://127.0.0.1:"+address.port},null,".");
    assert.equal(result.data?.answer, "I built a dashboard.");
    assert.match(request,/Analyst role/);
    assert.match(request,/Built a dashboard/);
    assert.doesNotMatch(request,/private-|jordan@example.org/);
  } finally { stub.close(); }
});
