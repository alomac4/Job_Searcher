import { writeFile } from 'node:fs/promises';
import { localReview, embeddingSpike } from '../dist/packages/talent/src/local-model.js';
const model = process.argv[2]; if (!model) throw new Error('Specify an already installed model; no automatic downloads. Synthetic local-only smoke.');
const results = [];
for (const [name, run] of [['review', () => localReview(model, true, 'Synthetic vacancy. Build TypeScript React interfaces and PostgreSQL services.', ['TypeScript'])], ['embeddings', () => embeddingSpike(model, true)]]) {
  const start = performance.now();
  try { const result = await run(); results.push({ name, success: true, elapsedMs: Math.round(performance.now() - start), result }); }
  catch (error) { results.push({ name, success: false, elapsedMs: Math.round(performance.now() - start), error: error.message }); }
  await writeFile('.local/M4-local-model-smoke.json', JSON.stringify({ synthetic: true, model, results }, null, 2));
  console.log(`${name}: ${results.at(-1).success ? 'passed' : 'unsupported-or-failed'}`);
}