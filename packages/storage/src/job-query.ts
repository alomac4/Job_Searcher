import { InputError } from '../../domain/src/index.js';

/** Literal, bounded title substring search. Never interpret owner input as regex. */
export function jobTitleQuery(value = '') {
  if (typeof value !== 'string' || value.length > 100 || /[\u0000-\u001f\u007f]/u.test(value)) throw new InputError('Use up to 100 printable characters for the job title search.');
  const query = value.trim();
  return { query, filter: query ? { 'listing.title': { $regex: query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } } : {} };
}
export const jobTitleQuerySchema = { type: 'string', maxLength: 100, pattern: '^[^\\u0000-\\u001f\\u007f]*$' };