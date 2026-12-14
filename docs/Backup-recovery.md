# Encrypted offline backup and recovery

Implementation: `C:\Work\Job_Monitor\packages\storage\src\backup.ts`, `C:\Work\Job_Monitor\packages\storage\src\backup-files.ts`, and `C:\Work\Job_Monitor\scripts\backup.mjs`.

This is a bounded local recovery utility, not an installer, remote backup service, scheduled backup, native client or platform acceptance claim. No production restore is performed during implementation or verification.

## Before backing up

If using the optional device gateway, stop it too. Device pairing authorization is explicitly excluded from archives without changing backup-v1 inventory. Restore refuses existing `devicePairings` records even when revoked/expired; a recovered empty server requires new enrollment/approval. See `C:\Work\Job_Monitor\docs\Device-connection.md`. No existing pairing records are silently deleted or re-enabled.

Stop any loopback companion readers as well. Client-side Windows DPAPI vaults, old plaintext device files and TLS/private trust material are local files, not part of database backup-v1. Copying a protected vault to another account/machine is not supported recovery; a new enrollment is required after restored server authorization is omitted. Offline certificate re-trust preserves identity and source files; it cannot restore revoked/expired or missing server approval. No vault or plaintext credential is added to release archives.

1. Stop the Job Monitor server and worker. Offline confirmation is an operator assertion, not automatic process fencing. Do not allow other writers or create/drop collections during backup/recovery.
2. Retain the **original owner token** separately. Resume/contact ciphertext is still profile-bound and owner-token-bound inside the backup; the outer backup key does not replace that token. Owner-token rotation is not implemented.
3. Choose an existing private local directory for a random 32-byte backup key and a different directory/file for encrypted archives. Use absolute paths. Do not put keys, tokens or archives in source control, logs or shared/synced folders.
4. Build using `pnpm.cmd build` from `C:\Work\Job_Monitor`.

Run `node C:\Work\Job_Monitor\scripts\backup.mjs --help` for exact options. The CLI changes its working directory to the project root; its built module imports resolve relative to the script. `.env` is loaded by Node before script execution, so run environment-file commands from the project root.

```powershell
Set-Location 'C:\Work\Job_Monitor'
node --env-file=.env scripts/backup.mjs keygen --key 'C:\PrivateKeys\job-monitor.key'
node --env-file=.env scripts/backup.mjs create --key 'C:\PrivateKeys\job-monitor.key' --file 'C:\PrivateBackups\job-monitor-2026-10-28.jmb' --confirm-offline
node scripts/backup.mjs inspect --key 'C:\PrivateKeys\job-monitor.key' --file 'C:\PrivateBackups\job-monitor-2026-10-28.jmb'
```

The example paths/directories must be chosen/created by the owner. No destination is installed automatically. Existing key/archive files are never replaced. Reusing a key across separately nonce-randomized archives is supported; keep that key away from the archives. Losing it prevents archive recovery. Losing the original owner token prevents recovery of encrypted personal data.

## Archive and failure behavior

- AES-256-GCM with random 12-byte nonces, authenticated format/header and a fixed 16-byte tag. Inspection authenticates the whole archive before returning collection counts, creation time and ciphertext SHA-256; never record contents or token/key bytes.
- Canonical MongoDB Extended JSON preserves BSON dates, object IDs, binary and numeric types. All supported collections use one snapshot session. Snapshot expiry, unknown collections, unsupported schema, duplicate IDs, malformed records or limit failures abort instead of publishing a partial archive.
- Current limits: 128 MiB canonical plaintext, 200,000 records, two-minute snapshot collection budget, and a 45-second restore insertion deadline before commit. The process buffers plaintext, decoded objects and ciphertext in memory. This is not a streaming large-dataset backup; do not claim that the existing 87,052-candidate production dataset has passed restore acceptance. Use separately reviewed database-native offline procedures if these limits are exceeded.
- Private temporary files are created exclusively, restricted to the current account (Windows ACL) or mode 0600 (POSIX), written/fsynced/read-back-checked, then atomically published through a no-clobber hard link. A supporting local filesystem is required. Failures clean the temporary file; ACL failure does not fall back to world-readable output. This is not secure deletion or a guarantee against a local administrator, malware or memory/swap capture. POSIX/device acceptance remains unperformed.
- The archive contains data, not `.env`, owner/backup keys, MongoDB binaries/configuration, application builds, indexes, browser cookies, model installations, local delivery JSONL or historical `.local` evidence. Preserve those separately where appropriate. Built-in indexes are re-established when services initialize; custom index definitions are outside this format.

