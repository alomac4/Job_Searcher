// Untrusted documents run only inside a network-none, non-root container.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const MAX_TEXT = 60000;
try {
  let source = ''; for await (const chunk of process.stdin) { source += chunk.toString(); if (source.length > 1340000) throw new Error('Input limit.'); }
  const input = JSON.parse(source); const bytes = Buffer.from(input.data, 'base64'); let text = '';
  if (bytes.length > 1000000) throw new Error('File exceeds 1 MB.');
  if (input.kind === 'pdf') {
    if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error('Not a PDF document.');
    // PDF.js diagnostics must not corrupt the one-message stdout protocol.
    console.log = (...args) => console.error(...args);
    const { getDocument } = await import('/opt/pdfjs/legacy/build/pdf.mjs');
    const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, disableFontFace: true, useWorkerFetch: false, isOffscreenCanvasSupported: false, verbosity: 0 });
    const pdf = await task.promise; if (pdf.numPages > 30) throw new Error('PDF exceeds 30 pages.');
    for (let page = 1; page <= pdf.numPages; page++) {
      const content = await (await pdf.getPage(page)).getTextContent(); text += content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('') + '\n';
      if (text.length > MAX_TEXT) throw new Error('Extracted text exceeds 60,000 characters.');
    }
    await task.destroy();
  } else if (input.kind === 'docx') {
    if (bytes.readUInt32LE(0) !== 0x04034b50) throw new Error('Not a DOCX ZIP document.');
    const { unzipSync } = require('/opt/fflate/lib/node.cjs');
    let entries = 0; let total = 0;
    const files = unzipSync(bytes, { filter: item => {
      if (++entries > 300 || /(?:^|\/)\.\.(?:\/|$)|^[/\\]|\\/.test(item.name) || item.originalSize > 4000000 || (total += item.originalSize) > 8000000) throw new Error('Unsafe or oversized DOCX archive.');
      return item.name === 'word/document.xml';
    } });
    const data = files['word/document.xml']; if (!data || data.length > 4000000) throw new Error('Missing DOCX main document.');
    const xml = Buffer.from(data).toString('utf8'); if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('External entities are not supported.');
    const decode = s => s.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, entity => {
      const basic = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" }; if (basic[entity]) return basic[entity];
      const n = entity.startsWith('&#x') ? parseInt(entity.slice(3), 16) : parseInt(entity.slice(2), 10); return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    });
    text = [...xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<\/w:p>|<w:tab\s*\/>/g)].map(m => m[1] === undefined ? '\n' : decode(m[1])).join(' ');
  } else throw new Error('Unsupported file type.');
  text = text.replace(/\u0000/g, '').trim(); if (text.length > MAX_TEXT) throw new Error('Extracted text exceeds 60,000 characters.');
  if (text.length < 20) throw new Error('No usable text. Scanned PDFs need manual text input; OCR is not enabled.');
  process.stdout.write(JSON.stringify({ text, warning: 'Extraction may lose columns, headers or formatting. Review and correct before saving.' }));
} catch (error) { process.stdout.write(JSON.stringify({ error: /password|encrypt/i.test(String(error)) ? 'Encrypted document unsupported; paste text or upload an unencrypted copy.' : String(error.message ?? 'Document extraction failed').slice(0, 200) })); process.exitCode = 1; }