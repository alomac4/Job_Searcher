import { assertEmployerPage, publicUrl, type Listing, type Source } from '../../domain/src/index.js';
import { plainText } from './markup.js';

const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
/** Observed employer Next detail data only. Never request the embedded ATS URLs. */
export function parseSpotify(source: Source, url: string, html: string): { listings: Listing[]; links: string[]; incomplete: boolean } {
  const current = new URL(assertEmployerPage(source, url));
  const links = [...new Set([...html.matchAll(/\bdata-info="([a-z0-9]+(?:-[a-z0-9]+)*)"/g)].map(match => `${source.origin}/jobs/${match[1]}`))];
  if (current.pathname.replace(/\/$/, '') === '/jobs') return { listings: [], links, incomplete: !links.length };
  const script = /<script\b[^>]*\bid="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1];
  if (!script) throw new Error('Missing observed employer detail data');
  const props = object(object(object(JSON.parse(script)).props).pageProps);
  const job = object(props.job); const categories = object(job.categories); const content = object(job.content);
  if (props.statusCode !== 200 || job.state !== 'published' || !/^[a-f0-9-]{36}$/.test(text(job.id)) || !Array.isArray(content.lists) || !content.lists.length) throw new Error('Incomplete employer job');
  const title = plainText(text(job.text));
  const sections = content.lists.map(value => { const section = object(value); if (!text(section.text) || !text(section.content)) throw new Error('Incomplete qualifications'); return `${plainText(text(section.text))}\n${plainText(text(section.content))}`; });
  const description = [plainText(text(content.descriptionHtml)), ...sections, plainText(text(content.closingHtml))].filter(Boolean).join('\n\n');
  const country = text(object(categories.locationDetails).country);
  const locationNames = categories.allLocations;
  if (!title || title.length > 500 || !text(content.descriptionHtml) || description.length < 100 || description.length > 30000 || !/^[A-Z]{2}$/.test(country)
    || !Array.isArray(locationNames) || !locationNames.length || locationNames.length > 50 || locationNames.some(place => !text(place) || text(place).length > 200)) throw new Error('Invalid employer content/location');
  // A single country field cannot safely be assigned to multiple distinct cities.
  // Retain the explicitly country-associated primary location, not invented pairs.
  const location = text(categories.location); if (!location || location.length > 200) throw new Error('Ambiguous primary location');
  const listing: Listing = { sourceId: source.id, employerJobId: text(job.id), sourceUrl: current.href, title, description, location, country, workMode: 'unknown',
    locationObservations: [...new Set(locationNames.map(text))],
    applyUrl: publicUrl(text(object(job.urls).apply) || current.href).href,
    publicationObservation: { value: String(job.createdAt ?? 'unknown'), field: 'employer Next job.createdAt; publication semantics unverified', precision: 'unverified' } };
  return { listings: [listing], links: [], incomplete: locationNames.length > 1 };
}