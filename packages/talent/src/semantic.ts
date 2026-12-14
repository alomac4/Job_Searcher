import type { Store } from '../../storage/src/index.js';
import { ConflictError, InputError, hash } from '../../domain/src/index.js';
import { checkModel, localRequest, type LocalCall } from './local-model.js';
import { embeddingInput, embeddingProtocol } from './embedding-input.js';

interface VectorChunk { _id: string; profileId: string; observationId: string; modelKey: string; contentHash: string; chunk: number; text: string; vector: number[] }
function validateVectors(value: unknown, expected: number): number[][] {
  if (!Array.isArray(value) || value.length !== expected || !Array.isArray(value[0]) || !value[0].length || value[0].length > 8192
    || value.some(v => !Array.isArray(v) || v.length !== value[0].length || v.some(n => !Number.isFinite(n)) || !v.some(n => n !== 0))) throw new InputError('Embedding model produced invalid, zero or inconsistent vectors.');
  return value as number[][];
}
export function cosine(a: number[], b: number[]) {
  if (a.length !== b.length) throw new InputError('Embedding dimensions changed; rebuild this model index.');
  const norm = Math.sqrt(a.reduce((sum, n) => sum + n * n, 0) * b.reduce((sum, n) => sum + n * n, 0));
  if (!norm) throw new InputError('Cannot compare zero vectors.'); return a.reduce((sum, n, i) => sum + n * b[i]!, 0) / norm;
}
export class SemanticService {
  readonly chunks; private active = false;
  constructor(readonly store: Store, readonly call: LocalCall = localRequest) { this.chunks = store.db.collection<VectorChunk>('semanticChunks'); }
  private async modelKey(model: string, consent: boolean) {
    if (!consent) throw new InputError('Explicit local embedding consent required.'); await checkModel(model, this.call, 'embedding');
    const tags = await this.call('/api/tags'); const item = (tags.models as { name: string; digest?: string }[]).find(m => m.name === model);
    if (!item?.digest) throw new InputError('Model digest unavailable; cannot safely version embeddings.');
    return hash(JSON.stringify(['job-chunks-v2-1500chars', embeddingProtocol(model), model, item.digest]));
  }
  async index(profileId: string, model: string, consent: boolean) {
    await this.store.profile(profileId); if (this.active) throw new ConflictError('A semantic batch is already running.'); this.active = true;
    try {
      const modelKey = await this.modelKey(model, consent); const observations = await this.store.observations.find({ profileId }).sort({ _id: 1 }).limit(1001).toArray();
      let processed = 0; let remaining = 0; const start = performance.now();
      for (const o of observations.slice(0, 1000)) {
        const text = `${o.listing.title}\n${o.listing.description}`; const contentHash = hash(text);
        const old = await this.chunks.findOne({ profileId, observationId: o._id, modelKey, contentHash }); if (old) continue;
        if (processed >= 3 || performance.now() - start > 35000) { remaining++; continue; }
        const parts = Array.from({ length: Math.max(1, Math.ceil(Math.min(text.length, 12000) / 1500)) }, (_, i) => text.slice(i * 1500, Math.min((i + 1) * 1500, 12000)));
        const response = await this.call('/api/embed', { model, input: parts.map(part => embeddingInput(model, 'document', part)), truncate: false, keep_alive: 0 }); const vectors = validateVectors(response.embeddings, parts.length);
        // Insert all chunks atomically; a killed partial batch cannot masquerade as a completed job.
        const session = this.store.client.startSession();
        try { await session.withTransaction(async () => {
          await this.chunks.deleteMany({ profileId, observationId: o._id, modelKey }, { session });
          await this.chunks.insertMany(parts.map((part, chunk) => ({ _id: hash(JSON.stringify([profileId, o._id, modelKey, contentHash, chunk])), profileId, observationId: o._id, modelKey, contentHash, chunk, text: part, vector: vectors[chunk]! })), { session });
        }); } finally { await session.endSession(); }
        processed++;
      }
      return { processed, remaining, capped: observations.length > 1000, modelKey, storage: 'MongoDB ordinary persisted vectors; bounded application cosine ranking, NOT native MongoDB vector search', label: 'Up to three jobs per explicit resumable batch, 12,000 characters per job, 1000-job safety cap. Not a quality benchmark.' };
    } finally { this.active = false; }
  }
  async search(profileId: string, model: string, consent: boolean, query: string) {
    await this.store.profile(profileId); if (!query.trim() || query.length > 2000) throw new InputError('Use a nonempty semantic query up to 2000 characters.');
    const modelKey = await this.modelKey(model, consent); const stored = await this.chunks.find({ profileId, modelKey }).limit(8001).toArray();
    if (stored.length > 8000) throw new InputError('Semantic index exceeds safety cap.'); if (!stored.length) throw new InputError('No chunks for this model version; build an index batch first.');
    const response = await this.call('/api/embed', { model, input: [embeddingInput(model, 'query', query)], truncate: false, keep_alive: 0 }); const vector = validateVectors(response.embeddings, 1)[0]!;
    const current = await this.store.observations.find({ profileId, _id: { $in: [...new Set(stored.map(s => s.observationId))] } }).toArray();
    const hashes = new Map(current.map(o => [o._id, hash(`${o.listing.title}\n${o.listing.description}`)])); const titles = new Map(current.map(o => [o._id, o.listing.title]));
    const ranked = stored.filter(c => hashes.get(c.observationId) === c.contentHash).map(c => ({ observationId: c.observationId, title: titles.get(c.observationId)!, excerpt: c.text, score: cosine(vector, c.vector) })).sort((a, b) => b.score - a.score);
    const best = new Map<string, typeof ranked[number]>(); for (const item of ranked) if (!best.has(item.observationId)) best.set(item.observationId, item);
    return { results: [...best.values()].slice(0, 20), modelKey, indexedJobs: best.size, staleChunksIgnored: stored.filter(c => hashes.get(c.observationId) !== c.contentHash).length,
      label: 'Semantic similarity is not a qualification score, publication proof or exhaustive search. Only current-version indexed jobs are ranked.' };
  }
}