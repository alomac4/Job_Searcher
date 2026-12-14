import { publicUrl, type Listing, type Source } from '../../domain/src/index.js';
import { approvedDestination } from './transport.js';
import { elements, hasClass, nodeText, parseMarkup } from './markup.js';

export function parseSiemens(source: Source, url: string, html: string): { listings: Listing[]; links: string[]; incomplete: boolean } {
  const root = parseMarkup(html); const page = approvedDestination(source, url);
  const detail = /\/JobDetail\/(\d+)\/?$/.exec(page.pathname); const links: string[] = [];
  if (!detail) {
    for (const anchor of elements(root, node => node.tag === 'a' && !!node.attrs.href)) {
      try {
        const target = approvedDestination(source, new URL(anchor.attrs.href!, page).toString());
        const next = /\bnext\b/i.test(anchor.attrs['aria-label'] ?? '') || /^(?:next\s*(?:>>|»|›)?|>)$/i.test(nodeText(anchor));
        if (/\/JobDetail\/\d+\/?$/.test(target.pathname)) links.push(target.toString());
        else if (next && Number(target.searchParams.get('folderOffset')) > Number(page.searchParams.get('folderOffset') ?? 0)) links.push(target.toString());
      } catch { /* Application/account, other locales, widgets and external destinations are not discovery. */ }
    }
    // Prioritize details over pagination, including when markup places navigation first.
    return { listings: [], links: [...new Set(links)].sort((a, b) => Number(b.includes('/JobDetail/')) - Number(a.includes('/JobDetail/'))), incomplete: false };
  }
  const fields = new Map<string, string>();
  const containers = elements(root, node => hasClass(node, 'article__content__view__field'));
  for (const field of containers) {
    const labels = elements(field, node => hasClass(node, 'article__content__view__field__label'));
    const values = elements(field, node => hasClass(node, 'article__content__view__field__value'));
    if (!labels.length) continue;
    if (labels.length !== 1 || values.length !== 1) throw new Error('Ambiguous Siemens field');
    const key = nodeText(labels[0]!); if (fields.has(key)) throw new Error('Duplicate Siemens field');
    fields.set(key, nodeText(values[0]!));
  }
  const descriptions = containers.filter(node => hasClass(node, 'tf_replaceFieldVideoTokens'));
  const headings = elements(root, node => node.tag === 'h3' && hasClass(node, 'section__header__text__title'));
  const locationFields = containers.filter(node => hasClass(node, 'tf_locations'));
  if (fields.get('Job ID') !== detail[1] || descriptions.length !== 1 || headings.length !== 1 || locationFields.length !== 1) throw new Error('Missing or conflicting Siemens identity/content');
  const descriptionValues = elements(descriptions[0]!, node => hasClass(node, 'article__content__view__field__value'));
  if (descriptionValues.length !== 1) throw new Error('Ambiguous Siemens description');
  const description = nodeText(descriptionValues[0]!); const title = nodeText(headings[0]!);
  const locations = elements(locationFields[0]!, node => node.tag === 'li').map(node => {
    const value = nodeText(node); const split = value.lastIndexOf(' - ');
    if (split <= 0 || split + 3 >= value.length) throw new Error('Ambiguous Siemens location');
    return { location: value.slice(0, split).trim(), country: value.slice(split + 3).trim() };
  });
  if (!locations.length || locations.length > 50 || locations.some(item => !item.location || !item.country || item.location.length > 200 || item.country.length > 100)) throw new Error('Unsupported Siemens locations');
  const unique = [...new Map(locations.map(item => [JSON.stringify(item), item])).values()];
  const location = unique.map(item => item.location).join('; '); const country = [...new Set(unique.map(item => item.country))].join('; ');
  const workMode = new Map<string, Listing['workMode']>([['Office/Site only', 'onsite'], ['Hybrid (Remote/Office)', 'hybrid'], ['Remote only', 'remote']]).get(fields.get('Work mode') ?? '');
  if (!workMode || !title || title.length > 500 || !description || description.length > 30_000 || location.length > 200 || country.length > 100) throw new Error('Unsupported Siemens listing fields');
  // The detail itself is the safe apply landing page. Never follow ApplicationMethods.
  const listing: Listing = { sourceId: source.id, employerJobId: detail[1]!, sourceUrl: publicUrl(page.toString()).toString(), title, description,
    location, country, locations: unique, workMode, applyUrl: page.toString() };
  // Siemens date-only "Posted since" is not an offset-bearing publication timestamp.
  return { listings: [listing], links: [], incomplete: false };
}