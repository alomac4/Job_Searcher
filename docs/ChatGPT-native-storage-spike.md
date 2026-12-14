# Synthetic native Windows storage spike — checkpoint 061

**Historical checkpoint-061 record.** Current checkpoint-062 changes and output paths are documented in `C:\Work\Job_Monitor\docs\M4-M5-checkpoint-062.md`. The build/test scripts now target `C:\Work\Job_Monitor\.local\checkpoint-062`. The formerly accepted ancestor junction is now refused in experimental tests; remaining production/security limitations still apply. Do not reseal or overwrite checkpoint-061 artifacts with the changed source.

**Developer-only experiment, not a production transaction store or security acceptance.** User explicitly authorized a local synthetic-only spike using existing build tools after checkpoint 060, with no downloads, SDK patches or live integration. The app still imports neither this program nor the SDK. No account, provider endpoint, personal data, employer dispatch or Search deployment is involved.

## Build/provenance scope

- Original source: `C:\Work\Job_Monitor\scripts\native-storage-spike\probe.cpp`.
- Build script: `C:\Work\Job_Monitor\scripts\native-storage-spike\build.cmd`.
- Tests: `C:\Work\Job_Monitor\scripts\native-storage-spike\probe.test.mjs`.
- Existing MSVC `14.44.35207` compiler reports file version `19.44.35228.0`; Windows SDK include inventory contains `10.0.26100.0`. Machine OS reports build `26200`. These are local inventory observations, not a supported-version matrix.
- Compiler/linker hashes, local Authenticode results and output/source hashes are recorded in `C:\Work\Job_Monitor\.local\checkpoint-061\provenance.json`. Local source/executable are unsigned; no signing, installer or redistribution approval implied. Static C++ runtime linkage is used; runtime distribution/licensing review is still required before shipping anything.
- Existing installed toolchain only; no package manager, code/library downloads, dependency additions or acquired-SDK changes. Build uses warnings-as-errors, SDL checks, CFG, NX/DYNAMICBASE and static runtime. Those flags do not prove secure code or a reproducible build. Local libraries are advapi32/crypt32 and the installed toolchain defaults.

Run the absolute build script from the repository; then, from `C:\Work\Job_Monitor`, run `node --import ./scripts/chatgpt-isolated-network-guard.mjs --test --test-reporter=tap scripts/native-storage-spike/probe.test.mjs`. Build output stays under `C:\Work\Job_Monitor\.local\checkpoint-061`. Do not point the executable at real credential storage. The filename prefix restriction is an accident guard, not a sandbox or proof of fixture ownership.

## What the spike actually does

The harness creates a fresh temp parent; the program creates a protected owner-only synthetic store directory and files with descriptors supplied at creation. It obtains the process-token SID and refuses thread impersonation. It validates owner, protected DACL with a single explicit owner full-control ACE, reparse state, file link count, object type and NTFS filesystem. The root handle omits delete sharing; a deterministic attempted root rename fails while held.

Single-component child opens use `NtCreateFile` relative to that pinned directory handle with `OBJ_DONT_REPARSE`. Reads, lock objects, pending ciphertext and disconnect fence all pass handle-based descriptor/link checks. The persistent lock is held with exclusive sharing and never unlinked as a lock-release mechanism. Another process fails closed rather than waiting/retrying. Tests kill the lock holder and show a fresh process can subsequently acquire it.

Synthetic state is one of two fixed strings, encrypted with real CurrentUser DPAPI. There are no tokens. The spike writes/flushed encrypted successor bytes to an exclusively created pending file and performs `NtSetInformationFile(FileRenameInformation)` with the pinned destination directory. It flushes/validates the source handle and checks the destination identity through a metadata-only relative handle. It never falls back to path-based rename. A failed/uncertain replacement reports recovery required; an uncommitted pending file blocks fresh reads before decrypting. There is **no implemented journal recovery**; preserved pending evidence is deliberately left blocked.

Disconnect creates/flushed a separate immutable fence before acquiring the credential lock or incrementing a mock-revoke counter. Lock contention fails closed while retaining the fence; no wait/retry is implemented. A pending rotation suppresses that mock action. Injected failure after fence flush or after mock remote success leaves original synthetic state bytes intact, but fresh-process read/commit refuses before decrypt. The fence is never cleared or represented as remote revocation. Even the probe's normal disconnect leaves encrypted state bytes present; no complete credential deletion lifecycle is implemented.

The Node preload denies Node sockets/fetch; **it is not an OS network sandbox for a native child**. The C++ source has no networking API/provider logic and outputs only fixed diagnostics/counters. Do not characterize the native executable as OS-network-denied.

## Tested and untested boundaries

