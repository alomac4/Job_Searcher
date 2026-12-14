// Run the DFW employer research pipeline. Usage:
//   node research/dfw-employers/run.mjs            -> refresh jobs + merge + report (daily/weekly)
//   node research/dfw-employers/run.mjs --full     -> also rebuild scope, map data, Wikidata, board discovery, careers pages
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const py = join(here, "..", "..", ".local", "data-tools", "Scripts", "python.exe");
const full = process.argv.includes("--full");
const steps = [
  ...(full ? [[py, "-I", "01_scope.py"], ["node", "02_discover_boards.mjs"], ["node", "03_wikidata_osm.mjs"], [py, "-I", "04_overture.py"],
              ["node", "03b_wikidata_brands.mjs"], ["node", "03c_wikidata_large_us.mjs"], [py, "-I", "07_import_lca.py"], ["node", "06_merge.mjs"], ["node", "08_detect_careers.mjs"]] : []),
  ["node", "05_poll_ats.mjs"], ["node", "05_poll_ats.mjs", { ATS: "workday" }], ["node", "--max-http-header-size=131072", "11_career_sites.mjs"], ["node", "14_startups.mjs"], ["node", "12_usajobs.mjs"], ["node", "06_merge.mjs"], ["node", "13_major_employers.mjs"], ["node", "09_report.mjs"],
];
for (const [cmd, ...rest] of steps) {
  const env = typeof rest.at(-1) === "object" ? rest.pop() : {};
  const args = rest;
  console.log(`\n== ${args.at(-1)} ${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(" ")}`);
  const r = spawnSync(cmd, args, { cwd: here, stdio: "inherit", env: { ...process.env, ...env } });
  if (r.status !== 0) { console.error(`step failed: ${args.at(-1)} (exit ${r.status})`); process.exit(r.status ?? 1); }
}
