# Fail-closed Windows credential storage design — checkpoint 058

**Design only; not a production implementation or acceptance pass.** Existing SDK/DPAPI probes remain unchanged. ChatGPT sign-in, account metadata, host identity and inference remain disabled. This document does not authorize an account action or change the acquired SDK. The two upstream unsafe-ACL/junction probes are reproductions of defects, not security acceptance tests.

## Why pre/post path checks are insufficient

The pinned SDK accepts `storageDir` and an encryption provider, but constructs its own `ConnectionStore`. Its Windows paths bypass POSIX permission checks and `O_NOFOLLOW`; the internal store performs path-based open/rename. A wrapper that runs `Get-Acl`, `lstat` or `realpath` before calling SDK methods cannot bind that check to the later file handle, lock file or replacement temporary file. A final check may detect damage only after credentials were exposed or modified. Do not label such a wrapper race-resistant. DPAPI protects ciphertext at rest, not storage path identity, plaintext in the trusted process or token refresh consistency.

## Threat model and required boundary

- Protect against another non-administrator Windows account gaining read/write/delete or path-redirection access through permissive ACLs, inheritance, hardlinks or reparse points. Administrative/SYSTEM takeover, compromised OS and malicious code running as the same owner remain outside the guarantee; explicitly disclose these limits.
- Use an explicitly provisioned local NTFS directory owned by the current process token's user SID. No UNC/network/removable/FAT/exFAT roots, alternate data streams, relative paths, device paths, trailing-dot/space normalization ambiguity or automatic fallback directory.
- Validate the complete ancestor chain and volume identity. An ancestor must not grant an untrusted principal object creation/replacement/delete/delete-child/write-DACL/write-owner rights that permit replacing the protected descendant. Traversal/read permission on ordinary ancestors is not the same as permission to read credentials. Do not demand an owner-only ACL on `C:\` or alter unrelated host ACLs.
- Do not use a caller-supplied SID, environment user name, username text or a shell-expanded path as authority. Obtain the effective user SID and token context from Windows. Elevated setup must not accidentally provision a store for a different interactive user.

## Ownership, DACL and inheritance policy

1. Creation must use an explicit protected security descriptor at creation time, not create-world-readable-then-tighten. Store directory and files: current user SID owner, inheritance disabled, no inherited ACEs, explicit owner full control. Any optional SYSTEM/Administrators allowance must be a separately documented fixed allowlist, never inferred from display names. Strict default is owner-only; do not promise defense from those privileged accounts.
2. Inspect owner SID, DACL present/non-null, protection state and every ACE. Reject unexpected allow principals, inherited ACEs, unsupported conditional/callback/object ACE forms and unrecognized security state. Do not try to prove a permissive ACL safe by combining complicated deny/group rules. Fail closed on inability to read the descriptor.
3. Existing unsafe/foreign storage is refused without decrypting, migrating, deleting or silently repairing it. Return a generic actionable error, preserving bytes. Repair/recovery is an explicit offline owner action after backup and identity review, not an API-side recursive ACL rewrite.
4. Include credentials, host-ID metadata if later authorized, refresh journal, lock artifacts, temporary files and recovery metadata. A secure main file with a broadly writable parent/lock directory is not acceptable.

## Handle-bound path and link handling

- A Windows-native helper/storage implementation is required before acceptance. It must retain directory/ancestor handles throughout each transaction, refuse reparse traversal, validate final normalized path/volume/file identity from the opened handles, and verify security descriptors from those same handles. Open with a policy that prevents rename/delete replacement of pinned objects; carefully test necessary sharing flags with creation/commit operations.
- Reject every reparse-point ancestor and leaf, including junctions, symlinks and unknown tags; do not resolve them and proceed. Enumeration alone is not a sufficient check. Reject credential/temporary/journal regular files whose native link count is not exactly one; `Node Stats.nlink` alone plus a later path open is not acceptance evidence.
- Check volume serial/file ID, object type and link count on the actual opened object before read/decrypt or write/replace, and after replacement. Treat all inspection errors as refusal. Ensure replacement names are opened/created relative to the pinned directory rather than an independently resolved user path.
- Same-user code can generally change its own objects/security. Explicitly separate that limitation from preventable other-user/path-race defects; do not claim ACLs sandbox a same-user attacker.

## Atomic replacement, locking and failure recovery

1. Serialize the whole read/modify/write/refresh/revoke transaction, not just each individual file access. Cross-process lock acquisition must use the same protected handle-bound namespace. Cancellation, lock loss and stale-lock recovery must never guess that an active process is dead or permit two commits.
2. Write encrypted versioned state to an exclusively created unpredictable temporary file with the required DACL **at creation**. Validate its handle identity/link count, write bounded bytes, flush, then commit using a reviewed Windows atomic replacement strategy in the same pinned directory/volume. Never delete the current file first; never fall back to copy-over/plaintext. Check destination identity/security and reject foreign/hardlinked/reparsed files before replacing them.
3. A candidate `ReplaceFile`/rename implementation needs explicit tests of file identity, inherited/preserved DACL semantics, sharing violations, open readers, antivirus interference, disk-full and power/process interruption. Do not assume POSIX rename/directory-fsync behavior applies to Windows or promise physical durability beyond measured guarantees.
4. Distinguish precommit failure (old bytes preserved) from postcommit cleanup/acknowledgement failure (commit may have happened). Report a recovery-required/indeterminate state; do not claim every thrown operation left old bytes untouched. Preserve a bounded encrypted journal/recovery record where needed; no automatic destructive rollback that could resurrect an invalid rotated token.
5. On restart, inspect all artifacts under the same security policy before recovery. Refuse ambiguous state. Cleanup only positively identified owned synthetic/production artifacts, never recursively traverse a suspicious directory. Errors/logs must exclude tokens, identity claims, plaintext payloads and arbitrary provider exception text.

## Refresh/revocation wrapper validation before app integration

The current app exposes no runtime wrapper; this is its required test contract, not a claim the following cases passed.

| Case | Required evidence |
| --- | --- |
| Refresh rotation | Mock transport only; one cross-process serialized refresh; persist returned rotated state before allowing its use; no stale overwrite by a second process |
| Pending refresh/restart | Terminate at receipt, journal flush, identity validation and final commit; restore deterministically or stop for reauthorization without looping on an invalid old refresh token |
| Identity/scope mismatch | Refuse use; preserve encrypted recoverable state; no token/identity leakage and no consent escalation |
| Storage denied/DPAPI unavailable | Refuse read/write/inference; preserve bytes; never call provider or plaintext fallback; unsafe path refuses before decrypt |
| Successful remote revoke | One explicit mock revoke; local state transitions verified across restart; only say remote revoked after confirmed response |
| Failed/timeout remote revoke | SDK currently clears local synthetic credentials and throws `revocation_failed`; wrapper reports local disconnect separately from unconfirmed remote revocation, never success |
| Revoke during refresh/inference | Fence new work, cancel bounded in-flight work, serialize refresh/revoke commits and prove no late rotated token resurrects connection |
| Revoke succeeds, local commit fails | Block runtime immediately, report local recovery required and remote outcome separately; stale saved connected state must not silently reactivate on restart |
| Cancellation/limit | No partial output, blind replay, quota retry loop, paid API fallback or automatic Qwen fallback; explicit local provider choice remains separate |

Security fixtures must cover Everyone/Users/Authenticated Users grants, foreign owner, inherited grants, null DACL, broad ancestor delete-child, leaf and ancestor junctions/symlinks, unknown reparse tags, hardlink aliases, and concurrent swap attempts at each transaction phase. Validate on a second real Windows user where authorized; synthetic ACL inspection under one account does not prove multi-user isolation. No second account is created by this design.

## Integration decision and remaining gate

The pinned public SDK does not currently accept a replaceable credential-storage provider. Keep production integration **blocked** until a reviewed storage seam/upstream Windows implementation can perform the operations above, or another explicitly selected secure architecture meets equivalent criteria. A preflight-only decorator around the unchanged internal `ConnectionStore` is not that seam. Do not modify acquired upstream files, ship a silently patched SDK, introduce a native dependency or change app credentials merely to make current probes green. A future proposal must document licensing/version provenance and regression evidence.

Separate authorization is still required for browser registration/sign-in, account/model discovery, any subscription inference and personal-data transmission. Employer-origin pilot and native MongoDB Search deployment permissions remain independent M4/M5 acceptance gates. Qwen3.8's local completion connector does not close these external requirements.

Checkpoint 059 continues the implementation boundary and durable-disconnect requirements in `C:\Work\Job_Monitor\docs\ChatGPT-storage-seam-plan.md`. Its separate developer lifecycle probes do not implement this design or remove the Windows blockers.