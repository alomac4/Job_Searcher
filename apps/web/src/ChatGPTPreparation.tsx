import { useEffect, useState } from 'react';
import type { chatgptPreparation } from '../../../packages/talent/src/chatgpt-preparation';
import type { Api } from './Talent';
export function ChatGPTPreparation({ api }: { api: Api }) {
  const [data, setData] = useState<ReturnType<typeof chatgptPreparation> | null>(null); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { setData(null); setError(''); }, [api]);
  return <section aria-label="ChatGPT connector preparation"><h3>ChatGPT subscription preparation</h3><p>Personal noncommercial local use only. Preparation does not sign in, register this app, accept a license, inspect other apps’ credentials, contact OpenAI, or authorize any personal-data transmission.</p>
    <button disabled={busy} onClick={() => { setBusy(true); setError(''); void api<ReturnType<typeof chatgptPreparation>>('/providers/chatgpt/preparation').then(setData).catch(e => setError(e.message)).finally(() => setBusy(false)); }}>Review local ChatGPT connection preparation</button>
    {error && <p role="alert">{error}</p>}
    {data && <><p role="status">{data.status} · app: {data.appName}. Account not connected; sign-in and inference disabled.</p><p>{data.registration}</p><p>Credential provider design: {data.credentialProvider}. Not validated with a live SDK/account. Remaining subscription allowance and reset time: unknown.</p>
      <h4>Pinned SDK source review — not integration</h4><p>Revision: {data.sdkReview.revision}. Status: {data.sdkReview.status}. Acquired with permission for isolated synthetic testing; not installed in the application. License suitability is not legally determined.</p><p>Credential storage: {data.sdkReview.credentialStorage}. Host-ID transmission remains disabled.</p>
      <h4>Required before sign-in</h4><ol>{data.blockers.map(b => <li key={b}>{b}</li>)}</ol>
      <h4>Future permissions — not yet granted</h4><p>{data.requestedScopesForFutureSignIn.join(', ')}</p>{data.futureDisclosures.map(d => <p key={d}>{d}</p>)}
      {data.boundaries.map(b => <p key={b}>{b}</p>)}
      <p>Official reference URLs below are inert text, not automatically visited:</p>{data.references.map(url => <p key={url}>{url}</p>)}
      <button disabled>Continue with ChatGPT — separate sign-in approval required</button><button disabled>Verify with synthetic subscription request — not authorized</button>
    </>}
  </section>;
}