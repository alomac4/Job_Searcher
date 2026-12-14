import { lookup } from 'node:dns/promises';
import { get, type RequestOptions } from 'node:https';
import { isIP } from 'node:net';
import { InputError, publicUrl } from '../../domain/src/index.js';
import { publicAddress, type Address } from '../../source-adapters/src/transport.js';

export interface ResearchResponse { body: string; contentType: string }
export interface ResearchHooks { resolve?: (host: string) => Promise<Address[]>; dispatch?: (url: URL, address: Address, signal: AbortSignal) => Promise<ResearchResponse>; beforeDispatch?: () => Promise<void> }
export async function researchGet(value: string, allowed: (url: URL) => boolean, signal: AbortSignal, hooks: ResearchHooks = {}): Promise<ResearchResponse> {
  const url = publicUrl(value); if (!allowed(url)) throw new InputError('Research destination is not explicitly approved.');
  signal.throwIfAborted();
  const addresses = await new Promise<Address[]>((resolve, reject) => {
    const abort = () => reject(new InputError('Research DNS cancelled or timed out.'));
    signal.addEventListener('abort', abort, { once: true });
    (hooks.resolve ?? (host => lookup(host, { all: true })))(url.hostname).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  }); signal.throwIfAborted();
  if (!addresses.length || addresses.some(a => !publicAddress(a.address) || isIP(a.address) !== a.family)) throw new InputError('Unsafe research DNS; request blocked.');
  await hooks.beforeDispatch?.(); signal.throwIfAborted(); if (!allowed(url)) throw new InputError('Research approval changed.');
  const address = addresses.find(a => a.family === 4) ?? addresses[0]!;
  const result = await (hooks.dispatch ?? ((target, ip, abort) => new Promise<ResearchResponse>((resolve, reject) => {
    const options: RequestOptions & { autoSelectFamily: boolean } = { agent: false, autoSelectFamily: false, signal: abort, lookup: (_host, _opts, cb) => cb(null, ip.address, ip.family), headers: { 'User-Agent': 'JobMonitor/0.1 (single-owner bounded employer research)', Accept: 'application/json,text/html', 'Accept-Encoding': 'identity' } };
    const req = get(target, options, response => {
      // No redirects, auth, cookies, compression or automatic retry/fallback.
      if (response.statusCode !== 200 || response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') { response.resume(); reject(new InputError('Research source unavailable or redirected; no fallback.')); return; }
      let bytes = 0; const chunks: Buffer[] = []; response.on('data', chunk => { bytes += chunk.length; if (bytes > 2000000) response.destroy(new Error('Research response limit')); else chunks.push(chunk); });
      response.on('error', reject); response.on('end', () => resolve({ body: Buffer.concat(chunks).toString('utf8'), contentType: String(response.headers['content-type'] ?? '') }));
    }); req.on('error', reject);
  })))(url, address, signal);
  if (Buffer.byteLength(result.body) > 2000000) throw new InputError('Research response exceeds 2 MB.'); return result;
}
export function overpassUrl(query: string): string { return `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`; }
export const overpassAllowed = (url: URL) => url.origin === 'https://overpass-api.de' && url.pathname === '/api/interpreter' && [...url.searchParams.keys()].every(k => k === 'data');