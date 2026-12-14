import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { ConflictError, InputError } from '../../domain/src/index.js';
import type { Store } from './index.js';

export const DEVICE_COLLECTION = 'devicePairings';
export const DEVICE_SCOPE = 'profile-reports-read-v1';
export const DEVICE_EXPANDED_SCOPE = 'profile-all-reports-read-v2';
export const deviceSecret = () => randomBytes(32).toString('base64url');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const deviceFingerprint = (secret: string) => { validateSecret(secret); return hash(`job-monitor-device-v1:${secret}`); };
function validateSecret(secret: unknown): asserts secret is string {
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(secret) || Buffer.from(secret, 'base64url').toString('base64url') !== secret) throw new InputError('Use a generated 32-byte device secret.');
}
export function deviceId(value: unknown): asserts value is string { if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) throw new InputError('Invalid device or profile ID.'); }
interface DeviceRow {
  _id: string; ownerDigest: string; profileId: string; name: string; scope: typeof DEVICE_SCOPE | typeof DEVICE_EXPANDED_SCOPE;
  state: 'invited' | 'pending' | 'approved' | 'revoked'; invitationHash: string; createdAt: number; invitationExpiresAt: number;
  credentialHash?: string; fingerprint?: string; requestedAt?: number; approvedAt?: number; credentialExpiresAt?: number; revokedAt?: number;
}
export interface DeviceMetadata {
  id: string; profileId: string; name: string; scope: string; state: DeviceRow['state']; createdAt: number; invitationExpiresAt: number;
  fingerprint: string | null; credentialExpiresAt: number | null;
}
function metadata(row: DeviceRow): DeviceMetadata { return { id: row._id, profileId: row.profileId, name: row.name, scope: row.scope, state: row.state, createdAt: row.createdAt,
  invitationExpiresAt: row.invitationExpiresAt, fingerprint: row.fingerprint ?? null, credentialExpiresAt: row.credentialExpiresAt ?? null }; }
const credentialHash = (secret: string) => hash(`job-monitor-device-auth-v1:${secret}`);
/** Separate device identity, never an owner API token. Invitation theft can cause
 * denial of enrollment, not automatic approval. The owner compares all 64 hex
 * fingerprint characters with the requesting device out of band. */
export class DevicePairings {
  readonly rows;
  private readonly ownerDigest;
  constructor(private readonly store: Store, ownerToken: string, private readonly clock = () => Date.now()) {
    if (ownerToken.length < 32) throw new InputError('Owner identity required.');
    this.ownerDigest = hash(`job-monitor-device-owner-v1:${ownerToken}`); this.rows = store.db.collection<DeviceRow>(DEVICE_COLLECTION);
  }
  async list(profileId: string) {
    deviceId(profileId); await this.store.profile(profileId);
    const rows = await this.rows.find({ profileId, ownerDigest: this.ownerDigest }).sort({ createdAt: -1 }).limit(100).toArray();
    return { devices: rows.map(metadata), limit: 100, label: 'Most recent device invitations. Expired/revoked records do not authorize access.' };
  }
  async invite(profileId: string, name: string, confirmed: boolean, includeInventory = false) {
    deviceId(profileId); await this.store.profile(profileId);
    if (confirmed !== true || typeof includeInventory !== 'boolean' || typeof name !== 'string' || !name.trim() || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) throw new InputError('Confirm a named read-only device invitation.');
    const now = this.clock();
    if (await this.rows.countDocuments({ ownerDigest: this.ownerDigest, state: { $in: ['invited', 'pending'] }, invitationExpiresAt: { $gt: now } }, { limit: 20 }) >= 20) throw new ConflictError('Too many pending invitations. Revoke unused invitations first.');
    const invitation = deviceSecret(); const row: DeviceRow = { _id: randomUUID(), profileId, name: name.trim(), scope: includeInventory ? DEVICE_EXPANDED_SCOPE : DEVICE_SCOPE, ownerDigest: this.ownerDigest,
      state: 'invited', invitationHash: hash(`job-monitor-invite-v1:${invitation}`), createdAt: now, invitationExpiresAt: now + 300000 };
    await this.rows.insertOne(row); return { device: metadata(row), invitation, disclosure: `Invitation expires in five minutes. Enrollment still requires exact device-fingerprint approval on this PC. ${includeInventory ? 'Includes public-inventory reports, match/location reasons and first-observed discoveries.' : 'Verified-publication reports only.'} Reports may contain personal search criteria. No resume/contact/model/control access.` };
  }
  async enroll(id: string, invitation: string, secret: string) {
    deviceId(id); validateSecret(invitation); validateSecret(secret); const now = this.clock();
    const row = await this.rows.findOneAndUpdate({ _id: id, ownerDigest: this.ownerDigest, state: 'invited', invitationExpiresAt: { $gt: now }, invitationHash: hash(`job-monitor-invite-v1:${invitation}`) },
      { $set: { state: 'pending', credentialHash: credentialHash(secret), fingerprint: deviceFingerprint(secret), requestedAt: now }, $unset: { invitationHash: '' } }, { returnDocument: 'after' });
    if (!row) throw new ConflictError('Invitation invalid, consumed or expired. Ask the owner for a new invitation; no automatic retry.');
    return { id: row._id, fingerprint: row.fingerprint!, state: 'pending' as const, scope: row.scope, expiresAt: row.invitationExpiresAt };
  }
  async approve(id: string, fingerprint: string, confirmed: boolean) {
    deviceId(id);
    if (confirmed !== true || typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) throw new InputError('Compare and enter the entire device fingerprint before approving read-only access.');
    const now = this.clock();
    const row = await this.rows.findOneAndUpdate({ _id: id, ownerDigest: this.ownerDigest, state: 'pending', fingerprint, invitationExpiresAt: { $gt: now } },
      { $set: { state: 'approved', approvedAt: now, credentialExpiresAt: now + 30 * 86400000 } }, { returnDocument: 'after' });
    if (!row) throw new ConflictError('Pending device changed, expired or fingerprint mismatched. No access approved.');
    return metadata(row);
  }
  async revoke(id: string, confirmed: boolean) {
    deviceId(id); if (confirmed !== true) throw new InputError('Confirm device revocation.');
    const row = await this.rows.findOneAndUpdate({ _id: id, ownerDigest: this.ownerDigest }, { $set: { state: 'revoked', revokedAt: this.clock() }, $unset: { credentialHash: '', invitationHash: '' } }, { returnDocument: 'after' });
    if (!row) throw new ConflictError('Device not found for this owner.'); return metadata(row);
  }
  async authenticate(id: string, secret: string) {
    deviceId(id); validateSecret(secret);
    const row = await this.rows.findOne({ _id: id, ownerDigest: this.ownerDigest, state: 'approved', credentialExpiresAt: { $gt: this.clock() } });
    const expected = row?.credentialHash ?? '0'.repeat(64); const supplied = credentialHash(secret);
    if (!/^[a-f0-9]{64}$/.test(expected) || !timingSafeEqual(Buffer.from(expected), Buffer.from(supplied)) || !row || ![DEVICE_SCOPE, DEVICE_EXPANDED_SCOPE].includes(row.scope)) throw new InputError('Device authentication refused.');
    await this.store.profile(row.profileId); return { id: row._id, profileId: row.profileId, scope: row.scope, expiresAt: row.credentialExpiresAt! };
  }
}