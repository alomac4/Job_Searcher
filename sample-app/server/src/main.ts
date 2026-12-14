// Headless entry point (no desktop window): `node server/src/main.ts [--lan]`, or `node server/src/main.ts import`.
// The desktop app (desktop/main.ts) starts the same server inside Electron.
import { DATA_DIR, RESEARCH_DIR } from "./config.ts";
import { importResearch } from "./import.ts";
import { startServer } from "./server.ts";

const args = process.argv.slice(2);
if (args[0] === "import") {
  const i = args.indexOf("--tiers");
  process.exitCode = (await importResearch(RESEARCH_DIR, DATA_DIR, new Set((i > 0 ? args[i + 1]! : "A,B,C").split(",")))) ? 0 : 1;
} else {
  const s = await startServer();
  console.log(`Job Monitor server: open ${s.url}#token=${s.token}`);
  for (const u of s.lanUrls) console.log(`On your home network: ${u}#token=${s.token}`);
  const stop = async () => { await s.close(); process.exit(0); };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
}
