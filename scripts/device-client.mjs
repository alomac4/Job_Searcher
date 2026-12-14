import path from 'node:path';
import { DeviceClient } from '../dist/packages/storage/src/device-client.js';
import { deviceSecret, deviceFingerprint } from '../dist/packages/storage/src/device-pairings.js';
import { readRecoveryFile, writePrivateBackupFile } from '../dist/packages/storage/src/backup-files.js';

let client;
try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log('Enrollment: node scripts/device-client.mjs enroll --request ABSOLUTE_JSON --credential ABSOLUTE_NEW_FILE\nRead: node scripts/device-client.mjs session|reports --credential ABSOLUTE_FILE\nEnrollment JSON has exactly origin,certificateFile,fingerprint,id,invitation,confirmed:true. Acquire certificate and full fingerprint via a trusted separate channel. Owner approves the displayed complete device fingerprint on the PC. Secrets never go in CLI arguments. Credential file is private but NOT encrypted/native secure storage. Do not share it.');
  } else if (args[0] === 'enroll' && args.length === 5 && args[1] === '--request' && args[3] === '--credential' && path.isAbsolute(args[2]) && path.isAbsolute(args[4])) {
    const requestBytes = await readRecoveryFile(args[2]); if (requestBytes.length > 8192) throw new Error(); const config = JSON.parse(requestBytes.toString('utf8'));
    const keys = ['origin', 'certificateFile', 'fingerprint', 'id', 'invitation', 'confirmed'];
    if (!config || Object.keys(config).length !== keys.length || !keys.every(key => Object.hasOwn(config, key)) || config.confirmed !== true || !path.isAbsolute(config.certificateFile)) throw new Error();
    const cert = await readRecoveryFile(config.certificateFile); if (cert.length > 32768) throw new Error(); const secret = deviceSecret();
    const credential = { format: 'job-monitor-device-v1', origin: config.origin, certificate: cert.toString('utf8'), fingerprint: config.fingerprint, id: config.id, secret };
    client = new DeviceClient(credential);
    // Save before consuming invitation: failed persistence must not leave an
    // approved credential lost. Failure leaves a local pending file for review.
    await writePrivateBackupFile(args[4], Buffer.from(JSON.stringify(credential, null, 2)));
    const result = await client.enroll(config.id, config.invitation, secret);
    console.log(JSON.stringify({ result, deviceFingerprint: deviceFingerprint(secret), next: 'Compare all 64 hex characters on the owner PC and explicitly approve. Delete invitation/request file manually; do not reuse it. No owner token or automatic polling.' }, null, 2));
  } else if (['session', 'reports'].includes(args[0]) && args.length === 3 && args[1] === '--credential' && path.isAbsolute(args[2])) {
    const bytes = await readRecoveryFile(args[2]); if (bytes.length > 40000) throw new Error(); const config = JSON.parse(bytes.toString('utf8'));
    const keys = ['format', 'origin', 'certificate', 'fingerprint', 'id', 'secret'];
    if (!config || config.format !== 'job-monitor-device-v1' || Object.keys(config).length !== keys.length || !keys.every(key => Object.hasOwn(config, key))) throw new Error();
    client = new DeviceClient(config); console.log(JSON.stringify(await client[args[0]](config.id, config.secret), null, 2));
  } else throw new Error();
} catch { console.error('Device client refused: review pinned server identity, request/credential file, invitation state, explicit PC approval or revocation. No owner token, credential, raw error or automatic retry printed.'); process.exitCode = 1; }
finally { client?.close(); }