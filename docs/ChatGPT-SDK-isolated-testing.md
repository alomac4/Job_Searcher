# Pinned SDK isolated testing — checkpoint 057

## Scope

User response: “you can, also if it doesnt work well then implement local model connection feature, you can find somewhere in my folders qwen 3.8 27b server”. This authorizes the previously proposed acquisition/isolated synthetic integration scope and local-model investigation. It does not authorize sign-in, registration, real subscription requests, personal payloads, account-cache reuse, employer approvals or Search resources. The restrictive noncommercial license remains preserved; no legal-suitability conclusion is made.

Checkpoint 056's historical report remains unchanged. Current acquisition status supersedes its pending gate: pinned revision `0a36fefeb913055c8c7a1a29b63d82b96b2e841a` acquired from GitHub's codeload archive into `C:\Work\Job_Monitor\.local\chatgpt-057-sdk`. Archive SHA-256/byte count/retrieval timestamp are in `acquisition.json`; source paths/entry types were checked before extraction. Upstream source is unmodified. Full LICENSE/THIRD_PARTY_NOTICES/dependency inventory remain alongside it. Relevant complete notices for the six runtime dependencies were reviewed; unrelated Electron/React/Vite/font materials are retained, not used in the local SDK build. This is not exhaustive legal review of the entire monorepo's notices.

## Dependency/build approach

`C:\Work\Job_Monitor\scripts\chatgpt-isolated-acquire.mjs` requires `--approved-synthetic-only`. It reads only the pinned lock entries; downloads exact archives, verifies SHA-512 against the lock, checks paths/types before extraction, verifies package identity/version, rejects install/prepare hooks and unreviewed transitives, and records SHA-256/license/scripts/notices for the actual inventory. No npm install, lifecycle scripts, optional peers or full workspace build is executed. Only these eight packages are placed under the isolated checkout's node_modules:

| Package | Version |
| --- | --- |
| jose | 6.2.12 |
| openai | 7.21.0 |
| proper-lockfile | 4.1.2 |
| graceful-fs | 4.2.11 |
| retry | 0.12.0 |
| signal-exit | 3.0.7 |
| @types/proper-lockfile | 4.1.4 |
| @types/retry | 0.12.5 |

The existing application TypeScript 5.9.3 and Node types 24.19.2 compile the unmodified local package using its actual tsconfig/parent config. Upstream's TypeScript 7 workspace toolchain is not acquired, so this is a compatible local-package build, not a reproduction of the full upstream workspace build. `C:\Work\Job_Monitor\scripts\chatgpt-isolated-contract.ts` separately compiles app DPAPI, synthetic options and completed-result mappings against actual pinned types. Application package.json/pnpm-lock and credential-provider implementation are unchanged. The app does not import this isolated SDK.

Inventory/integrity validation is not an independent dependency vulnerability audit or a guarantee of benign code. The application production audit excludes these isolated dependencies. Preserve all source/package notices; do not distribute the review directory as a production connector.

## Tests and blockers

`C:\Work\Job_Monitor\scripts\chatgpt-isolated-network-guard.mjs` denies real TCP/TLS/UDP sockets and default fetch. Synthetic test fetch mocks can replace fetch; no real OpenAI/account traffic is allowed. The selected upstream errors/Responses/refresh suites passed **33 tests**, zero failed/skipped. They cover synthetic rotation, identity verification outages/mismatch, recovery, cancellation and response handling. They are upstream tests, not app-runtime acceptance; authorization tests that start callback listeners and upstream storage tests that generate host IDs/migrate legacy state were intentionally not run.

`C:\Work\Job_Monitor\scripts\chatgpt-isolated-windows.test.mjs` passed **6 probes**, zero failed/skipped, with fresh app-owned synthetic-only temporary roots and no host-ID methods or legacy migration. Four probes verify DPAPI store round-trip, corrupt/mismatched/unavailable/failing provider and oversized-state preservation, lock requirement/cancelled contention, and failed revocation local token removal with retained registration. Two passing probes deliberately reproduce **unacceptable behavior**:

- Upstream accepts a directory and credential file with Everyone read access. Ciphertext remains DPAPI-protected; this does not establish that another user can decrypt it, but owner-only filesystem policy is not enforced.
- Upstream reads through a junction in a storage-path ancestor even though the final directory is normal.

These are reasons to keep app integration blocked. The ACL setup is **test scaffolding**, not a production ACL adapter. No claims of safe reparse races, ownership/inheritance, hard links, atomic replacement/failure recovery or a working fail-closed wrapper. No upstream code patched or real credentials tested. Synthetic temporary roots were cleaned.

