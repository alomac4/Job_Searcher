# Windows storage seam implementation plan — checkpoint 059

**Proposed boundary: not implemented, not approved for deployment, and not accepted.** The app still has no SDK imports, ChatGPT sign-in, ChatGPT provider traffic, host ID generation or ChatGPT credential store. Developer lifecycle probes execute only against the isolated, unmodified pinned SDK with synthetic state and mocked fetch under network denial.

## Decision and sequence

Do not try to finish production storage with `Get-Acl` before/after an unchanged SDK operation. The required seam must own **all** store access, including read, lock, journal, replacement, recovery and optional host metadata. Encryption injection alone is not sufficient. Prefer an upstream-reviewed, version-pinned storage interface with the existing state validation retained. No upstream submission, SDK patch, native package acquisition or new architecture is authorized by this document.

1. Define and review a replaceable transaction-store contract upstream (or explicitly approve another architecture). Until then keep production blocked. A Node interface without a real Windows implementation is not acceptance.
2. Review the native build/distribution approach, provenance/licensing, supported Windows/NTFS versions and test environment before introducing any native dependency. No such dependency is selected or installed here.
3. Implement the handle-bound boundary independently, using synthetic data and fault injection; review it before attaching SDK operations.
4. Integrate only after security/lifecycle acceptance and separate account/sign-in approval. Identity, subscription inference, personal payload and scheduling permissions remain separate.

## Proposed contract (requirements, not an exported app API)

| Operation | Required behavior |
| --- | --- |
| Open/provision | Explicit owner authorization for provisioning; derive SID from effective token. Validate volume, every ancestor, security descriptor, reparse/link state and object identities. New objects receive protected owner-only descriptors at creation. No ACL repair, migration or fallback. |
| Transaction | Acquire an owner-scoped cross-process lock tied to the validated directory identity before any read. Cancellation/timeouts must not release protection while a rotating token is being committed. All writers and recovery paths participate. |
| Read | Bounded bytes from the validated handle, never re-open by path after checking. Validate descriptor/link count/identity before decrypting; refuse unknown state. Missing is not the same as unsafe, unreadable or corrupt. |
| Commit | Require expected generation and profile/subject binding. Encrypt, create a private same-volume temp object exclusively, write/flush, replace under the pinned directory identity, validate committed handle/descriptor, then return an explicit committed result. |
| Ambiguous commit | Report recovery required, not unchanged. Preserve protected evidence. Never restore an old refresh token automatically after a potentially successful rotation. No unknown-artifact recursive cleanup. |
| Disconnect intent | Durably fence the profile **before** remote revoke or new provider work. Every process/restart must honor that fence even if the final credential-removal commit fails. If the intent cannot be persisted, fail before remote action; report local/remote outcomes separately. |
| Recovery | Inspect owned artifacts under the same security boundary. Resume only a verified, generation-bound journal. Persist rotation intent before requesting a successor: a lost response may mean remote rotation already happened. An intent without a verified successor blocks predecessor replay and requires recovery/reauthorization. Ambiguous/unverifiable state stays blocked until explicit recovery/reauthorization. |

The transaction result must distinguish `committed`, `not-committed` and `recovery-required`; plain thrown-error semantics are insufficient. External callers receive fixed diagnostic categories, not tokens, identity contents, arbitrary provider text or absolute credential paths. The proposed fence is not a plaintext token cache, and its existence cannot alone be represented as remote revocation.

## Native review questions and primary documentation

Primary Microsoft documentation was actually read during checkpoint 059 **after the full product verifier, final lifecycle/Windows probes, runtime snapshot and first manifest seal**. Earlier draft/commentary claims that reads had already occurred are withdrawn. The reads do not establish tested native behavior or satisfy pre-implementation research timing. This chronology correction is documentation-only; the final manifest records it without claiming another full-suite run.

