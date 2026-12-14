// Build the Job Monitor desktop app (Electron).
//   node scripts/build-desktop.mjs            -> build/app (run it with: npx electron build/app)
//   node scripts/build-desktop.mjs --package  -> release/JobMonitor-win32-x64/JobMonitor.exe
import { build } from "vite";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ico } from "../desktop/icon.mjs";

const APP = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(APP, "build/app");
const require = createRequire(import.meta.url);
const pkg = JSON.parse(await readFile(join(APP, "package.json"), "utf8"));
await rm(join(APP, "build"), { recursive: true, force: true });
await mkdir(join(OUT, "build/pdfjs"), { recursive: true });

console.log("1/4 user interface");
await build({ configFile: join(APP, "web/vite.config.ts"), root: join(APP, "web"), logLevel: "warn" });
await cp(join(APP, "web/dist"), join(OUT, "web/dist"), { recursive: true });

console.log("2/4 app + server bundle");
await cp(join(APP, "server/data"), join(OUT, "server/data"), { recursive: true });
// MongoDB's optional native/cloud add-ons are loaded in try/catch by the driver; pdf.js ships as files (PDFJS_PATH).
const EXTERNAL = ["electron", "pdfjs-dist", "kerberos", "@mongodb-js/zstd", "snappy", "socks", "aws4", "mongodb-client-encryption", "gcp-metadata", "@aws-sdk/credential-providers"];
await build({
  configFile: false, root: APP, logLevel: "warn",
  ssr: { noExternal: true, target: "node", external: ["electron"] },
  build: {
    ssr: join(APP, "desktop/main.ts"), outDir: join(OUT, "build"), emptyOutDir: false, target: "node22", minify: false,
    rolldownOptions: { external: id => EXTERNAL.some(o => id === o || id.startsWith(o + "/")), output: { format: "cjs", entryFileNames: "desktop.cjs", codeSplitting: false } },
  },
});
const pdfDir = join(dirname(require.resolve("pdfjs-dist/package.json")), "legacy/build");
for (const f of ["pdf.mjs", "pdf.worker.mjs"]) await cp(join(pdfDir, f), join(OUT, "build/pdfjs", f));
// Preload of the apply window: the shared autofill code (also used by the Android app) + the Electron glue.
await writeFile(join(OUT, "build/autofill.cjs"), (await readFile(join(APP, "desktop/autofill-core.js"), "utf8")) + "\n" + (await readFile(join(APP, "desktop/autofill-preload.cjs"), "utf8")));
await writeFile(join(OUT, "package.json"), JSON.stringify({ name: "job-monitor", productName: "Job Monitor", version: pkg.version, description: "Job Monitor desktop app", main: "build/desktop.cjs", private: true }, null, 1));

console.log("3/4 icon");
const icon = join(APP, "build/icon.ico");
await writeFile(icon, ico());

if (!process.argv.includes("--package")) { console.log(`\nReady: npx electron ${OUT}`); process.exit(0); }

console.log("4/4 package");
const { packager } = await import("@electron/packager");
const electronVersion = JSON.parse(await readFile(require.resolve("electron/package.json"), "utf8")).version;
const [dir] = await packager({
  dir: OUT, out: join(APP, "release", process.argv.includes("--side-by-side") ? "update" : ""), name: "JobMonitor", executableName: "JobMonitor", platform: "win32", arch: "x64",
  electronVersion, icon, overwrite: true, asar: false, prune: false,
  appCopyright: "Personal use", win32metadata: { ProductName: "Job Monitor", FileDescription: "Job Monitor", CompanyName: "Job Monitor" },
});
console.log(`\nBuilt ${join(dir, "JobMonitor.exe")} (unsigned: Windows SmartScreen may ask you to confirm the first time).`);
