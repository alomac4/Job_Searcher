import { test } from "node:test";
import assert from "node:assert/strict";
import { prepare, keywords } from "../server/src/tailor.ts";
import { location } from "../server/src/classify.ts";

const prefix = String.raw`\section{Experience}
Original job
\section{Projects}`;
const template = prefix + String.raw`
\resumeProjectHeading{Java app}{}
\resumeItemListStart
\resumeItem{Used Java}
\resumeItemListEnd
\section{Technical Skills}
\textbf{Languages}{: Java, Python}
\end{document}`;

test("approved project beats a weaker AI preference and preserves other sections", () => {
  const draft = prepare(template, [{name:"data_app",url:"https://github.com/example/data_app",
    skills:"Python, SQL", bullets:["Built a report for 50% of users"]}], "Python SQL Kubernetes").render([0,1]);
  assert.deepEqual(draft.indexes,[1]);
  assert.ok(draft.result.startsWith(prefix));
  assert.ok(draft.result.includes("data\\_app"));
  assert.ok(draft.result.includes("50\\%"));
  assert.ok(draft.after.includes("SQL"));
  assert.ok(!draft.result.includes("Kubernetes"));
});

test("unconfirmed keywords cannot become resume claims", () => {
  const draft = prepare(template, [], "Python, AWS and the rest of the team").render([]);
  assert.ok(draft.result.includes("Python, Java"));
  assert.ok(!draft.result.includes("AWS"));
  assert.deepEqual([...keywords("the rest of the team")],[]);
});

test("remote classification distinguishes Texas, worldwide and foreign listings", () => {
  assert.equal(location(["Remote - Texas"]).remoteUS,true);
  assert.equal(location(["Remote worldwide"]).remoteUS,true);
  assert.equal(location(["Remote - Canada"]).remoteUS,false);
  assert.equal(location(["Dallas, TX (Remote)"]).dfw,true);
});
