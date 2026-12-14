# Portable release operations — developer distribution, not a native installer

The diagnostic and packaging commands use the existing Node/TypeScript stack and pinned `fflate` dependency. No framework, remote server, package manager, browser, model or native client is installed by these commands. This is not completion of Android/iOS/macOS/Windows clients, secure remote pairing, application-page embedding or signed distribution.

## Read-only prerequisite diagnostic

```powershell
Set-Location 'C:\Work\Job_Monitor'
node scripts/doctor.mjs
node scripts/doctor.mjs --json
```

`C:\Work\Job_Monitor\scripts\doctor.mjs` checks Node 24, pnpm 10.12.4, selected local dependency/build assets, presence of a regular private configuration file, Docker response, managed container ownership and its exact IPv4 loopback binding. It probes only pnpm version, Docker version and container inspection; it does not install, start/stop containers, read `.env` contents, authenticate to MongoDB, fetch employers, enable schedules or inspect personal resume/contact data. Docker inspection output is parsed locally; raw command output and configuration payloads are never printed. On Windows the pnpm probe uses a fixed literal `cmd.exe` command because pnpm is a command shim; no user/model text is interpolated.

`readyForLocalStartupReview: true` means these limited prerequisites have no failed checks. It does **not** mean the application is healthy, authentication succeeds, the replica set is ready, all dependency versions are validated, Windows ACLs are proven owner-only, or the product is complete. Existing authenticated `/ready` remains the DB readiness check after explicit startup. Missing config/build/runtime/container checks are failures; unimplemented native/delivery acceptance and untested private config contents/ACLs remain visible warnings. An installed release with missing/tampered selected payload is a failure, not a development-tree warning.

The combined launcher now resolves both child entrypoints and child working directories relative to its own installation. Starting it from another current directory no longer changes dashboard/report paths or looks for the wrong compiled entrypoint. Environment loading remains explicit: use the package start command from the installation root so its `.env` is selected. Server and worker still require their original owner configuration; no anonymous or memory fallback is added.

## Create a portable ZIP from verified source and builds

Use an absolute destination that does not already exist. The parent directory must exist. Prefer a destination under the excluded local state directory, not among verified source files.

```powershell
Set-Location 'C:\Work\Job_Monitor'
node scripts/verify.mjs
node scripts/release.mjs create --output 'C:\Work\Job_Monitor\.local\job-monitor-portable.zip'
node scripts/release.mjs inspect --file 'C:\Work\Job_Monitor\.local\job-monitor-portable.zip'
```

The creator requires all eight successful sequential verification records, nonzero/all-passing/no-skipped unit/integration/system counts, matching complete source inventory/revision and hashes for selected compiled/web artifacts captured by that verifier. Added/missing/edited source, changed build payload, missing web assets and links/junctions refuse publication. Limits are 2,000 entries and 64 MiB selected uncompressed payload/archive. Verification does not provide a signed build attestation, reproducible-build proof or OS sandbox against a malicious local account.

