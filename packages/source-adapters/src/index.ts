import { validateFixture, type Batch, type DiscoveryCheckpoint, type Fixture, type Profile, type SourceProgress } from '../../domain/src/index.js';
import { extractSource } from './html.js';
import { SafeTransport, type TransportHooks } from './transport.js';
import { extractAmazon } from './amazon.js';

/** Synthetic imports never invoke the opt-in live transport. */
export function discoverSynthetic(profile: Profile, fixture: Fixture): Fixture {
  if (fixture.kind !== 'synthetic-employer-direct') throw new Error('Synthetic import required');
  validateFixture(profile, fixture);
  return structuredClone(fixture);
}

export async function discoverLive(profile: Profile, hooks: TransportHooks = {}, progress?: (value: SourceProgress) => Promise<void>, checkpoints: Record<string, DiscoveryCheckpoint> = {}): Promise<Fixture> {
  const batches: Batch[] = [];
  const signal = AbortSignal.timeout(40_000);
  let total = 0;
  for (const source of profile.sources) {
    const started = performance.now(); const transport = new SafeTransport(source, signal, hooks);
    await progress?.({ sourceId: source.id, status: 'running', elapsedMs: 0, requests: 0 });
    let batch: Batch;
    try {
      if (!source.live || total >= 200) throw new Error('Source not configured or run budget exhausted');
      const result: { listings: Batch['listings']; reason: string; coverage?: Batch['coverage']; checkpoint?: Batch['checkpoint'] } = source.live.adapter === 'amazon-json'
        ? await extractAmazon(source, transport, checkpoints[source.id], 200 - total) : await extractSource(source, transport, checkpoints[source.id], 200 - total);
      const listings = result.listings.slice(0, 200 - total); total += listings.length;
      batch = { sourceId: source.id, status: listings.length ? 'partial' : 'blocked', listings, reason: result.reason,
        ...(result.coverage ? { coverage: result.coverage } : {}), ...(result.checkpoint ? { checkpoint: result.checkpoint } : {}) };
    } catch {
      batch = { sourceId: source.id, status: 'blocked', listings: [], reason: 'policy-network-deadline-or-unsupported-source' };
    }
    batch.elapsedMs = Math.round(performance.now() - started); batch.requests = transport.requests;
    batches.push(batch);
    await progress?.({ sourceId: source.id, status: batch.status, elapsedMs: batch.elapsedMs, requests: batch.requests, ...(batch.reason ? { reason: batch.reason } : {}), ...(batch.coverage ? { coverage: batch.coverage } : {}) });
  }
  const result: Fixture = { kind: 'employer-direct-live', batches };
  validateFixture(profile, result); return result;
}