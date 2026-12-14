import { InputError } from '../../domain/src/index.js';
import { deviceCertificate, deviceOrigin } from '../../domain/src/device-transport.js';
import { X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { WindowsCredentialEncryption } from '../../talent/src/windows-credentials.js';
import { deviceFingerprint, deviceId } from './device-pairings.js';
import { readRecoveryFile, writePrivateBackupFile } from './backup-files.js';
import type { DeviceConnection } from './device-client.js';

export interface DeviceCredential extends DeviceConnection { format: 'job-monitor-device-v1'; id: string; secret: string }
export interface DeviceEncryption { readonly id: string; encrypt(value: string): Promise<Uint8Array>; decrypt(value: Uint8Array): Promise<string> }
const exact = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
export function validateDeviceCredential(value: unknown): DeviceCredential {
  if (!record(value) || !exact(value, ['format', 'origin', 'certificate', 'fingerprint', 'id', 'secret']) || value.format !== 'job-monitor-device-v1'
    || typeof value.origin !== 'string' || typeof value.certificate !== 'string' || value.certificate.length > 32768 || typeof value.fingerprint !== 'string') throw new InputError('Invalid device credential schema.');
  deviceId(value.id); deviceFingerprint(value.secret as string);
  // Local schema checks do not require the old certificate still be valid: an
  // expired credential must be readable for explicit offline certificate re-trust.
  if (!/^[a-f0-9]{64}$/.test(value.fingerprint)) throw new InputError('Invalid certificate pin.');
  const origin = deviceOrigin(value.origin); let certificate: X509Certificate;
  try { certificate = new X509Certificate(value.certificate); } catch { throw new InputError('Invalid credential certificate.'); }
  if (certificate.fingerprint256.replaceAll(':', '').toLowerCase() !== value.fingerprint || !(isIP(origin.hostname) ? certificate.checkIP(origin.hostname) : certificate.checkHost(origin.hostname))) throw new InputError('Credential certificate/pin/host mismatch.');
  return value as unknown as DeviceCredential;
}
export class DeviceVault {
  constructor(private readonly encryption: DeviceEncryption = new WindowsCredentialEncryption()) {}
  async save(filename: string, value: DeviceCredential) {
    const credential = validateDeviceCredential(value); const text = JSON.stringify({ purpose: 'job-monitor-device-credential-v1', credential });
    if (Buffer.byteLength(text) > 65536) throw new InputError('Protected credential payload too large.');
    const sealed = Buffer.from(await this.encryption.encrypt(text));
    if (!sealed.length || sealed.length > 70000) throw new InputError('Invalid protected credential length.');
    await writePrivateBackupFile(filename, Buffer.from(JSON.stringify({ format: 'job-monitor-device-vault-v1', provider: this.encryption.id, sealed: sealed.toString('base64') })));
  }
  async read(filename: string): Promise<DeviceCredential> {
    const bytes = await readRecoveryFile(filename, false, 100000);
    let outer: unknown; try { outer = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new InputError('Invalid protected credential envelope.'); }
    if (!record(outer) || !exact(outer, ['format', 'provider', 'sealed']) || outer.format !== 'job-monitor-device-vault-v1' || outer.provider !== this.encryption.id || typeof outer.sealed !== 'string') throw new InputError('Protected credential provider mismatch. No plaintext fallback.');
    const sealed = Buffer.from(outer.sealed, 'base64'); if (!sealed.length || sealed.length > 70000 || sealed.toString('base64') !== outer.sealed) throw new InputError('Invalid protected credential encoding.');
    const text = await this.encryption.decrypt(sealed); if (Buffer.byteLength(text) > 65536) throw new InputError('Protected credential payload too large.');
    let inner: unknown; try { inner = JSON.parse(text); } catch { throw new InputError('Invalid protected credential payload.'); }
    if (!record(inner) || !exact(inner, ['purpose', 'credential']) || inner.purpose !== 'job-monitor-device-credential-v1') throw new InputError('Protected credential purpose mismatch.');
    return validateDeviceCredential(inner.credential);
  }
  async importPlaintext(source: string, destination: string, confirmed: boolean) {
    if (confirmed !== true) throw new InputError('Explicitly confirm migration of the old plaintext credential into a new protected file.');
    const bytes = await readRecoveryFile(source, false, 40000);
    const credential = validateDeviceCredential(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    await this.save(destination, credential); return { id: credential.id, sourcePreserved: true, networkRequests: 0 };
  }
  async retrust(source: string, destination: string, certificate: string, fingerprint: string, confirmed: boolean) {
    if (confirmed !== true) throw new InputError('Compare the complete replacement certificate fingerprint through a trusted separate channel.');
    const credential = await this.read(source); const identity = deviceCertificate(certificate, credential.origin);
    if (!/^[a-f0-9]{64}$/.test(fingerprint) || identity.fingerprint !== fingerprint || fingerprint === credential.fingerprint) throw new InputError('Replacement certificate fingerprint mismatch or unchanged identity.');
    await this.save(destination, { ...credential, certificate, fingerprint });
    return { id: credential.id, origin: credential.origin, fingerprint, sourcePreserved: true, networkRequests: 0, label: 'Explicit offline certificate re-trust only. Device approval/revocation unchanged; verify session manually.' };
  }
}