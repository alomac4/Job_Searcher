# Bounded local source-review subagents

## Delivered tool surface

`C:\Work\Job_Monitor\packages\agents\src\index.ts` provides `SubagentTools.spawnAgent`, `status`, `waitAgent`, `cancelAgent` and `close`. Each task makes a separate local-model conversation with its own objective, role, deadline, turn/tool budget, cancellation and source snapshot. Roles are correctness, security and tests. They are advisory reviewers, not autonomous coding agents or independent acceptance authorities. This does not register tools in the host IDE/chat tool system.

No new dependency, paid API, subscription connection, developer-agent credential reuse or model download. Only the existing fixed loopback Ollama transport is used. The selected model must already be installed, local and completion-capable. The user explicitly selects source files and consents to local inference. The model cannot execute commands, write files, access MongoDB, traverse employers, submit applications, spawn other agents or select arbitrary endpoints. No personal resume is required.

```powershell
Set-Location 'C:\Work\Job_Monitor'
node node_modules/typescript/bin/tsc -p tsconfig.json
node scripts/subagents.mjs --help
node scripts/subagents.mjs --consent --model qwen3.6:27b --files packages/research/src/inventory.ts packages/research/src/inventory-reports.ts
```

Paths in `--files` are intentionally repository-relative selectors, never arbitrary filesystem tool targets. Evidence paths printed by the command are absolute. The CLI does not load `.env`. Do not select files containing secrets: the selector rejects hidden paths, traversal, generated folders, links/junctions and non-source extensions, but it cannot identify every secret embedded in an otherwise allowed source file.

## Limits and trust

- Up to 12 tasks/session, 1 active by default, at most 2 active when explicitly configured through the class.
- 16 files/task, 64 KiB/file, 256 KiB total source snapshot. Sources are copied and SHA-256 checked before use.
- Source tools: `read_file` (schema-selected 40-line windows, executor rejects ranges exceeding 80 lines) and literal `search_files` (first 20 matching lines). No regular-expression or shell execution. At most 24,000 accumulated tool-result bytes.
- Six model turns by default (maximum eight), at most 1,000 generated tokens/turn, 120-second task deadline (maximum 180 seconds), existing 45-second per-request transport deadline. Cancellation aborts the actual request and rejects late results. No automatic provider/model fallback.
- Structured output is constrained by a JSON schema and independently checked. A final review requires a successful source-tool read. Every finding must quote actual source starting at the cited line, including only lines returned to that task. At most eight findings. Valid source quotes do **not** prove the model's interpretation.
- Only accepted final findings, source digests, tool names and task status are saved. No arbitrary raw model output or full source text is written to review evidence. Existing host filesystem permissions still apply; this is not an OS sandbox against a compromised local account or local model service.
- Findings must be reproduced and evaluated by the integrator; `completed` means a grounded advisory response, not passing tests. CLI exits nonzero if any reviewer fails. Failed attempts are retained and are not relabeled successful.

## Implementation continuation

Initial real-model attempts failed closed: free JSON did not follow the tool contract; the first structured variant requested lines past EOF. Schema-bounded per-file line ranges were added. The initial eight unit contracts and the inventory fencing regressions were run directly; final full-suite counts and actual live reviewer outcomes belong to current validation evidence, not this document.

After enumerating valid read windows, all three real reviewers completed in `C:\Work\Job_Monitor\.local\subagents\4cabac0c-174a-40da-8de5-643f80a52323.json`. That evidence names the exact source snapshots; later fixes are not retroactively covered. Reviewers flagged partial building reports and per-item transaction cost. The bounded, resumable transaction design is intentional: building reports cannot export/deliver, explicit recovery resumes idempotently, and cancellation releases unpublished identities. A new finalization-interruption regression tests these claims rather than accepting the model's suggested single long transaction. The missing-resume path remains visibly degraded deterministic analysis, not inferred qualifications. Large-inventory transactional overhead remains a performance limitation, not a proven bug or benchmark result.

Integrator-authored regressions reproduced four existing failures before fixes: incomplete builder calls left report records; stale generations could publish; a blocked frontier could publish; and owner pause retained a stale worker token. These findings were not produced by a successful subagent review. Current fixes fence report creation/items/readiness by durable generation/lease/source/frontier/counts, revoke control tokens and release unpublished deduplication identities on cancellation. Ready report history remains retained.

