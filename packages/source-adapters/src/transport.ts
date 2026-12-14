import { lookup } from 'node:dns/promises';
import { get, type RequestOptions } from 'node:https';
import { isIP } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { amazonJsonDestination, assertEmployerPage, employerOrigin, publicUrl, InputError, type Source } from '../../domain/src/index.js';

export interface Address { address: string; family: number }
export interface Response { status: number; headers: Record<string, string | undefined>; body: string }
export interface TransportHooks {
  resolve?: (hostname: string) => Promise<Address[]>;
  dispatch?: (url: URL, address: Address, signal: AbortSignal) => Promise<Response>;
  beforeRequest?: () => Promise<void>;
  backoff?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}
export function publicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number) as [number, number, number];
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99)))
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
  }
  // Conservative allowlist: global unicast only, excluding transition/special/documentation blocks.
  const value = address.toLowerCase();
  return isIP(value) === 6 && /^[23][0-9a-f]{3}:/.test(value)
    && !/^(?:2001:|2002:|3ffe:|3fff:)/.test(value);
}
export function approvedDestination(source: Source, value: string): URL {
  if (source.live?.adapter === 'browser-html') {
    const requested = new URL(value);
    if (/\/(?:apply|application|login|auth|account|subscription)(?:\/|$)/i.test(requested.pathname)) throw new InputError('Browser application/authentication routes are forbidden');
  }
  if (source.live?.adapter === 'browser-html' && source.live.resources?.includes(value)) {
    const url = publicUrl(value); employerOrigin(url.origin); const host = new URL(source.origin).hostname.replace(/^www\./, '');
    if (url.port || (url.hostname !== host && !url.hostname.endsWith(`.${host}`)) || /%|\\/.test(url.pathname)
      || /\/(?:apply|application|login|auth|account|subscription)(?:\/|$)/i.test(url.pathname)) throw new InputError('Unsafe browser resource');
    return url;
  }
  if (source.live?.adapter === 'amazon-json') return amazonJsonDestination(source, value);
  const url = new URL(assertEmployerPage(source, value));
  if (!source.live || !source.live.paths.some(path => url.pathname === path || url.pathname.startsWith(`${path}/`))) throw new InputError('Destination outside approved live paths');
  if (source.live.adapter === 'amazon-static' && !/^\/en\/(?:search\/?|jobs\/\d+(?:\/[a-zA-Z0-9_-]+)?\/?)$/.test(url.pathname)) throw new InputError('Unsupported Amazon route');
  if (source.live.adapter === 'siemens-static' && (url.origin !== 'https://jobs.siemens.com'
    || !/^\/en_US\/externaljobs\/(?:SearchJobs\/?|JobDetail\/\d+\/?)$/.test(url.pathname)
    || (/\/JobDetail\//.test(url.pathname) && !!url.search))) throw new InputError('Unsupported Siemens route');
  return url;
}
// The caller must enforce destination/DNS policy before using this low-level GET.
export function dispatchPublicGet(url: URL, address: Address, signal: AbortSignal, maxBytes = 2_000_000): Promise<Response> {
  return new Promise((resolve, reject) => {
    const options: RequestOptions & { autoSelectFamily: boolean } = { agent: false, autoSelectFamily: false, signal,
      lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
      headers: { 'User-Agent': 'JobMonitor/0.2 (bounded employer-direct monitor)', Accept: 'text/html,application/ld+json,application/json', 'Accept-Encoding': 'identity' }, maxHeaderSize: 16_384 };
    const request = get(url, options, response => {
      const chunks: Buffer[] = []; let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > Math.min(2_000_000, maxBytes)) request.destroy(new Error('Response size limit'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('aborted', () => reject(new Error('Incomplete response')));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: {
        location: response.headers.location, 'content-type': response.headers['content-type'], 'content-encoding': response.headers['content-encoding']
      }, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
  });
}
export class SafeTransport {
  requests = 0;
  retries = 0;
  private bytes = 0;
  constructor(readonly source: Source, readonly signal: AbortSignal, private readonly hooks: TransportHooks = {},
    readonly destination: (value: string) => URL = value => approvedDestination(source, value), private readonly inventoryJson = false) {}
  async get(value: string): Promise<{ url: string; body: string; contentType: string }> {
    let url = this.destination(value);
    let attempts = 0;
    for (let redirects = 0; redirects <= 3; redirects++) {
      this.signal.throwIfAborted();
      const maxRequests = this.source.live?.adapter === 'browser-html' ? 30 : 10;
      if (this.requests >= maxRequests) throw new InputError('Source request budget exhausted');
      await this.hooks.beforeRequest?.();
      const signal = AbortSignal.any([this.signal, AbortSignal.timeout(5000)]);
      const resolved = (this.hooks.resolve ?? (hostname => lookup(hostname, { all: true })))(url.hostname);
      const addresses = await new Promise<Address[]>((resolve, reject) => {
        const abort = () => reject(new Error('DNS deadline exceeded'));
        signal.addEventListener('abort', abort, { once: true });
        resolved.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
      });
      signal.throwIfAborted();
      if (!addresses.length || addresses.some(item => !publicAddress(item.address) || isIP(item.address) !== item.family)) throw new InputError('Unsafe DNS answer; request blocked');
      // Recheck ownership after DNS: a cancellation must not result in a new dispatch.
      await this.hooks.beforeRequest?.(); signal.throwIfAborted();
      this.requests++;
      let response: Response;
      try { response = await (this.hooks.dispatch ?? dispatchPublicGet)(url, addresses.find(item => item.family === 4) ?? addresses[0]!, signal); }
      catch (error) {
        if (attempts >= 2 || this.signal.aborted || this.requests >= maxRequests) throw error;
        const delay = 250 * 2 ** attempts++; this.retries++;
        await (this.hooks.backoff ?? ((ms, abort) => sleep(ms, undefined, { signal: abort })))(delay, this.signal);
        redirects--; continue;
      }
      if (Buffer.byteLength(response.body, 'utf8') > 2_000_000) throw new InputError('Response size limit');
      this.bytes += Buffer.byteLength(response.body, 'utf8');
      if (this.bytes > 8_000_000) throw new InputError('Source total response size limit');
      // Never retry access controls, challenges, policy violations or malformed content.
      if ([429, 502, 503, 504].includes(response.status) && attempts < 2 && this.requests < maxRequests) {
        const delay = 250 * 2 ** attempts++; this.retries++;
        await (this.hooks.backoff ?? ((ms, abort) => sleep(ms, undefined, { signal: abort })))(delay, this.signal);
        redirects--; continue;
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (this.source.live?.adapter === 'amazon-json') throw new InputError('Amazon JSON redirects are not supported');
        if (redirects === 3 || !response.headers.location) throw new InputError('Redirect limit or missing destination');
        url = this.destination(new URL(response.headers.location, url).toString());
        continue;
      }
      if (response.status !== 200 || (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')
        || !(this.source.live?.adapter === 'amazon-json' ? /^application\/json(?:;|$)/i : this.inventoryJson
          ? /^(?:text\/html|application\/(?:ld\+json|json|javascript)|text\/javascript)(?:;|$)/i : this.source.live?.adapter === 'browser-html'
          ? /^(?:text\/html|application\/(?:ld\+json|json|javascript)|text\/javascript)(?:;|$)/i : /^(?:text\/html|application\/ld\+json)(?:;|$)/i)
          .test(response.headers['content-type'] ?? '')) throw new InputError('Unsupported response or source unavailable');
      return { url: url.toString(), body: response.body, contentType: response.headers['content-type']! };
    }
    throw new InputError('Redirect limit');
  }
}