import { InputError } from '../../domain/src/index.js';
export interface ResearchBudget { maxCandidates: number; maxSeconds: number }
export function researchBudget(value: ResearchBudget = { maxCandidates: 10, maxSeconds: 45 }): ResearchBudget {
  if (!value || !Number.isInteger(value.maxCandidates) || value.maxCandidates < 1 || value.maxCandidates > 10
    || !Number.isInteger(value.maxSeconds) || value.maxSeconds < 5 || value.maxSeconds > 45) throw new InputError('Research budget requires 1–10 candidates and 5–45 seconds per explicit batch. Enumeration always uses at most one cell/request.');
  return { maxCandidates: value.maxCandidates, maxSeconds: value.maxSeconds };
}