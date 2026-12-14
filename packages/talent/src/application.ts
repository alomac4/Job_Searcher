// Browser-safe application data contract. No identity, eligibility or work-history inference.
export const APPLICATION_FIELDS = {
  firstName: { label: 'First name', maxLength: 100 },
  lastName: { label: 'Last name', maxLength: 100 },
  email: { label: 'Email', maxLength: 254 },
  phone: { label: 'Phone', maxLength: 40 },
  city: { label: 'City', maxLength: 100 },
  region: { label: 'State or region', maxLength: 100 },
  country: { label: 'Country', maxLength: 100 },
  postalCode: { label: 'Postal code', maxLength: 20 },
  website: { label: 'Website', maxLength: 500 },
  linkedin: { label: 'LinkedIn URL', maxLength: 500 }
} as const;
export type ApplicationField = keyof typeof APPLICATION_FIELDS;
export type ApplicationValues = Partial<Record<ApplicationField, string>>;
export const APPLICATION_FIELD_NAMES = Object.keys(APPLICATION_FIELDS) as ApplicationField[];

export function validateApplicationSelection(input: unknown): ApplicationField[] {
  if (!Array.isArray(input) || !input.length || input.length > APPLICATION_FIELD_NAMES.length || new Set(input).size !== input.length
    || Array.from(input).some(field => typeof field !== 'string' || !Object.hasOwn(APPLICATION_FIELDS, field))) throw new Error('Select distinct supported contact fields.');
  return [...input] as ApplicationField[];
}

export function validateApplicationValues(input: unknown): ApplicationValues {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Use reviewed application contact fields.');
  const values: ApplicationValues = {};
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(APPLICATION_FIELDS, key)) throw new Error('Unsupported application field; sensitive answers are not stored here.');
    const field = key as ApplicationField;
    if (typeof value !== 'string' || value.length > APPLICATION_FIELDS[field].maxLength || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`Invalid ${APPLICATION_FIELDS[field].label}.`);
    const text = value.trim(); if (!text) continue;
    if (field === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw new Error('Use a valid email address.');
    if (field === 'phone' && (!/^[+\d(). -]+$/.test(text) || text.replace(/\D/g, '').length < 7)) throw new Error('Use a reviewed phone number.');
    if (field === 'website' || field === 'linkedin') {
      let url: URL; try { url = new URL(text); } catch { throw new Error('Contact links must be HTTPS URLs without credentials.'); }
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Contact links must be HTTPS URLs without credentials.');
      if (field === 'linkedin' && !['linkedin.com', 'www.linkedin.com'].includes(url.hostname)) throw new Error('Use a linkedin.com profile URL.');
    }
    values[field] = text;
  }
  if (!Object.keys(values).length) throw new Error('Enter at least one reviewed contact field.');
  return values;
}