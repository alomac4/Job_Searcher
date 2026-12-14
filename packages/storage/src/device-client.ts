import { Agent, request } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { deviceCertificate, deviceOrigin } from '../../domain/src/device-transport.js';
import { InputError } from '../../domain/src/index.js';
import { deviceFingerprint, deviceId } from './device-pairings.js';

export interface DeviceConnection { origin: string; certificate: string; fingerprint: string }
/** Opt-in Node client seam for native adapters/CLI, not a browser bridge.
 * Requires an out-of-band approved certificate AND its complete digest. It
 * never discovers trust via unauthenticated download/TOFU or follows redirects. */
export class DeviceClient {
  private readonly agent;
  private readonly origin;
  constructor(connection: DeviceConnection) {
    this.origin = deviceOrigin(connection.origin);
    const checked = deviceCertificate(connection.certificate, connection.origin);
    if (!/^[a-f0-9]{64}$/.test(connection.fingerprint) || checked.fingerprint !== connection.fingerprint) throw new InputError('Trusted server certificate fingerprint mismatch.');
    const pin = connection.fingerprint;
    this.agent = new Agent({ keepAlive: false, maxCachedSessions: 0, minVersion: 'TLSv1.3', ca: connection.certificate, rejectUnauthorized: true,
      checkServerIdentity: (host, cert) => checkServerIdentity(host, cert) ?? (cert.fingerprint256?.replaceAll(':', '').toLowerCase() === pin ? undefined : new Error('Pinned certificate mismatch.')) });
  }
  close() { this.agent.destroy(); }
  private json(path: string, method: 'GET' | 'POST', body?: unknown, authorization?: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body)); let settled = false;
      const finish = (error?: Error, result?: unknown) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(result); };
      const fail = () => { req.destroy(); finish(new InputError('Pinned device request failed, timed out, or returned an unsupported response. No retry or alternate transport.')); };
      const req = request({ protocol: 'https:', hostname: this.origin.hostname, port: this.origin.port || 443, path, method, agent: this.agent,
        headers: { Accept: 'application/json', ...(authorization ? { Authorization: authorization } : {}), ...(bytes ? { 'Content-Type': 'application/json', 'Content-Length': bytes.length } : {}) } }, response => {
        if (response.statusCode !== 200 || !/^application\/json(?:;|$)/i.test(String(response.headers['content-type'])) || response.headers['content-encoding']) { response.resume(); fail(); return; }
        const chunks: Buffer[] = []; let length = 0;
        response.on('data', chunk => { length += chunk.length; if (length > 2 * 1024 * 1024) { fail(); return; } chunks.push(Buffer.from(chunk)); });
        response.on('error', fail); response.on('aborted', fail);
        response.on('end', () => { if (settled) return; try { const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); finish(undefined, JSON.parse(text)); } catch { fail(); } });
      });
      const timer = setTimeout(fail, 10000); req.on('error', fail); req.setTimeout(10000, fail); req.end(bytes);
    });
  }
  enroll(id: string, invitation: string, secret: string) {
    deviceId(id); deviceFingerprint(invitation); deviceFingerprint(secret);
    return this.json('/device/v1/enroll', 'POST', { id, invitation, secret });
  }
  private auth(id: string, secret: string) { deviceId(id); deviceFingerprint(secret); return `Device ${id}.${secret}`; }
  session(id: string, secret: string) { return this.json('/device/v1/session', 'GET', undefined, this.auth(id, secret)); }
  reports(id: string, secret: string, before?: string) { if (before !== undefined) deviceId(before); return this.json(`/device/v1/reports${before ? `?before=${before}` : ''}`, 'GET', undefined, this.auth(id, secret)); }
  inventoryReports(id: string, secret: string, before?: string) { if (before !== undefined) deviceId(before); return this.json(`/device/v1/inventory-reports${before ? `?before=${before}` : ''}`, 'GET', undefined, this.auth(id, secret)); }
  inventoryReport(id: string, secret: string, reportId: string, after?: string) { return this.detail('inventory-reports', id, secret, reportId, after); }
  discoveries(id: string, secret: string, reportId: string, after?: string) { return this.detail('reports', id, secret, reportId, after, '/discoveries'); }
  report(id: string, secret: string, reportId: string, after?: string) {
    return this.detail('reports', id, secret, reportId, after);
  }
  private detail(prefix: string, id: string, secret: string, reportId: string, after?: string, suffix = '') {
    deviceId(reportId); if (after !== undefined) deviceId(after);
    return this.json(`/device/v1/${prefix}/${reportId}${suffix}${after ? `?after=${after}` : ''}`, 'GET', undefined, this.auth(id, secret));
  }
}