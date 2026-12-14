/** Auth stays in caller memory/headers, never a URL or DOM attribute. A bounded
 * download is not a delivery receipt; a failure never publishes a partial file. */
export async function downloadReport(family: 'legacy' | 'inventory' | 'collected' | 'observed', id: string, token: string, signal: AbortSignal, current: () => boolean) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id) || !['legacy', 'inventory', 'collected', 'observed'].includes(family) || signal.aborted || !current()) throw new Error('Report download scope changed.');
  const controller = new AbortController(); const abort = () => controller.abort(); signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 60_000);
  try {
    const endpoint = family === 'observed' ? `profiles/${id}/observation-history/export` : `${family === 'legacy' ? 'reports' : family === 'inventory' ? 'inventory-reports' : 'inventory'}/${id}/export`;
    const response = await fetch(`/api/v1/${endpoint}`, {
      headers: { Authorization: `Bearer ${token}` }, credentials: 'omit', cache: 'no-store', signal: controller.signal, redirect: 'error'
    });
    if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('application/x-ndjson')) {
      await response.body?.cancel().catch(() => {}); throw new Error('Report export failed. No partial download was saved.');
    }
    const reader = response.body.getReader(); const chunks: Uint8Array<ArrayBuffer>[] = []; let bytes = 0;
    try {
      for (;;) {
        const next = await reader.read(); if (controller.signal.aborted || !current()) throw new Error('Report download cancelled because the workspace changed.');
        if (next.done) break;
        bytes += next.value.byteLength;
        if (bytes > 64 * 1024 * 1024) throw new Error('Browser download exceeds 64 MiB. Use a trusted authenticated streaming client; no partial file was saved.');
        chunks.push(new Uint8Array(next.value));
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    if (controller.signal.aborted || !current()) throw new Error('Report download scope changed.');
    const url = URL.createObjectURL(new Blob(chunks, { type: 'application/x-ndjson' })); const anchor = document.createElement('a');
    try { anchor.href = url; anchor.download = `${family === 'observed' ? 'observed-jobs' : family === 'collected' ? 'collected-inventory' : `${family}-report`}-${id}.jsonl`; anchor.click(); }
    finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
}
export type ReportDownload = (family: 'legacy' | 'inventory' | 'collected' | 'observed', id: string, signal: AbortSignal) => Promise<void>;