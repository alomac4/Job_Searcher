import { useEffect, useRef, useState } from 'react';
import type { Api } from './Talent';
interface Device { id: string; profileId: string; name: string; state: string; scope: string; fingerprint: string | null; invitationExpiresAt: number; credentialExpiresAt: number | null }
interface Invitation { device: Device; invitation: string; disclosure: string }
export function Devices({ profileId, api }: { profileId: string; api: Api }) {
  const [devices, setDevices] = useState<Device[]>([]); const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [name, setName] = useState(''); const [confirmed, setConfirmed] = useState(false); const [fingerprint, setFingerprint] = useState(''); const [approval, setApproval] = useState(false);
  const [includeInventory, setIncludeInventory] = useState(false);
  const [loaded, setLoaded] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [message, setMessage] = useState('');
  const epoch = useRef(0); const locked = useRef(false); const disclosure = useRef(0);
  useEffect(() => {
    const used = ++epoch.current; let live = true; setLoaded(false); setDevices([]); setInvitation(null); setConfirmed(false); setIncludeInventory(false); setApproval(false); setFingerprint(''); setError(''); setMessage('');
    void api<{ devices: Device[] }>(`/profiles/${profileId}/devices`).then(result => { if (live && used === epoch.current) { setDevices(result.devices); setLoaded(true); } }).catch(() => { if (live && used === epoch.current) setError('Could not load paired-device metadata.'); });
    return () => { live = false; epoch.current++; };
  }, [profileId, api]);
  useEffect(() => {
    if (!invitation) return; const timer = setTimeout(() => setInvitation(null), Math.max(0, invitation.device.invitationExpiresAt - Date.now())); return () => clearTimeout(timer);
  }, [invitation]);
  useEffect(() => { const hide = () => { disclosure.current++; setInvitation(null); setApproval(false); setFingerprint(''); }; const visibility = () => { if (document.visibilityState !== 'visible') hide(); };
    window.addEventListener('pagehide', hide); document.addEventListener('visibilitychange', visibility);
    return () => { window.removeEventListener('pagehide', hide); document.removeEventListener('visibilitychange', visibility); };
  }, []);
  async function refresh(used: number) { const result = await api<{ devices: Device[] }>(`/profiles/${profileId}/devices`); if (used === epoch.current) { setDevices(result.devices); setLoaded(true); } }
  async function act(fn: (used: number) => Promise<void>) { if (locked.current) return; locked.current = true; const used = epoch.current; setBusy(true); setError(''); setMessage('');
    try { await fn(used); } catch (e) { if (used === epoch.current) setError((e as Error).message); }
    finally { locked.current = false; if (used === epoch.current) setBusy(false); }
  }
  return <section className="card" aria-label="Read-only device pairing"><h2>Read-only device pairing</h2>
    <p>Experimental device transport and loopback companion reader, not installed native mobile/desktop apps or device acceptance. The owner dashboard remains loopback-only. A separate HTTPS gateway must be started explicitly on your selected private interface; invitations do not start listeners or open firewall ports.</p>
    <p>Never give a device your owner API token. Reports may reveal search criteria and job interests. Default invitations read only this profile’s verified-publication reports. The separate expanded-scope checkbox also allows public-inventory reports, matching/location reasons and first-observed discoveries. Neither scope allows resumes, contacts, models, schedules, scans or employer actions.</p>
    <p>Transfer the server certificate and entire SHA-256 certificate fingerprint through a trusted separate channel. After the client requests enrollment, compare its entire 64-character device fingerprint with the actual device before approving. Do not approve merely because the displayed device name looks familiar.</p>
    {!loaded && !error && <p role="status">Loading device metadata…</p>}{error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    <button disabled={busy} onClick={() => void act(used => refresh(used))}>Refresh paired devices</button>
    <form onSubmit={event => { event.preventDefault(); if (!loaded || !confirmed || busy) return; setInvitation(null); void act(async used => {
      const visible = disclosure.current; const created = await api<Invitation>(`/profiles/${profileId}/devices`, 'POST', { name, confirmed: true, includeInventory }); if (used !== epoch.current) return;
      if (document.visibilityState === 'visible' && visible === disclosure.current) setInvitation(created); setConfirmed(false); setName(''); await refresh(used);
    }); }}><label>Device invitation name<input value={name} maxLength={80} disabled={busy || !loaded} onChange={event => { setName(event.target.value); setConfirmed(false); }}/></label>
      <label className="check"><input type="checkbox" checked={includeInventory} disabled={busy || !loaded} onChange={event => { setIncludeInventory(event.target.checked); setConfirmed(false); }}/>Also include public-inventory reports, matching/location reasons and first-observed discoveries (new expanded scope; existing devices are not upgraded)</label>
      <label className="check"><input type="checkbox" checked={confirmed} disabled={busy || !loaded} onChange={event => setConfirmed(event.target.checked)}/>I want a five-minute invitation for read-only access to this profile’s reports</label>
      <button disabled={busy || !loaded || !confirmed || !name.trim()}>Create read-only device invitation</button>
    </form>
    {invitation && <section aria-label="One-time device invitation"><h3>One-time invitation</h3><p>{invitation.disclosure}</p><p>Device ID: {invitation.device.id}</p><p>Invitation secret (shown only now): <code className="description">{invitation.invitation}</code></p><p>Expires {new Date(invitation.device.invitationExpiresAt).toLocaleString()}. Hiding this screen discards its display, not the server-side invitation. Revoke it to cancel.</p><button onClick={() => setInvitation(null)}>Hide invitation secret</button></section>}
    <label>Full fingerprint from requesting device<input value={fingerprint} maxLength={64} autoComplete="off" disabled={busy} onChange={event => { setFingerprint(event.target.value); setApproval(false); }}/></label>
    <label className="check"><input type="checkbox" checked={approval} disabled={busy} onChange={event => setApproval(event.target.checked)}/>I compared the entire fingerprint with my device over a trusted separate channel</label>
    <p>Up to 100 most recent records. Expired invitations and expired/revoked credentials grant no access. Approval lasts 30 days; there is no silent refresh. Revocation cannot recall a report already downloaded or a response already dispatched.</p>
    {devices.map(device => <div className="run" key={device.id}><h3>{device.name}</h3><p>Device ID: {device.id}</p><p>Scope: {device.scope}</p><p>{device.state} · invitation expires {new Date(device.invitationExpiresAt).toLocaleString()}{device.credentialExpiresAt && ` · access expires ${new Date(device.credentialExpiresAt).toLocaleString()}`}</p>
      {device.fingerprint && <p className="description">Requested fingerprint: {device.fingerprint}</p>}
      {device.state === 'pending' && <button disabled={busy || !approval || fingerprint !== device.fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint)} onClick={() => void act(async used => {
        await api(`/devices/${device.id}/approve`, 'POST', { fingerprint, confirmed: true }); if (used !== epoch.current) return; setApproval(false); setFingerprint(''); setMessage('Read-only device approved. No owner credential was shared.'); await refresh(used);
      })}>Approve {device.name}</button>}
      {device.state !== 'revoked' && <button disabled={busy} onClick={() => void act(async used => {
        await api(`/devices/${device.id}/revoke`, 'POST', { confirmed: true }); if (used !== epoch.current) return; if (invitation?.device.id === device.id) setInvitation(null); setMessage('Device invitation/access revoked. Already downloaded copies cannot be recalled.'); await refresh(used);
      })}>Revoke {device.name}</button>}
    </div>)}
    <p>Credentials are separate from owner identity and stored hashed server-side. Backups omit pairing authorization; recovery requires new enrollment. The optional Windows vault CLI uses CurrentUser DPAPI with no plaintext fallback; the older developer CLI still uses a private plaintext file and requires explicit new-file import. Native platform clients, other OS credential providers, stronger abuse controls and independent security/device review remain.</p>
  </section>;
}