export interface FieldSuggestion { field: 'email' | 'phone' | 'link'; value: string; start: number; end: number }
// Browser-only review of literal text. No storage, network or identity inference.
export function resumeFieldSuggestions(text: string): FieldSuggestion[] {
  if (typeof text !== 'string' || text.length > 60000 || /\u0000/.test(text)) throw new Error('Use up to 60,000 reviewed resume characters.');
  const patterns = [
    ['email', /\b[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,}\b/gi],
    ['phone', /(?:\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g],
    ['link', /https:\/\/[^\s<>"']+/gi]
  ] as const;
  const suggestions: FieldSuggestion[] = [];
  for (const [field, pattern] of patterns) for (const match of text.matchAll(pattern)) {
    const value = match[0].replace(/[.,;)]+$/, '');
    if (value.length > 500 || suggestions.some(s => s.field === field && s.value === value)) continue;
    suggestions.push({ field, value, start: match.index, end: match.index + value.length });
    if (suggestions.length === 30) return suggestions;
  }
  return suggestions;
}