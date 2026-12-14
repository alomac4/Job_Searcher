# ChatGPT DevKit pinned source review — checkpoint 056

Historical checkpoint 056 below is preserved. **Checkpoint 057 supersedes its acquisition-pending status only:** user-approved pinned isolated acquisition/compilation and synthetic tests are recorded in `C:\Work\Job_Monitor\docs\ChatGPT-SDK-isolated-testing.md`. No app-runtime SDK integration, account connection or sign-in authorization follows from acquisition. Windows security blockers remain.

## Decision and scope

**Source reviewed; acquisition/integration not authorized or performed.** The existing preparation API remains read-only; all live actions still fail closed. No SDK source was installed, built, imported, executed or copied into application code. Read-only public-source retrieval is not a sign-in, license decision, dependency security audit or connector acceptance test.

GitHub's public API identified revision `0a36fefeb913055c8c7a1a29b63d82b96b2e841a` on `main`, committed October 7, 2026. This is an immutable review target, not an instruction to track `main`. The source/hash evidence is `C:\Work\Job_Monitor\.local\chatgpt-056-upstream-review.json`. It records retrieval time, SHA-256 and byte counts for 13 inspected files. Retrieval bytes were held in memory; the evidence stores hashes/metadata, not an SDK checkout. No registry packages were downloaded.

The machine clock reported October 27, 2026 locally (October 28 UTC); supplied environment metadata says October 25. Evidence retains machine timestamps without treating them as authorization dates or silently changing historical reports.

## License decision still required

The pinned `LICENSE` is the Sign-in with ChatGPT DevKit Noncommercial License 1.0, not MIT/Apache. Its definition is narrower than simply not charging money: it excludes business/employer/client operational or commercial advantage and requires a separate written agreement for commercial use. Redistribution/modification conditions and third-party notices also matter. The user has stated personal/noncommercial use; this review does **not** decide legal suitability for a job-search application or accept terms for the user. Confirm the intended use against the actual license before acquiring/reusing the Work. Do not change the application's license or make a commercial-use claim.

Primary source: `https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE`.

## Dependency inventory, not an installed-package audit

The pinned upstream lockfile resolves the local SDK's runtime dependency closure to:

| Package | Pinned upstream version | Declared license |
| --- | --- | --- |
| jose | 6.2.12 | MIT |
| openai | 7.21.0 | Apache-2.0 |
| proper-lockfile | 4.1.2 | MIT |
| graceful-fs | 4.2.11 | ISC |
| retry | 0.12.0 | MIT |
| signal-exit | 3.0.7 | ISC |

Upstream integrity strings and optional-peer metadata are in the evidence. No `hasInstallScript` entry is true for those six lock entries; that does not prove archive contents or build safety. OpenAI's optional peers are not automatically approved dependencies. Upstream package build/notice scripts and workspace dev dependencies require acquisition review too. Its local tsconfig extends a parent config; copying just `src`/package metadata would not reproduce the workspace build.

Keep existing `C:\Work\Job_Monitor\package.json` and `C:\Work\Job_Monitor\pnpm-lock.yaml` unchanged. Future acquisition must preserve the pinned license/third-party notices, verify archives/integrity, inspect lifecycle scripts before running them, and explicitly inventory whatever is actually installed. The application's production audit is **not** an audit of absent DevKit packages.

Primary sources under the pinned raw GitHub base: `package-lock.json`, `packages/local/package.json`, `packages/local/tsconfig.json`, `scripts/copy-package-notices.mjs`. `THIRD_PARTY_NOTICES.md` exists in the inspected Git tree, but its complete contents have not been reviewed or retained in this checkpoint.

## Actual interface versus offline preparation

Pinned `packages/local/src/types.ts` confirms `CredentialEncryption` uses a stable provider ID, availability method, string encryption to bytes and byte decryption to string. `WindowsCredentialEncryption` has matching method shapes; it has **not** been compiled against or exercised by the actual SDK.

