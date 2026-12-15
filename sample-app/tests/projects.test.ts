import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeProjects, parseResume, profileText } from "../server/src/resume.ts";
import { openStore } from "../server/src/store.ts";
import type { Resume } from "../server/src/types.ts";

test("old flat projects recover original bullets without replacing edited entries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "project-rows-"));
  let { store } = await openStore(dir);
  try {
    const text = "Projects\nPlanner | Scheduling\n• Built calendars\n• Led workshops\nTracker: Reported trends";
    const profile = parseResume(text);
    const expected = [{name:"Planner", description:"Scheduling\nBuilt calendars\nLed workshops"}, {name:"Tracker", description:"Reported trends"}];
    assert.deepEqual(profile.projects,expected);
    assert.ok(profileText(profile).includes("Led workshops"));
    const old = ["Planner | Scheduling","Built calendars","Led workshops","Tracker: Reported trends"];
    const now = new Date().toISOString();
    await store.saveResume({text, fileName:"example.pdf", importedAt:now, updatedAt:now,
      profile:{...profile,projects:old}} as unknown as Resume);
    const saved = (await store.getResume())!;
    assert.deepEqual(saved.profile.projects,expected);
    saved.profile.projects[1]!.description = "First line\nSecond line";
    await store.saveResume(saved);
    await store.close();
    ({store} = await openStore(dir));
    assert.deepEqual((await store.getResume())!.profile.projects,saved.profile.projects);
    assert.deepEqual(normalizeProjects(["Edited entry"], text),[{name:"Edited entry",description:""}]);
  } finally { await store.close(); await rm(dir,{recursive:true,force:true}); }
});