The separate native probe log is authoritative for counts. Tests cover DPAPI round-trip/corruption, bounded file reads, descriptor refusal for Everyone grants on root/state/lock/fence, hardlink aliases, root/leaf junction refusal, actual two-process lock contention, pinned-root rename refusal, replacement and stale generation, pending-state preservation, process termination after fence/pending flush and restarted refusal, and separate mock revoke counters. A pipe-controlled writer resumes after a competing disconnect persisted its fence and refuses replacement. One additional **KNOWN SPIKE GAP** test deliberately proves that an ancestor junction is followed at bootstrap and state is decrypted. Its passing assertion reproduces unacceptable behavior, not security acceptance.

**Not implemented/proved:** secure full-ancestor/root provisioning; volume/network/removable policy; identity persistence across separate invocations; real multi-profile subject/generation-bound authenticated journal; complete ACL/conditional/null/inherited/foreign-owner matrix; every ancestor-junction/symlink/reparse-tag case; race barriers at every phase; multiple real Windows users; cancellation deadlines/refresh protocol; power loss or directory-entry durability; crash after replacement at every instruction; production packaging/provenance/license acceptance; SDK injection/integration. DPAPI process success is not second-user isolation evidence. Admin/SYSTEM or hostile same-owner code remain outside the stated threat model.

The root bootstrap explicitly uses a full pathname and only checks the leaf handle. It is **unsafe as a production bootstrap** when an ancestor can be redirected. This limitation is not repaired by the downstream relative operations or a pre/post ACL wrapper. Keep production integration/sign-in disabled.

## Failed attempts and documentation chronology

Initial native tests: 8/12, then 8/12, then 11/12; all failed logs retained. Fixes addressed test ACL setup (identity translation/PowerShell privilege mismatch; switched to fixed-SID icacls only on owned temp fixtures), native relative rename rather than the attempted Win32 wrapper, and incompatible sharing on final identity inspection. Fourth run passed 12/12, expanded run passed 19/19. No fixture test was skipped to obtain those results.

The **first verifiable successful web.run reads occurred after the first full checkpoint-061 validation (21 native probes plus other groups), both initial sealing commands, runtime snapshots, the two-test extension, its 23-probe prevalidation and expanded validator launch**. Earlier commentary claiming completed reads before any of those steps, including before source edits/compilation, is unsupported and withdrawn along with premature citations. The actual six-page result occurred while the expanded validation was underway. No before-implementation documentation-read claim remains. Reads establish documentation content, not tested native safety. No fetched source code was copied into the probe. Historical 21-probe manifests are preserved separately. On resumption, the expanded validation was found interrupted after its 23 native and 27 model probes; the saved final manifest still described the earlier 21-probe run and did not match the current native source/tests. It must not be cited as verification of the expanded suite. This chronology correction does not change code or previously executed test results.

Primary Microsoft pages actually retrieved at that point:

- `https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntcreatefile`
- `https://learn.microsoft.com/en-us/windows/win32/api/ntdef/ns-ntdef-_object_attributes`
- `https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_rename_information`
- `https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/nf-ntifs-ntsetinformationfile`
- `https://learn.microsoft.com/en-us/windows/win32/api/aclapi/nf-aclapi-getsecurityinfo`
- `https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-flushfilebuffers`

The metadata APIs/descriptor checks do not establish freedom from concurrent security changes. Flush API success and process-kill fixtures do not prove power-loss recovery. Full security review, secure ancestor bootstrap and the other matrix items remain prerequisites. Account/employer/Search approvals remain separate. M4/M5 are incomplete.

## Checkpoint 061 resumption — October 28, 2026 (local time)

The interrupted evidence was copied to `C:\Work\Job_Monitor\.local\checkpoint-061\resume-20261028-203730` before rerunning. The existing native build script rebuilt the current source successfully. Full sequential validation completed successfully: 178 unit, 66 integration and 7 system tests; separately, 23 native, 27 model, 14 lifecycle and 6 isolated Windows assertions, with zero skips. Typechecks, builds and production dependency audit also passed. Some assertions deliberately reproduce known blockers; these counts are not security or milestone acceptance. The updated final manifest was sealed after successful validation. This final status paragraph is a post-test documentation-only update recorded by the sealer; no code change or further full rerun is claimed.

Authoritative records are `C:\Work\Job_Monitor\.local\checkpoint-061\validation.json` and `C:\Work\Job_Monitor\.local\checkpoint-061\final-verified.json`. Final sealing rechecked all 3,691 isolated SDK files and observed 16 paused projects, 87,052 candidates, zero approved origins, zero enabled schedules, zero queued/running monitoring runs and no leftover SDK/native-spike temp roots. Docker Desktop and the existing project MongoDB were started for regression validation; the database remains bound to loopback. No image pull, database configuration change, native source/test change, SDK patch, account action or application integration was performed. Existing production/security limitations and external authorization gates remain unchanged.

The local sealing script now also requires every recorded check to pass without skips, verifies current provenance hashes, and records hashes for validation logs, the native executable, runtime snapshot and validation/sealing scripts. These hashes detect later drift; they are not signatures, a trusted timestamp or independent security review. Rebuilding unchanged source produced a different executable hash, so no reproducible-build claim is made.