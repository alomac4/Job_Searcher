import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADAPTERS, precisionOf } from "../server/src/adapters.ts";
import { DEFAULT_SEARCH, type Search } from "../server/src/types.ts";
import { freshMatches, runMonitor } from "../server/src/monitor.ts";
import { scoreBatch } from "../server/src/fit-queue.ts";
import { parseResume } from "../server/src/resume.ts";
import { openStore } from "../server/src/store.ts";
import type { scoreFit } from "../server/src/ai.ts";

test("one crawl, inclusive start date, missed polls and durable batched fit scoring", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jm-queue-"));
  let { store } = await openStore(dir);
  const original = ADAPTERS.greenhouse;
  try {
    const ago = (hours: number) => new Date(Date.now() - hours * 3600000).toISOString();
    const startDate = ago(48).slice(0, 10);
    const search = (id: string): Search => ({ ...DEFAULT_SEARCH, id, name: id, enabled: true,
      prompt: "software engineer", startDate, autoFit: true, createdAt: ago(72), updatedAt: ago(72), lastRunAt: null });
    const board = { id: "a", name: "Acme", domain: "a.test", tier: "A" as const, score: 10, why: [],
      techHub: null, dfwEmployees: null, sources: [{ kind: "greenhouse" as const, token: "a" }] };
    await store.replaceEmployers([board, { ...board, id: "alias" }]);
    const searches = [search("1"), search("2")];
    for (const s of searches) await store.saveSearch(s);
    const job = (id: string, date: string | null) => ({ id, title: "Software Engineer I", url: "https://a.test/" + id,
      locs: ["Dallas, TX"], description: "Python and SQL", ...precisionOf(date), postedText: null });
    const jobs = Array.from({ length: 26 }, (_, i) => job(String(i), startDate));
    jobs.push(job("old", ago(100)), job("unknown", null), job("future", ago(-48)));
    let reads = 0;
    ADAPTERS.greenhouse = async () => { reads++; return { jobs, total: jobs.length }; };
    const run = () => runMonitor(store, { searches, trigger: "schedule", cacheDir: dir, emit() {} });
    assert.equal((await run()).reportIds.length, 2);
    assert.equal(reads, 1);
    assert.deepEqual((await store.reports()).map(r => r.jobs.length), [26, 26]);
    assert.equal((await run()).reportIds.length, 0);
    const first = (await store.jobs()).get("greenhouse:a:0")!;
    const rolling = { ...search("1"), startDate: null, lastRunAt: ago(10), postedWithinHours: 3 };
    const delayed = { ...first, ...precisionOf(ago(8)), previousCheckAt: ago(12), firstSeenAt: ago(1) };
    assert.equal(freshMatches([delayed], rolling).length, 1);
    assert.equal(freshMatches([delayed], { ...rolling, lastRunAt: ago(2) }).length, 1);
    assert.equal(freshMatches([{ ...delayed, previousCheckAt: ago(4) }], { ...rolling, lastRunAt: ago(2) }).length, 0);
    await store.saveResume({ text: "", profile: parseResume("Skills\nPython"), fileName: "test", importedAt: ago(1), updatedAt: ago(1) });
    const failed = await scoreBatch(store, null, dir, undefined, async () => ({ scores: null, error: "quota" }));
    assert.equal(failed?.error, "quota");
    await store.close();
    store = (await openStore(dir)).store;
    const sizes: number[] = [];
    const mock: typeof scoreFit = async inputs => {
      sizes.push(inputs.length);
      return { model: "mock", scores: new Map(inputs.map(j => [j.id, { score: 80, reason: "Python" }])) };
    };
    const process = () => scoreBatch(store, null, dir, undefined, mock);
    const partial = await process();
    assert.equal(partial?.changed, 50);
    assert.equal(partial?.completed?.length, 0);
    const final = await process();
    assert.equal(final?.changed, 2);
    assert.deepEqual(final?.completed?.map(r => r.searchId).sort(), ["1", "2"]);
    assert.equal(await process(), null);
    const third = search("3");
    searches.push(third);
    await store.saveSearch(third);
    await run();
    assert.equal((await process())?.changed, 26);
    assert.deepEqual(sizes, [25, 1]);
  } finally {
    ADAPTERS.greenhouse = original;
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
