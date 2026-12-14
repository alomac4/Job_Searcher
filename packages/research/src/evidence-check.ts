import { InputError, hash } from '../../domain/src/index.js';
import { plainText } from '../../source-adapters/src/markup.js';
import type { QualificationDimension } from './qualification.js';
export interface EvidenceCheck { dimension: QualificationDimension; evidenceIndex: number; qualificationRevision: string; url: string; checkedAt: string; contentHash: string; result: 'quote-found' | 'quote-not-found'; basis: 'static-page-text-quote-check-not-qualification-verification' }
export function checkEvidenceText(html: string, quote: string) {
  if (!quote.trim() || quote.length > 2000) throw new InputError('Use a saved bounded evidence quote.');
  // Remove non-content containers; no JS execution, rendering, links, or model interpretation.
  const text = plainText(html.replace(/<(template|noscript|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ''));
  const normalize = (value: string) => value.replace(/\s+/g, ' ').trim();
  return { contentHash: hash(text), result: normalize(text).includes(normalize(quote)) ? 'quote-found' as const : 'quote-not-found' as const };
}