## Restore to an empty offline database

Keep the server and worker stopped. Inspect the archive first. Set `JOB_MONITOR_TOKEN` to the original token and `MONGO_URI` to the approved local replica set. Restore refuses any records in the supported target collections and never performs destructive clearing.

```powershell
Set-Location 'C:\Work\Job_Monitor'
node --env-file=.env scripts/backup.mjs restore --key 'C:\PrivateKeys\job-monitor.key' --file 'C:\PrivateBackups\job-monitor-2026-10-28.jmb' --target job_monitor --confirm-empty-offline-target
```

**Do not execute this on the current production database merely to test recovery.** Automated regressions use only `job_monitor_tests` and `TEST_MONGO_URI`, sequentially with all other database suites. The target database names are limited to `job_monitor` and `job_monitor_tests`. The CLI validates archive authentication before connecting; `Store.connect` can create normal index metadata, but document insertion is one majority-committed transaction. An insertion failure aborts all restored documents. An ambiguous commit response must be resolved by inspecting the target; do not clear/retry automatically.

Recovery deliberately does not resume consequential work:

- Profile schedules are disabled and next-run timestamps cleared; active legacy runs become cancelled and leases are cleared.
- Inventory/research projects are paused unless cancelled. Authorizations, request counters, request keys, progress, pilot locks and already-consumed budgets are preserved, not renewed.
- Interrupted pilots become failed, never automatically replayed. Unsent legacy notification intents become failed; sent history remains.
- Inventory report content and deduplication survive. Stale file-ready metadata/browser receipts are cleared because files are not restored. A later worker can regenerate local JSONL only; that is not proof of email/mobile delivery.
- Resume/contact encryption contexts, revisions and resume history survive unchanged. Both backup creation and restoration verify that the supplied token can decrypt every saved resume, retained resume revision and contact profile; unreadable personal data is not silently relabeled with a different token. Review the restored records before any explicit schedule/source/pilot reauthorization.

## Acceptance evidence

`C:\Work\Job_Monitor\tests\unit\backup.test.ts` covers authenticated/tampered archives, unsupported schemas, record IDs and private no-clobber files. `C:\Work\Job_Monitor\tests\integration\backup.test.ts` rehearses encrypted personal data/history restoration, reports/deduplication, BSON fidelity, inert work state, unknown collection/unreadable-token refusal, a consistent snapshot across later writes, complete rollback after an injected insertion failure, and the actual keygen/create/inspect/restore CLI against the synthetic test database. This is synthetic real-replica-set acceptance, not production-scale, cross-device, disaster recovery or independent security approval.

`C:\Work\Job_Monitor\tests\integration\recovery-dashboard.test.ts` continues recovery through a fresh database connection, worker tick and actual Chromium dashboard: encrypted resume/contact revisions survive, schedules and interrupted work remain inert, inventory JSONL is regenerated locally without restoring a stale browser receipt, and an old legacy retry approval is rejected before a newly reviewed retry can run. The recovered browser traverses report pages, downloads every reported job and requires fresh selected-field consent before displaying an email. Employer transport hooks fail on any attempted request; browser traffic is restricted to the synthetic loopback server. This does not restore production or prove external delivery/native-device acceptance.