import type { ApplicationField, ApplicationValues } from './application.js';

export interface AutofillCandidate { id: string; field: ApplicationField; label: string; evidence: string }
export interface AutofillScan { pageId: string; url: string; candidates: AutofillCandidate[]; unsupported: number }
export interface AutofillSelection { id: string; field: ApplicationField }
export interface AutofillReview { reviewId: string; pageId: string; url: string; fields: { id: string; field: ApplicationField; label: string; value: string }[] }

/** Browser-only page agent for a future trusted embedded-browser host. No
 * transport, persistence, owner token, navigation, clicking or submission.
 * Keep runtime dependencies inside this function so the same source can be
 * evaluated in an isolated browser world and exercised against real DOM fixtures.
 * The host must keep consent UI outside employer-controlled page content. */
export function createContactAutofillPage(document: Document) {
  const view = document.defaultView;
  if (!view || view.top !== view.self || document !== view.document) throw new Error('Autofill requires the current top-level document.');
  const window = view;
  const fields: Record<ApplicationField, { max: number; tokens: string[]; labels: string[] }> = {
    firstName: { max: 100, tokens: ['given-name'], labels: ['first name', 'given name'] },
    lastName: { max: 100, tokens: ['family-name'], labels: ['last name', 'family name', 'surname'] },
    email: { max: 254, tokens: ['email'], labels: ['email', 'email address'] },
    phone: { max: 40, tokens: ['tel'], labels: ['phone', 'phone number', 'telephone', 'telephone number'] },
    city: { max: 100, tokens: ['address-level2'], labels: ['city', 'town', 'city or town'] },
    region: { max: 100, tokens: ['address-level1'], labels: ['state', 'province', 'state or region'] },
    country: { max: 100, tokens: ['country-name'], labels: ['country'] },
    postalCode: { max: 20, tokens: ['postal-code'], labels: ['postal code', 'zip code'] },
    website: { max: 500, tokens: ['url'], labels: ['website', 'personal website', 'portfolio url'] },
    linkedin: { max: 500, tokens: [], labels: ['linkedin', 'linkedin url', 'linkedin profile'] }
  };
  type Control = HTMLInputElement | HTMLSelectElement;
  interface Entry { id: string; field: ApplicationField; node: Control; signature: string; label: string; evidence: string }
  let generation = ''; let url = ''; let entries: Entry[] = []; let pending: { result: AutofillReview; selected: Entry[] } | null = null;
  let used = false; let disposed = false;
  const normal = (value: string) => value.toLowerCase().replace(/[_*-]/g, ' ').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  const invalidate = () => { generation = ''; entries = []; pending = null; used = true; };
  const changed = () => { invalidate(); };
  const observer = new window.MutationObserver(changed);
  observer.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
  window.addEventListener('pagehide', changed); window.addEventListener('popstate', changed); window.addEventListener('hashchange', changed);
  function currentUrl() {
    const target = new URL(document.URL);
    if (disposed || document !== window.document || window.top !== window.self || target.protocol !== 'https:' || target.username || target.password) throw new Error('Use an explicitly reviewed top-level HTTPS application page.');
    return target.href;
  }
  function eligible(node: Control) {
    if (!node.isConnected || node.ownerDocument !== document || node.disabled || node.matches(':disabled') || node.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"]') || !node.form) return false;
    if (node.form.querySelector('input[type="password"],input[autocomplete~="username" i],input[autocomplete~="current-password" i],input[autocomplete~="new-password" i]')) return false;
    for (let ancestor: Element | null = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const ancestorStyle = window.getComputedStyle(ancestor);
      if (Number(ancestorStyle.opacity) === 0 || ancestorStyle.visibility !== 'visible' || ancestorStyle.display === 'none') return false;
    }
    const style = window.getComputedStyle(node); const rect = node.getBoundingClientRect();
    if (style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) === 0 || rect.width < 2 || rect.height < 2 || !node.getClientRects().length) return false;
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight || document.elementFromPoint(x, y) !== node) return false;
    const formTarget = new URL(node.form.action || document.URL, document.URL);
    if (formTarget.origin !== new URL(document.URL).origin || formTarget.protocol !== 'https:' || node.form.target && !['_self', ''].includes(node.form.target)) return false;
    if (node.localName === 'input') { const input = node as HTMLInputElement; if (input.readOnly || !['text', 'email', 'tel', 'url'].includes(input.type) || input.list) return false; }
    if (node.localName === 'select' && (node as HTMLSelectElement).multiple) return false;
    return node.value.trim() === '';
  }
  function describe(node: Control) {
    const labels = [...(node.labels ?? [])].map(label => label.textContent?.trim() ?? '').filter(Boolean);
    const aria = node.getAttribute('aria-label')?.trim(); if (aria) labels.push(aria);
    const identity = [node.name, node.id].filter(Boolean);
    const all = [...labels, ...identity].map(normal).filter(Boolean);
    // Sensitive/eligibility/authentication context wins over autocomplete hints.
    const context = normal([...all, node.closest('fieldset')?.querySelector('legend')?.textContent ?? ''].join(' '));
    if (/password|username|login|sign in|social security|government|passport|national id|birth|gender|race|ethnic|disab|veteran|work author|sponsor|citizen|signature|consent|salary|compensation|employer|emergency|reference/.test(context)) return null;
    // Read the raw attribute: browsers may normalize invalid combinations to an
    // empty property, hiding a conflicting username/sensitive autocomplete hint.
    const tokens = (node.getAttribute('autocomplete') ?? '').toLowerCase().trim().split(/\s+/).filter(Boolean);
    const hits = new Set<ApplicationField>(); const evidence: string[] = [];
    for (const field of Object.keys(fields) as ApplicationField[]) {
      if (tokens.some(token => fields[field].tokens.includes(token))) { hits.add(field); evidence.push('explicit-autocomplete'); }
      if (all.some(label => fields[field].labels.includes(label))) { hits.add(field); evidence.push('exact-contact-label'); }
    }
    if (hits.size !== 1) return null;
    const field = [...hits][0]!;
    if (tokens.some(token => !['on', 'off', 'shipping', 'billing', 'home', 'work', 'mobile', ...Object.values(fields).flatMap(value => value.tokens)].includes(token) && !token.startsWith('section-'))) return null;
    if (node.localName === 'input') {
      const type = (node as HTMLInputElement).type;
      if (type === 'email' && field !== 'email' || type === 'tel' && field !== 'phone' || type === 'url' && !['website', 'linkedin'].includes(field)) return null;
    }
    const label = (labels[0] || node.name || node.id || field).slice(0, 200);
    const formMarkup = node.form?.outerHTML ?? '';
    if (formMarkup.length > 256000 || labels.some(label => label.length > 2000)) return null;
    const signature = JSON.stringify([node.outerHTML, formMarkup, labels]);
    return { field, label, evidence: [...new Set(evidence)].join('+'), signature };
  }
  function scan(): AutofillScan {
    invalidate(); observer.takeRecords(); url = currentUrl(); generation = window.crypto.randomUUID(); used = false;
    const nodes = [...document.querySelectorAll<Control>('input,select')];
    if (nodes.length > 200) { invalidate(); throw new Error('Page exceeds the bounded contact-field scan limit.'); }
    for (const node of nodes) {
      if (!eligible(node)) continue; const description = describe(node); if (!description) continue;
      entries.push({ ...description, node, id: window.crypto.randomUUID() });
    }
    // Multiple equally plausible targets (including repeated email/confirmation
    // controls) require future explicit site support; do not guess between them.
    const counts = new Map<ApplicationField, number>(); for (const entry of entries) counts.set(entry.field, (counts.get(entry.field) ?? 0) + 1);
    entries = entries.filter(entry => counts.get(entry.field) === 1);
    return { pageId: generation, url, candidates: entries.map(({ id, field, label, evidence }) => ({ id, field, label, evidence })), unsupported: nodes.length - entries.length };
  }
  function assertFresh(pageId: string) {
    if (observer.takeRecords().length) invalidate();
    if (used || !generation || pageId !== generation || url !== currentUrl()) throw new Error('Page consent is stale. Scan and review this page again.');
  }
  function assertEntry(entry: Entry, value: string) {
    const description = describe(entry.node);
    if (!eligible(entry.node) || !description || description.field !== entry.field || description.signature !== entry.signature) throw new Error('Application fields changed. Scan and review this page again.');
    if (entry.node.localName === 'input') {
      const input = entry.node as HTMLInputElement;
      if (input.maxLength >= 0 && value.length > input.maxLength) throw new Error('Contact value exceeds the page field limit.');
      if (input.pattern) throw new Error('Pattern-constrained inputs need explicit site support.');
    } else {
      const matches = [...(entry.node as HTMLSelectElement).options].filter(option => !option.disabled && !option.parentElement?.matches('optgroup:disabled') && (option.value === value || option.textContent?.trim() === value));
      if (matches.length !== 1 || !matches[0]!.value) throw new Error('Contact value has no unique supported selection.');
    }
  }
  function review(pageId: string, selections: AutofillSelection[], values: ApplicationValues): AutofillReview {
    pending = null; assertFresh(pageId);
    if (!Array.isArray(selections) || !selections.length || selections.length > 10 || !values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Choose reviewed contact fields for this page.');
    const selected: Entry[] = []; const ids = new Set<string>(); const reviewFields: AutofillReview['fields'] = [];
    for (const choice of selections) {
      const entry = entries.find(entry => entry.id === choice.id && entry.field === choice.field);
      if (!entry || ids.has(choice.id)) throw new Error('Unknown or repeated page field.'); ids.add(choice.id);
      const value = values[entry.field];
      if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > fields[entry.field].max || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('Use only reviewed contact values.');
      if (entry.field === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new Error('Invalid contact email.');
      if (entry.field === 'phone' && (!/^[+\d(). -]+$/.test(value) || value.replace(/\D/g, '').length < 7)) throw new Error('Invalid contact phone.');
      if (['website', 'linkedin'].includes(entry.field)) { const link = new URL(value); if (link.protocol !== 'https:' || link.username || link.password || entry.field === 'linkedin' && !['linkedin.com', 'www.linkedin.com'].includes(link.hostname)) throw new Error('Invalid contact link.'); }
      assertEntry(entry, value); selected.push(entry); reviewFields.push({ id: entry.id, field: entry.field, label: entry.label, value });
    }
    const result: AutofillReview = { reviewId: window.crypto.randomUUID(), pageId: generation, url, fields: reviewFields };
    pending = { result: structuredClone(result), selected }; return result;
  }
  function fill(reviewId: string, confirmed: boolean) {
    if (confirmed !== true || !pending || pending.result.reviewId !== reviewId) throw new Error('Explicit confirmation of the current page/contact review is required.');
    const approved = pending; assertFresh(approved.result.pageId); pending = null; used = true;
    // Preflight every field before any writes. Filling is not atomic: employer
    // listeners may react immediately. Never imply that no data leaves a page.
    for (let index = 0; index < approved.selected.length; index++) assertEntry(approved.selected[index]!, approved.result.fields[index]!.value);
    let filled = 0;
    try {
      for (let index = 0; index < approved.selected.length; index++) {
        if (currentUrl() !== approved.result.url) throw new Error('Application navigated during fill.');
        const entry = approved.selected[index]!; const value = approved.result.fields[index]!.value;
        assertEntry(entry, value); const node = entry.node;
        const prototype = node.localName === 'input' ? window.HTMLInputElement.prototype : window.HTMLSelectElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set; if (!setter) throw new Error('Unsupported page control.');
        const selectedValue = node.localName === 'select' ? [...(node as HTMLSelectElement).options].find(option => !option.disabled && (option.value === value || option.textContent?.trim() === value))!.value : value;
        setter.call(node, selectedValue); filled++;
        node.dispatchEvent(new window.Event('input', { bubbles: true }));
        // Do not emit a second event on a replaced/navigation-stale control.
        if (!node.isConnected || currentUrl() !== approved.result.url || observer.takeRecords().length) throw new Error('Page changed while filling.');
        node.dispatchEvent(new window.Event('change', { bubbles: true }));
        if (!node.isConnected || currentUrl() !== approved.result.url || observer.takeRecords().length) throw new Error('Page changed while filling.');
        if (node.value !== selectedValue) throw new Error('Page rejected or changed the contact value.');
      }
      return { filled, submitted: false as const, needsNewPageReview: true as const };
    } catch { throw new Error(`Page changed or rejected filling after ${filled} contact field(s). Inspect the page; no submission was performed by this agent.`); }
    finally { entries = []; }
  }
  function state() {
    if (observer.takeRecords().length) invalidate();
    return { pageId: generation, url: currentUrl() };
  }
  return { scan, state, review, fill, invalidate, dispose() { disposed = true; invalidate(); observer.disconnect(); window.removeEventListener('pagehide', changed); window.removeEventListener('popstate', changed); window.removeEventListener('hashchange', changed); } };
}