The verifier resolves its working directory from its own installation, captures the full public source inventory before testing and compares it after testing. A source addition, deletion or edit during verification refuses successful evidence and packaging; rerun after stabilizing source. Source links are rejected rather than silently omitted. This comparison detects differences at the two capture points, not a malicious edit-and-revert between them or arbitrary concurrent build tampering. Each invocation retains its logs and verification manifest in a new `C:\Work\Job_Monitor\.local\verification-<observed-timestamp>-<pid>\` directory. `C:\Work\Job_Monitor\.local\verification.json` remains the latest-result pointer used by packaging; older per-run evidence and legacy log files are not overwritten. Do not run verifiers concurrently: builds and the synthetic test database are still shared.

The archive contains selected public TypeScript/React sources, public docs, JSON fixtures, locked dependency metadata, Node operation scripts and selected compiled server/worker/packages/web assets. It excludes environment files, local research/DB state, resumes/contacts, owner/backup keys, backup archives, logs, historical evidence, `node_modules`, source maps, Node/MongoDB/browser binaries and native executables. Public project dotfiles are integrity-checked where explicitly allowed, but not shipped. Script/test selection is not a universal embedded-secret scanner: review selected source before distributing. Historical isolated credential/native experiments and their generated artifacts are not a supported portable test environment.

Archive publication uses the existing private no-clobber atomic link/read-back writer. Existing destinations are never overwritten. Inspect checks bounded entry names/sizes/counts, required paths, exact manifest membership and SHA-256 payload hashes without extraction or execution. **Hashes are integrity checks, not publisher authenticity:** an attacker who can replace both ZIP and manifest can recompute them. Distribute the archive digest through a trusted channel; code-signing and installer trust remain unfinished.

## New machine / separate clean directory

1. Obtain the ZIP and digest through a trusted channel. Inspect with a trusted current release tool before extracting; do not merge it over private state or an existing managed database directory.
2. Extract with a trusted ZIP utility into a new directory, or use the verified new-directory installer below from a trusted existing tool installation. Do not run scripts from an untrusted bundle merely to decide whether the bundle is trusted.
3. Install Node 24, pnpm 10.12.4 and Docker Desktop/Linux containers yourself. From the extracted root run `pnpm.cmd install --frozen-lockfile`; dependency installation may require network access and is not performed by packaging.
4. Run `node scripts/release.mjs verify-installed` to confirm selected installed bytes match that local manifest. This is not signature verification. It requires installed dependencies and the included compiled libraries.
5. Run `node scripts/doctor.mjs`. A new machine intentionally fails missing configuration/container prerequisites. For a genuinely new server, run the existing explicit `pnpm.cmd db:setup`; it refuses unknown ownership/name/volume conflicts. Do not copy `.local/database.json` to take over another directory's managed database.
6. For recovery instead of a new identity, follow `C:\Work\Job_Monitor\docs\Backup-recovery.md`, preserve the original owner token and separately stored backup key, keep processes offline and use an empty target. No production/cross-device restore was accepted by this packaging work.
7. Start from the extracted root with `pnpm.cmd start` only after configuration review. Owner server remains IPv4-loopback-only. Do not port-forward it or remove Host/origin/token protections. A separate opt-in experimental read-only TLS/pairing foundation is documented in `C:\Work\Job_Monitor\docs\Device-connection.md`; it is not started by this command and is not native-client or production remote-security acceptance. Historical portable ZIPs predate this foundation and the Applications workspace.

No schedules, research projects, employer scopes, pilots, provider accounts or notification destinations are activated by extraction, diagnostics or package inspection. Installing/starting a server using an existing nonempty database is an explicit operator action and may allow its already configured worker duties; review those settings first.

The five-block device-client continuation includes the protected Windows vault CLI and separate loopback companion sources/builds. Neither starts during extraction or normal combined server startup. They require explicit invocation and operator-supplied private files; vaults, plaintext device credentials, TLS keys, terminal tokens and local evidence remain excluded. Historical ZIPs are unchanged, not resealed with later code. Follow `C:\Work\Job_Monitor\docs\Device-connection.md` for fresh expanded-scope approval, DPAPI account limits and explicit certificate re-trust. This remains unsigned developer distribution, not native/mobile or independent remote-security acceptance.

## Verified new-directory portable installer

`C:\Work\Job_Monitor\scripts\portable-install.mjs` is a trusted-tool extraction operation, **not a signed native installer, updater or fresh-machine bootstrap**. It requires existing Node 24 and the trusted tool's locked dependencies. Obtain the archive and its complete lowercase SHA-256 digest through a trusted separate channel. A manifest/digest read from the same untrusted download does not authenticate its publisher.

```powershell
node C:\Work\Job_Monitor\scripts\portable-install.mjs --help
```

The required argument order is `--archive ABSOLUTE_ZIP --destination ABSOLUTE_NEW_DIRECTORY --sha256 TRUSTED_LOWERCASE_64_HEX --confirm-new-install`. Supply the actual separately compared digest, not a shortened value. All paths must be canonical, absolute local-disk paths. The destination's parent must already exist; the destination itself must **not** exist, even if empty. On Windows use the long canonical account/directory names rather than 8.3 aliases. UNC/device paths, linked/junction parents, unsafe destination names and path normalization aliases are refused. Network-mounted filesystems and local-account adversaries are unsupported, not detected/proven safe.

Before reserving output, the tool bounds/reads the archive, compares the external digest, verifies every manifest/payload hash and supported package metadata, and rejects path traversal, private-state payloads, case-aliased directories, file-directory collisions and unsafe path components. It then reserves a new directory exclusively. Windows permission setup removes inherited permissions and grants the invoking account inheritable access through the existing `whoami`/`icacls` pattern; POSIX creation requests directory mode 0700 and file mode 0600. Permission setup failure has no permissive fallback. These are not independent ACL or non-Windows platform acceptance claims.

Every file is created exclusively, flushed and read back; final installed-payload verification must pass before success is printed. No archive JavaScript/package hook is executed. Nothing reads/copies `.env`, vaults, existing database state, owner tokens or historical evidence. No dependency installation, database initialization, account connection, listener, service, scheduled task, browser, employer request, firewall or registry change occurs. The fixed Windows ACL utility processes are the only child processes. Running from another working directory does not create files there.

Existing destinations are never merged, replaced, removed or used as upgrades. Two competing installs to the same new directory allow at most one reservation. A permission/I/O/read-back failure **leaves the newly reserved partial directory** for manual inspection, with no automatic recursive deletion or retry. Treat partial output as unusable; preserve private state separately and choose a different fresh directory after resolving the failure. Do not run a worker from partial output. This operation is not atomic publication of an entire directory, cannot roll back a power failure, and does not defeat a malicious local account racing filesystem path changes. Path checks do not make subsequent filesystem calls atomic. No uninstall or in-place update is implemented.

After success, follow steps 3–7 above explicitly. Installed bytes are integrity-checked, but dependencies/configuration/container readiness and publisher authenticity are not established. Source/runtime evidence timestamps are retained as observed rather than relabeled to match the supplied environment date.

## Validation scope

`C:\Work\Job_Monitor\tests\unit\release-operations.test.ts` uses synthetic temporary installation trees for source/build integrity, secret-path exclusion, ZIP round-trip/tampering, missing/changed payloads, traversal/link refusal, read-only sanitized diagnostics and out-of-directory launcher behavior. Installer tests add actual new-directory extraction/readback, mandatory digest/consent, malformed package refusal, existing empty/populated/file preservation, competing installation, case/component collisions and actual CLI invocation from another working directory. A real workspace bundle and installed-payload rehearsal are captured after the full verifier. Neither constitutes a native installer, native-device acceptance, production recovery, external delivery or independent security approval.