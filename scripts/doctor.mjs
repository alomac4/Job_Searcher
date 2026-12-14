import { fileURLToPath } from 'node:url';
import { diagnose } from './lib/doctor.mjs';

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') console.log('node scripts/doctor.mjs [--json]\nRead-only local prerequisite inspection. Does not read .env contents, authenticate to MongoDB, install tools, start services, activate schedules or contact employers. Exit 1 means an unmet prerequisite; warnings are not product acceptance.');
else if (args.length > 1 || args.length === 1 && args[0] !== '--json') { console.error('Use doctor.mjs --help or --json.'); process.exitCode = 1; }
else {
  try {
    const report = await diagnose(fileURLToPath(new URL('../', import.meta.url)));
    if (args[0] === '--json') console.log(JSON.stringify(report, null, 2));
    else { for (const check of report.checks) console.log(`${check.status.toUpperCase()} ${check.name}: ${check.detail}`); console.log(report.boundary); }
    if (!report.readyForLocalStartupReview) process.exitCode = 1;
  } catch { console.error('Local diagnostic failed. No raw command/configuration output was printed; inspect installation paths and prerequisites locally.'); process.exitCode = 1; }
}