The public `streamResponse(options)` returns `Promise<{ text: string }>`; it does not expose an async event iterable. `syntheticDevKitOptions` now produces only model, fixed input and instructions, without `onDelta`. `completedSyntheticDevKitResult` accepts only the exact bounded synthetic result. These are original offline mappings tested against fixtures, **not** an adapter invoking an SDK. The old decoded-event helper remains an independent lower-level policy test. The pinned SDK supplies `store:false` and `stream:true`, disables Responses retries and redirects, and checks stream completion internally. No unreviewed transport replacement is proposed.

Pinned `sendHostId` defaults false. The SDK still generates a local host ID during sign-in, but transmitting it is conditional. Existing preparation wording implying mandatory host-ID transmission is corrected. Future configuration should explicitly retain false unless separately justified/approved.

Primary sources: pinned `packages/local/src/types.ts`, `packages/local/src/responses.ts`, `packages/local/src/oauth.ts`, `packages/local/src/index.ts`.

## Windows storage blocker and failure plan

The pinned store handles encrypted envelopes, locking, temporary writes and legacy plaintext migration. On Windows it does not apply its POSIX owner/mode checks or `O_NOFOLLOW`; its directory check is not comprehensive validation of all ancestor reparse points. The upstream owner-only/symlink test is skipped on Windows. This is a **validation gap**, not proof of an exploit or of Windows security. CurrentUser DPAPI tests do not establish directory/file access controls.

Before integration, use a fresh app-owned synthetic-only directory; never point the SDK at developer-agent/other-app credentials or implicitly permit its legacy migration behavior. Define fail-closed Windows ACL/ownership/inheritance and reparse-point policy, then test:

1. Fresh directory/file ACLs and unsafe existing directories/files, including ancestors, junctions/symlinks, replacement and hard-link cases; no unsafe read/repair/migration.
2. Actual SDK/encryption round trips, corruption/provider mismatch/OS-provider failure with byte-for-byte preservation and no secret-bearing diagnostics.
3. Lock contention/loss, interrupted temp-write/rename/refresh checkpoint, cleanup/restart and unavailable storage. The app provider's 65,536-byte plaintext bound is intentionally smaller than upstream's 2 MiB envelope limit; oversized state must fail without overwriting saved data.
4. Synthetic refresh rotation, identity-key outages, account mismatch, cancellation and disconnect with confirmed versus failed remote revocation. Disconnected is not erased: the pinned client retains registration/identity metadata.

No such SDK credential-store/ACL tests ran in this checkpoint. Do not create real credential files or an installation host ID as part of preparation.

Primary sources: pinned `packages/local/src/storage.ts`, `packages/local/test/storage.test.mjs`, `packages/local/src/index.ts`, `packages/local/src/oauth.ts`, `docs/security.md`.

## Next approval boundary

Ask one explicit acquisition decision: permit this exact revision plus reviewed dependencies for isolated synthetic-only integration/security testing, subject to the user's license decision, **without** sign-in, registration, host/account disclosure, subscription requests, personal payloads or changes to the existing database/Ollama configuration. If approved, inspect retained sources/notices and validate actual SDK types/storage before proposing any sign-in. If declined, leave this connector unavailable; local resume/model features remain usable. M4/M5 remain incomplete.

Pinned source retrieval through developer tools preceded the 056 implementation edits. The first verifiable `web.run` reads of the pinned types, storage, license and Responses implementation occurred only after the full 234-test verifier and saved-backlog smoke finished. Earlier claims that those reads preceded or occurred during verification, and their unsupported citation markers, are withdrawn. No invisible reads are evidence. The initial PowerShell lockfile parse failed on its empty JSON property; the subsequent in-memory Node parse succeeded and saved the evidence. No dependencies changed in either attempt. This post-verification correction changes only this review document; the final manifest distinguishes it from the tested revision, without claiming tests reran for this documentation-only change.