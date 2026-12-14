/** Connection generation, not token equality, fences late responses. Cancelling
 * a request cannot retract a mutation already accepted by the server. */
export class OwnerApiClient {
  private generation = 0;
  private token = '';
  private pending = new Set<AbortController>();
  connect(token: string) { this.disconnect(); this.token = token; }
  disconnect() { this.generation++; this.token = ''; for (const controller of this.pending) controller.abort(); this.pending.clear(); }
  async request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
    if (!this.token || !url.startsWith('/') || url.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(url)) throw new Error('Connect to the local workspace before requesting data.');
    const used = this.generation; const controller = new AbortController(); this.pending.add(controller);
    try {
      const response = await fetch(`/api/v1${url}`, { method, headers: { Authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: controller.signal, redirect: 'error', cache: 'no-store', credentials: 'omit' });
      const data = await response.json() as T & { error?: string };
      if (used !== this.generation || controller.signal.aborted) throw new Error('Disconnected; response discarded.');
      if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status})`);
      return data;
    } finally { this.pending.delete(controller); }
  }
}