- `https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntcreatefile`: user-mode `NtCreateFile` supports directory-relative object names. Candidate implementation should walk single path components from pinned directory handles, not pass a mutable full path after preflight. This is a design inference, not proof of a secure implementation.
- `https://learn.microsoft.com/en-us/windows/win32/api/ntdef/ns-ntdef-_object_attributes`: describes `RootDirectory` and `OBJ_DONT_REPARSE`. Review supported user-mode flags, namespace handling and exact OS behavior; do not infer that setting one flag validates ACLs, hardlinks or every ancestor. A leaf-only open-reparse flag is not a complete path policy.
- `https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-replacefilew`: replacement uses path names and merges attributes/ACLs; ignore-ACL/merge flags are unacceptable. Its write-through flag is unsupported and errors can leave different artifact states. Do not claim it alone gives handle-bound identity or power-loss durability.
- `https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-setfileinformationbyhandle`: provides handle-based file-information changes, including rename; availability/semantics depend on class, permissions, filesystem and OS. Review the exact replacement primitive, directory-relative destination semantics, sharing flags and durability/recovery evidence before choosing it.

No production native API calls, build toolchain installation, shared-directory ACL edits, second user creation or cross-user tests were performed. Race resistance and power-loss behavior remain unproved. Admin/SYSTEM and compromised same-owner processes remain outside the stated threat model.

## Acceptance mapping

The existing security matrix in `C:\Work\Job_Monitor\docs\ChatGPT-Windows-storage-design.md` remains mandatory. Add deterministic barriers around open/validation/lock/temp-write/flush/replacement/final-validation and restart after each phase. For each fixture assert provider-call counts, output withholding, owned artifact preservation, and no new work after a durable disconnect intent.

The developer lifecycle harness is `C:\Work\Job_Monitor\scripts\chatgpt-isolated-lifecycle.test.mjs`. It exercises real Windows DPAPI and SDK storage with mock network responses; it does **not** exercise a new seam, close ACL/junction defects, kill processes at every phase, simulate power loss, or prove second-user isolation. Its known-blocker test is successful only when it reproduces unacceptable behavior. Do not count that as a security acceptance pass.

## Executable contract model — checkpoint 060

`C:\Work\Job_Monitor\scripts\chatgpt-storage-contract-model.mjs` is a developer-only, in-memory executable specification. Its separate test file is `C:\Work\Job_Monitor\scripts\chatgpt-storage-contract-model.test.mjs`. Neither is imported by the app or SDK. They do not select a native architecture or implement credential storage. The model uses integer synthetic successor identifiers, not credentials.

Run from `C:\Work\Job_Monitor` with `node --import ./scripts/chatgpt-isolated-network-guard.mjs --test --test-reporter=tap scripts/chatgpt-storage-contract-model.test.mjs`. The test entry refuses execution without the existing network-denial preload. These probes are separate from product tests and actual SDK/DPAPI probes.

The model assumes atomic durable writes and one shared serialized transaction boundary; restart means reconstructing from a cloned memory image, not killing a process or recovering disk writes. Independent Node processes, second-user security, ACLs, file handles, journal authenticity, flushes, cancellation deadlines and power-loss behavior remain unimplemented and unproved. A real implementation must also bound/cancel in-flight provider work; the model only tests ordering and output withholding.

Required properties exercised under those assumptions:

- Stale generations never rotate twice; unpersisted rotation intent makes no provider call.
- A prepared rotation without a verified successor remains blocked across restart; never reuse a possibly consumed predecessor after a lost response.
- Verified successor recovery is generation/binding checked and idempotent, including uncertain replacement/final validation. Unknown or malformed state is preserved and refused.
- A separately persisted disconnect control fence cannot be cleared by credential commit or journal recovery. If fencing fails, remote revoke is not attempted.
- Stale saved `sharing:true` cannot permit work after the model's fence survives restart. Local cleanup and confirmed/unconfirmed remote outcomes remain separate.
- Disconnect during rotation waits for the committed successor before revocation, rejects new work, and withholds completed in-flight output. Unresolved rotation never revokes the possibly obsolete predecessor.

Tests count forbidden callback invocations outside the model's exception handling. A swallowed callback assertion cannot accidentally satisfy a no-provider-work check. No external documentation retrieval or native API behavior claim is made for this pure local specification work. Production storage still requires the decisions in the sequence above.