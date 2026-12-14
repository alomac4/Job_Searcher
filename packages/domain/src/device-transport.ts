import { isIP } from 'node:net';
import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';
import { InputError } from './index.js';

export function deviceOrigin(input: string) {
  let url: URL; try { url = new URL(input); } catch { throw new InputError('Use an exact HTTPS device origin.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.origin !== input || url.hostname.includes('%')) throw new InputError('Use an exact HTTPS device origin without a path, credentials, query or fragment.');
  return url;
}
export function deviceListenHost(input: string) {
  // No wildcard/public listener convenience. Remote acceptance starts on an
  // operator-selected private IPv4 interface; firewall/VPN remains their duty.
  if (isIP(input) !== 4 || !(input.startsWith('127.') || input.startsWith('10.') || input.startsWith('192.168.') || /^172\.(?:1[6-9]|2\d|3[01])\./.test(input))) throw new InputError('Select one explicit loopback or private IPv4 interface; wildcard/public binding is refused.');
  return input;
}
export function deviceCertificate(pem: string | Buffer, origin: string, now = Date.now()) {
  const url = deviceOrigin(origin); let certificate: X509Certificate;
  try { certificate = new X509Certificate(pem); } catch { throw new InputError('Invalid device TLS certificate.'); }
  const host = url.hostname;
  const from = certificate.validFromDate.getTime(); const to = certificate.validToDate.getTime();
  if (![now, from, to].every(Number.isFinite) || now < from || now >= to || !(isIP(host) ? certificate.checkIP(host) : certificate.checkHost(host))) throw new InputError('Device TLS certificate is expired, not yet valid or does not match the configured host.');
  return { certificate, fingerprint: certificate.fingerprint256.replaceAll(':', '').toLowerCase() };
}
export function deviceTlsIdentity(cert: string | Buffer, key: string | Buffer, origin: string, now = Date.now()) {
  const checked = deviceCertificate(cert, origin, now);
  try {
    const publicKey = createPublicKey(createPrivateKey(key)).export({ type: 'spki', format: 'der' });
    if (!publicKey.equals(checked.certificate.publicKey.export({ type: 'spki', format: 'der' }))) throw new Error();
  } catch { throw new InputError('Device TLS private key does not match its certificate.'); }
  return checked;
}