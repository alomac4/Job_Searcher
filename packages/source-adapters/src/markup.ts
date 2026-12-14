/** Bounded, non-executing HTML inspection; never a browser or general HTML renderer. */
export function decode(value: string): string {
  return value.replace(/&(?:amp|quot|apos|lt|gt|nbsp|ndash|mdash|bull|hellip|copy|reg|#39|#x[0-9a-f]+|#\d+);/gi, entity => {
    const named: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&nbsp;': ' ',
      '&ndash;': '–', '&mdash;': '—', '&bull;': '•', '&hellip;': '…', '&copy;': '©', '&reg;': '®', '&#39;': "'" };
    if (named[entity.toLowerCase()]) return named[entity.toLowerCase()]!;
    const hex = entity[2]?.toLowerCase() === 'x';
    const code = Number.parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
}
export function plainText(value: string): string {
  return decode(value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}
export interface Element { tag: string; attrs: Record<string, string>; children: (Element | string)[] }
export const hasClass = (node: Element, name: string): boolean => (node.attrs.class ?? '').split(/\s+/).includes(name);
export function elements(node: Element, predicate: (value: Element) => boolean): Element[] {
  const found: Element[] = [];
  for (const child of node.children) if (typeof child !== 'string') {
    if (predicate(child)) found.push(child);
    found.push(...elements(child, predicate));
  }
  return found;
}
export function nodeText(node: Element): string {
  const collect = (item: Element | string): string => typeof item === 'string' ? item : item.children.map(collect).join(' ');
  return collect(node).replace(/\s+/g, ' ').trim();
}
export function parseMarkup(html: string): Element {
  if (Buffer.byteLength(html) > 2_000_000) throw new Error('Markup size limit');
  const root: Element = { tag: 'root', attrs: {}, children: [] }; const stack = [root];
  const safe = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  const voids = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
  let count = 0;
  for (const match of safe.matchAll(/<(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+/g)) {
    if (++count > 40_000 || stack.length > 128) throw new Error('Markup complexity limit');
    const token = match[0]; const parent = stack[stack.length - 1]!;
    if (!token.startsWith('<')) { parent.children.push(decode(token)); continue; }
    const end = /^<\/\s*([a-z0-9-]+)/i.exec(token);
    if (end) {
      const index = stack.findLastIndex(node => node.tag === end[1]!.toLowerCase());
      if (index > 0) stack.length = index;
      continue;
    }
    const start = /^<([a-z][a-z0-9-]*)\b/i.exec(token); if (!start) continue;
    const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const attr of token.slice(start[0].length).matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      const key = attr[1]!.toLowerCase();
      if (Object.hasOwn(attrs, key)) {
        if (['class', 'href', 'id'].includes(key)) throw new Error('Ambiguous duplicate structural attribute');
        continue; // Observed navigation repeats aria-label; retain first without loosening destinations.
      }
      attrs[key] = decode(attr[2] ?? attr[3] ?? attr[4] ?? '');
    }
    const node: Element = { tag: start[1]!.toLowerCase(), attrs, children: [] }; parent.children.push(node);
    if (!voids.has(node.tag) && !/\/\s*>$/.test(token)) stack.push(node);
  }
  return root;
}