A subsequent final-source review completed security and test tasks, while correctness failed closed; that entire attempt is retained, not called a three-reviewer success. It suggested stronger delivery-token randomness and missing delivery recovery coverage. Integrator regressions then reproduced mutable JSONL headers (lease/receipt/file metadata changed artifact bytes) and absent durable retry/backoff fields. Delivery now uses cryptographic UUID tokens, checks receipt-commit ownership, exports only immutable content without transient tokens, and records sanitized failure/attempt/next-retry fields with exponential delay capped at one hour. The dashboard displays failed delivery status. These are local file retries, not email/push receipt or security clearance. The finalization-interruption test also proves building reports stay unexportable/undeliverable and can resume without duplicate items.

Official Ollama documentation page `docs.ollama.com/api/generate` documents JSON-schema `format`, nonstreaming generation, `think` and `keep_alive`. Official Node globals documentation documents abort signal composition/deadlines. These references were checked after implementation, synthetic tests and the first successful real-model reviews, not before; no earlier research timing is claimed. The initial draft's earlier-research implication is withdrawn.

Full sequential verification and a read-only runtime/source/historical-integrity snapshot for this continuation are recorded separately under `C:\Work\Job_Monitor\.local\subagent-block`. Use `node --env-file=.env scripts/inventory-block-evidence.mjs --subagent-block` only after the full verifier succeeds. The collector now rejects incomplete suite records, added/missing source files, revision mismatches and empty historical-evidence traversal; original inventory-block and checkpoint 062 evidence are preserved.

## Named multi-assignment teams

`C:\Work\Job_Monitor\scripts\agent-team.mjs` and `C:\Work\Job_Monitor\packages\agents\src\team.ts` support a version-1 JSON task manifest containing two to six distinct named assignments, each with a correctness/security/tests role, objective and explicit source file selectors. All source snapshots are validated before inference starts. The team uses one or two active separate conversations; every accepted/failed/cancelled result is retained individually and in aggregate. No agent has editing or command tools; the coding integrator implements and validates changes.

```powershell
Set-Location 'C:\Work\Job_Monitor'
node node_modules/typescript/bin/tsc -p tsconfig.json
node scripts/agent-team.mjs --consent --model qwen3.6:27b --tasks scripts/continuation-tasks.json --concurrency 2
```

This command does not load `.env`, download a model or use external credentials. Task manifest and source selectors remain repository-relative by design. Evidence destinations printed by the CLI are absolute UUID directories under `C:\Work\Job_Monitor\.local\agent-teams`; private complete-file publication refuses overwrite. A failed task makes the command nonzero, but does not stop the integrator from evaluating other findings and continuing implementation. A source-quote check is not a semantic correctness check; a reviewer can read only one window or make incorrect claims about checks already present. Never label that independent security clearance or passing executed tests.

The initial delegated continuation is retained separately under `C:\Work\Job_Monitor\.local\continuation-team`. Security and regression reviewers completed; correctness failed closed. Integrator evaluation rejected their claimed missing pre-review freshness/eligibility checks because those checks already exist, and did not accept a speculative between-statement async DOM race as reproduced. Recovery growth during a snapshot is not unbounded because the snapshot and byte/document limits already apply; heap amplification remains a documented scale limitation, not a demonstrated new exploit. Restored inventory leases are cleared and durable mutation checks reject paused/lost-lease owners. Later session reviews apply only to their recorded digests; failures are not silently retried into a claimed unanimous success.

After full sequential verification, `node --env-file=.env scripts/inventory-block-evidence.mjs --team-block` records this continuation under `C:\Work\Job_Monitor\.local\autofill-team-block` instead of overwriting the earlier release block. It includes actual aggregate team outcomes/source digests, integrator finding assessment, read-only runtime counts and verification logs. It also verifies the separately recorded baseline of historical checkpoint/public-inventory/subagent/application-contact/recovery evidence. The existing `--release-block` command remains available for its original block; it is deliberately not rerun over preserved historical release evidence here.