Early Windows harness attempts failed due to incomplete mock-provider shape, an oversized *label* failing schema before reaching encryption, and PowerShell Set-Acl privilege behavior. Final probes use full providers, an oversized synthetic token and icacls on the fresh test root only. Earlier logs are retained; they are not reported as successful runs. A focused combined command also exceeded the tool's 30-second timeout; the full verifier is run as a tracked background process instead. Product tests are separate from these SDK probes.

Initial product verification caught a stale exact-wording assertion (`ACLs`) after disclosure changes, then the new browser test caught an ambiguous select label (option text contributed to the implicit label). The assertion wording and an explicit `aria-label="Local model"` were corrected. Failed run evidence remains under `C:\Work\Job_Monitor\.local\connector-057-first-*` and `connector-057-integration-first.log`; final results are recorded separately.

## Next

Keep ChatGPT unavailable in the application pending a robust Windows storage policy, remaining atomic/replacement/security tests and separate account/sign-in approval. Use the explicit local Qwen route as an alternative, not a silent fallback. See `C:\Work\Job_Monitor\docs\Local-model-connection.md`.

## Checkpoint 059 lifecycle continuation

New developer-only harness: `C:\Work\Job_Monitor\scripts\chatgpt-isolated-lifecycle.test.mjs`. After building the application, run from `C:\Work\Job_Monitor`:

```powershell
node --import ./scripts/chatgpt-isolated-network-guard.mjs --test --test-concurrency=1 --test-reporter=tap ./scripts/chatgpt-isolated-lifecycle.test.mjs
```

It refuses execution without the network-denial preload or outside Windows. It imports the already-acquired pinned SDK and its existing JOSE dependency, not new app dependencies. Only fresh private synthetic roots are used; no host-ID/sign-in/legacy-migration method, account cache, real provider transport or credential is used. Mock routing is exact and rejects unexpected endpoints. Two child processes receive only the synthetic directory path; token values/keys are not placed in their argv/env. Private-root ACL creation is scaffolding, not the production seam. Test roots are cleaned.

The 14 probes cover network denial, two-process refresh serialization, signed pending rotation/final-write failure/recovery without a second refresh, scope downgrade, temporary/terminal refresh errors, unavailable encryption, successful/failed/transient/timeout revocation, disconnect during refresh, and cancellation of an in-flight synthetic Responses stream without partial result acceptance. Revocation transient/timeout mocks establish the SDK's bounded two attempts, not a measured real timeout or real remote revocation. Provider failure injection uses encryption errors, not actual power loss or every filesystem failure.

One probe deliberately reproduces a **third blocker**: mock remote revocation succeeds, encryption of the local disconnected state fails, existing bytes remain connected, and a new client's session reports `sharing:true`. This is saved local state, **not proof that a revoked token still works remotely**. The SDK has no durable pre-revoke intent that blocks every process/restart after this failure. A durable disconnect fence, complete Windows storage seam and recovery tests remain necessary. The app's read-only preparation API/UI now disclose this blocker; all live ChatGPT routes remain disabled. See `C:\Work\Job_Monitor\docs\ChatGPT-storage-seam-plan.md`.

Initial harness run passed 11/12: the cross-process preload used an absolute Windows path where Node `--import` requires a file URL. It was corrected with `pathToFileURL`; the next expanded run passed 14/14 with no skips. Failed logs are preserved under `C:\Work\Job_Monitor\.local\checkpoint-059`; the subsequent final verification manifest governs product test counts and separately recorded SDK groups. These 14 probes are not added to product counts and are not 14 security acceptance passes.

Source chronology: local source/archive inspection preceded SDK compilation/execution and local connector changes. This continuation's first actual web.run reads occurred **after the corrected full verifier finished all 241 product tests and production audit**, after the final six Windows probes and the successful saved-backlog smoke. Earlier draft paragraphs claiming web reads before/during verification or before that smoke were premature and are withdrawn. Primary pages actually read: `https://raw.githubusercontent.com/openai/sign-in-with-chatgpt-devkit/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/packages/local/src/storage.ts` and `https://docs.ollama.com/api/generate`. The draft's claim of an Ollama show-documentation 404 is unsupported and withdrawn; no such request is established. Local downloaded source/API inspection, not prior web.run research, informed the initial edits. The applicable supplied environment date is October 25, 2026; machine retrieval/test timestamps are retained verbatim and do not redefine authorization dates.