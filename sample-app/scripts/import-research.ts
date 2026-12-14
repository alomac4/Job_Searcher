// node scripts/import-research.ts [--tiers A,B,C]   (the exe does the same with: JobMonitor.exe import)
import { importResearch } from "../server/src/import.ts";
import { DATA_DIR, RESEARCH_DIR } from "../server/src/config.ts";

const i = process.argv.indexOf("--tiers");
const ok = await importResearch(RESEARCH_DIR, DATA_DIR, new Set((i > 0 ? process.argv[i + 1]! : "A,B,C").split(",")));
process.exit(ok ? 0 : 1);
