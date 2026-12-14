// Build the Job Monitor Android app (personal use): release/JobMonitor.apk
//   node scripts/build-android.mjs
// Needs the Android SDK (Android Studio's default %LOCALAPPDATA%\Android\Sdk, or ANDROID_HOME) and a JDK 17+.
// The apk is signed with this PC's Android debug key, so it installs directly and later builds from this PC update it.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { png } from "../desktop/icon.mjs";

const APP = fileURLToPath(new URL("..", import.meta.url));
const AND = join(APP, "android");
const win = process.platform === "win32";

// 1. shared autofill script + Android glue -> assets/autofill.js; launcher icon
console.log("1/3 autofill script and icon");
mkdirSync(join(AND, "app/src/main/assets"), { recursive: true });
writeFileSync(join(AND, "app/src/main/assets/autofill.js"), readFileSync(join(APP, "desktop/autofill-core.js"), "utf8") + "\n" + readFileSync(join(AND, "autofill-glue.js"), "utf8"));
for (const [dir, size] of [["mipmap-mdpi", 48], ["mipmap-hdpi", 72], ["mipmap-xhdpi", 96], ["mipmap-xxhdpi", 144], ["mipmap-xxxhdpi", 192]]) {
  mkdirSync(join(AND, "app/src/main/res", dir), { recursive: true });
  writeFileSync(join(AND, "app/src/main/res", dir, "ic_launcher.png"), png(size));
}

// 2. SDK and JDK
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData/Local"), "Android/Sdk");
if (!existsSync(join(sdk, "platforms"))) throw new Error(`Android SDK not found at ${sdk}. Install Android Studio or set ANDROID_HOME.`);
writeFileSync(join(AND, "local.properties"), `sdk.dir=${sdk.replace(/\\/g, "/")}\n`);
function findJdk() {
  if (process.env.JAVA_HOME && existsSync(process.env.JAVA_HOME)) return process.env.JAVA_HOME;
  const roots = win ? ["C:/Program Files/Java", "C:/Program Files/Eclipse Adoptium", "C:/Program Files/Microsoft", "C:/Program Files/Android/Android Studio"] : ["/usr/lib/jvm"];
  for (const r of roots) {
    if (!existsSync(r)) continue;
    if (existsSync(join(r, "jbr/bin"))) return join(r, "jbr");
    const jdks = readdirSync(r).filter(d => /^jdk-?(1[7-9]|2\d)/.test(d)).sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]));
    if (jdks[0]) return join(r, jdks[0]);
  }
  return null;
}
const JAVA_HOME = findJdk();
if (!JAVA_HOME) throw new Error("No JDK 17+ found. Install one, or set JAVA_HOME.");

// 3. Gradle: the project's wrapper, or a Gradle already downloaded by another project
console.log("2/3 gradle build (first run downloads the Android build tools)");
let gradle = join(AND, win ? "gradlew.bat" : "gradlew");
if (!existsSync(gradle)) {
  const dists = join(homedir(), ".gradle/wrapper/dists");
  // AGP 8.12 uses Gradle internals removed in newer 9.x releases.
  const found = existsSync(dists) ? readdirSync(dists).filter(d => /^gradle-(8\.1[3-9]|9\.[0-3])(?:\.|-)/.test(d)).sort().reverse()
    .flatMap(d => readdirSync(join(dists, d)).map(h => join(dists, d, h, d.replace(/-(bin|all)$/, ""), "bin", win ? "gradle.bat" : "gradle"))).find(existsSync) : null;
  if (!found) throw new Error("Gradle not found: install Gradle 8.13+ or open android/ once in Android Studio.");
  gradle = found;
}
const env = { ...process.env, JAVA_HOME, ANDROID_HOME: sdk };
execFileSync(win ? `"${gradle}"` : gradle, ["--no-daemon", "-q", "assembleRelease"], { cwd: AND, env, stdio: "inherit", shell: win }); // quoted: paths with spaces

console.log("3/3 copy");
mkdirSync(join(APP, "release"), { recursive: true });
const apk = join(APP, "release/JobMonitor.apk");
copyFileSync(join(AND, "app/build/outputs/apk/release/app-release.apk"), apk);
console.log(`\nBuilt ${apk}\nCopy it to the phone and open it (allow "install unknown apps" for your file manager once).`);
