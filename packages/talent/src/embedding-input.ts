// Nomic publisher's retrieval contract: documents and queries use distinct task prefixes.
// Version is part of model index identity, so unprefixed vectors are never silently reused.
export function embeddingProtocol(model: string): string {
  return /(?:^|\/)nomic-embed-text(?=:|$)/i.test(model) ? 'nomic-retrieval-prefix-v1' : 'plain-text-v1';
}
export function embeddingInput(model: string, purpose: 'document' | 'query', text: string): string {
  return embeddingProtocol(model) === 'nomic-retrieval-prefix-v1' ? `${purpose === 'document' ? 'search_document' : 'search_query'}: ${text}` : text;
}