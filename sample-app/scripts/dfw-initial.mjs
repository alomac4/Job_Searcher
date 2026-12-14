import { openStore } from "../server/src/store.ts";
import { runMonitor } from "../server/src/monitor.ts";
import { appendFile, readFile, writeFile } from "node:fs/promises";

if (process.env.MONGODB_URI) throw new Error("The benchmark requires isolated file storage.");
const directory = "../.local/dfw-test-1211";
const benchmark = JSON.parse(await readFile(directory + "/benchmark.json", "utf8"));
const through = Date.parse(benchmark.at);
const initial = { since: through - 120 * 3_600_000, through, timezone: "America/Chicago" };
const { store } = await openStore(directory);
const { store: tail } = await openStore(directory + "/tail");
const logPath = directory + "/initial-progress.jsonl";
try {
  const jobs = await store.jobs();
  await store.upsertJobs([...await tail.jobs()].map(([key, job]) => {
    const previous = jobs.get(key);
    return previous?.description && !job.description ? previous : job;
  }));
  const sources = await store.sourceStates();
  for (const [key, state] of await tail.sourceStates()) {
    const current = sources.get(key);
    if (!current || (!current.lastOkAt && state.lastOkAt)) await store.saveSourceState(state);
  }
  const searches = await store.searches();
  let lastLog = 0;
  let logWrites = Promise.resolve();
  const run = await runMonitor(store, {
    trigger: "manual",
    searches,
    cacheDir: directory + "/site-cache",
    initial,
    emit(event) {
      if (event.type === "run-progress" && Date.now() - lastLog < 15_000) return;
      lastLog = Date.now();
      const line = JSON.stringify({ at: new Date().toISOString(), ...event });
      console.log(line);
      logWrites = logWrites.then(() => appendFile(logPath, line + "\n"));
    }
  });
  await logWrites;
  await writeFile(directory + "/initial-result.json", JSON.stringify(run, null, 2));
  if (run.status !== "done") process.exitCode = 1;
} finally {
  await tail.close();
  await store.close();
}
