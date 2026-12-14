import test from 'node:test';
import assert from 'node:assert/strict';
import { researchBudget } from '../../packages/research/src/budget.js';
test('research budgets have bounded defaults and reject fractional, nonfinite and expanded limits', () => {
  assert.deepEqual(researchBudget(), { maxCandidates: 10, maxSeconds: 45 }); assert.deepEqual(researchBudget({ maxCandidates: 1, maxSeconds: 5 }), { maxCandidates: 1, maxSeconds: 5 });
  for (const maxCandidates of [0, 11, 1.5, NaN, Infinity]) assert.throws(() => researchBudget({ maxCandidates, maxSeconds: 45 }));
  for (const maxSeconds of [0, 4, 46, 5.5, NaN, Infinity]) assert.throws(() => researchBudget({ maxCandidates: 1, maxSeconds }));
});