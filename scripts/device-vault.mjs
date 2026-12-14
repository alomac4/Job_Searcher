import path from 'node:path';
import { DeviceVault } from '../dist/packages/storage/src/device-vault.js';
import { DeviceClient } from '../dist/packages/storage/src/device-client.js';
import { deviceCertificate } from '../dist/packages/domain/src/device-transport.js';
import { deviceSecret, deviceFingerprint } from '../dist/packages/storage/src/device-pairings.js';
import { readRecoveryFile } from '../dist/packages/storage/src/backup-files.js';
const args = process.argv.slice(2); let client;
try {
  const vault = new DeviceVault();
  if (args.length === 1 && args[0] === '--help') console.log('Windows CurrentUser DPAPI device vault. No plaintext fallback.\nEnroll: enroll --request ABSOLUTE_JSON --output NEW_VAULT\nEnrollment JSON has exactly origin,certificateFile,fingerprint,id,invitation,confirmed:true.\nPublic identity: identity --origin HTTPS_ORIGIN --cert ABSOLUTE_PEM\nMigrate existing plaintext: import --source ABSOLUTE_FILE --output NEW_VAULT --confirm\nExplicit offline certificate re-trust: retrust --source VAULT --request ABSOLUTE_JSON --output NEW_VAULT\nRead: session --vault VAULT; reports|inventory-reports --vault VAULT [--before ID]\nDetail: report|inventory-report|discoveries --vault VAULT --id REPORT_ID [--after ID]\nRe-trust JSON has exactly certificateFile,fingerprint,confirmed:true. Origin/device identity cannot change. All file paths must be absolute; destinations must be new files; sources remain unchanged.');
  else if (args[0] === 'import' && args.length === 6 && args[1] === '--source' && args[3] === '--output' && args[5] === '--confirm') {
    console.log(JSON.stringify(await vault.importPlaintext(args[2], args[4], true)));
  } else if (args[0] === 'enroll' && args.length === 5 && args[1] === '--request' && args[3] === '--output') {
    const bytes = await readRecoveryFile(args[2],false,8192); const c = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    const keys = ['origin','certificateFile','fingerprint','id','invitation','confirmed'];
    if (!c || Object.keys(c).length !== keys.length || !keys.every(key => Object.hasOwn(c,key)) || c.confirmed !== true || !path.isAbsolute(c.certificateFile)) throw new Error();
    const cert = await readRecoveryFile(c.certificateFile,false,32768); const secret = deviceSecret();
    const credential = { format: 'job-monitor-device-v1', origin: c.origin, certificate: cert.toString(), fingerprint: c.fingerprint, id: c.id, secret };
    client = new DeviceClient(credential); await vault.save(args[4], credential); const result = await client.enroll(c.id,c.invitation,secret);
    console.log(JSON.stringify({result,deviceFingerprint:deviceFingerprint(secret),next:'Compare entire device fingerprint on owner PC and explicitly approve. Vault saved before enrollment. No automatic retry.'}));
  } else if (args[0] === 'retrust' && args.length === 7 && args[1] === '--source' && args[3] === '--request' && args[5] === '--output') {
    const bytes = await readRecoveryFile(args[4],false,8192); const c = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if (!c || Object.keys(c).length !== 3 || !['certificateFile','fingerprint','confirmed'].every(key=>Object.hasOwn(c,key)) || c.confirmed !== true) throw new Error();
    const cert = await readRecoveryFile(c.certificateFile,false,32768); console.log(JSON.stringify(await vault.retrust(args[2],args[6],cert.toString(),c.fingerprint,true)));
  } else if (args[0] === 'identity' && args.length === 5 && args[1] === '--origin' && args[3] === '--cert') {
    const cert = await readRecoveryFile(args[4],false,32768); console.log(JSON.stringify({origin:args[2],fingerprint:deviceCertificate(cert,args[2]).fingerprint}));
  } else if (['session','reports','inventory-reports','report','inventory-report','discoveries'].includes(args[0]) && args[1] === '--vault') {
    const detail = ['report','inventory-report','discoveries'].includes(args[0]);
    if (detail ? ![5,7].includes(args.length) || args[3] !== '--id' || args.length === 7 && args[5] !== '--after' : ![3,5].includes(args.length) || args.length === 5 && args[3] !== '--before' || args[0] === 'session' && args.length !== 3) throw new Error();
    const c = await vault.read(args[2]); client = new DeviceClient(c); let result;
    if (args[0] === 'session') result = await client.session(c.id,c.secret);
    else if (args[0] === 'reports') result = await client.reports(c.id,c.secret,args[4]);
    else if (args[0] === 'inventory-reports') result = await client.inventoryReports(c.id,c.secret,args[4]);
    else if (args[0] === 'report') result = await client.report(c.id,c.secret,args[4],args[6]);
    else if (args[0] === 'inventory-report') result = await client.inventoryReport(c.id,c.secret,args[4],args[6]);
    else result = await client.discoveries(c.id,c.secret,args[4],args[6]);
    console.log(JSON.stringify(result,null,2));
  } else throw new Error();
} catch { console.error('Protected device operation refused. Review Windows account/DPAPI, exact inputs, new output path, trusted identity, owner approval or revocation. Source preserved; no plaintext fallback, raw error or automatic retry.'); process.exitCode=1; }
finally { client?.close(); }