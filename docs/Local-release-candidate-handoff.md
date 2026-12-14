# Local release-candidate handoff

## Scope and authoritative evidence

This handoff covers the three-run **local release-candidate target**, not completion of the entire Job Monitor product. The governing supplied environment date is October 28, 2026. Runtime timestamps in evidence are retained as observed, not rewritten to that date.

Run 3 closes the local regression/recovery/portable-install rehearsal target when its final validation record is successful. Its evidence is retained under `C:\Work\Job_Monitor\.local\three-run-three-block\`; read `validation.json` there for the actual source revision, suite results, archive digest, installation results and evidence hashes. Do not infer success from this document alone. The previous run's archive, installation and logs remain historical evidence, not outputs to overwrite or reseal.

## Implemented local behavior

- Loopback owner-authenticated dashboard and API with explicit profile/source/schedule controls, durable reports, deduplication, labeled unknown publication times and supported bounded public inventory traversal.
- Report-family history navigation, whole-record byte-bounded detail pages, complete authenticated JSONL downloads and sanitized local delivery status. Local retries require the displayed revision and explicit consent; local records/files are not email or push delivery.
- Whole-record observed-job navigation beyond the former 200-record UI limit and replace-not-append collected inventory pages. Current observations are mutable, not a rescan snapshot; restart newest after scans. Oversized records fail without truncation or skipping.
- Encrypted resume/contact revisions, job-linked manual preparation, chosen-job-only edit/return, selected-field disclosure review and fresh consent. Hidden-page locking and connection-generation fencing prevent late responses from reviving cleared contact review. Already accepted server mutations cannot be retracted by browser cancellation.
- Offline encrypted backup/restore with separately retained original owner token and backup key, empty-target/no-clobber guards, inert recovered schedules/work and excluded device authorization. Re-enrollment is required after recovery.
- Source/build-bound unsigned portable archive and trusted-digest new-directory installer. No overwrite, private-state copying, dependency installation or service activation occurs during installation.
- Stable-source verification with separate per-invocation logs. Source must match at start/end and packaging time. This is local integrity evidence, not a signed build attestation or independent security review.

## Local acceptance and operation

Use `C:\Work\Job_Monitor\docs\Portable-release.md` for diagnostics, packaging, digest comparison and explicit new-install steps. Use `C:\Work\Job_Monitor\docs\Backup-recovery.md` for private-key custody, offline backup and empty-target recovery. The installer does not provision Node, pnpm, dependencies, MongoDB, browsers, models or configuration.

The recovery browser regression uses only `job_monitor_tests`, synthetic personal data and a loopback page, with employer transport blocked. The portable runtime rehearsal, when present in the final evidence, uses the already installed development dependencies explicitly provisioned into a separate rehearsal installation. That demonstrates packaged entrypoints/static assets/server-worker restart on this machine, **not fresh-machine dependency installation or a native installer**. The pristine payload-only installation is retained separately. No production restore, new employer authorization, production schedule activation or persistent service is part of this target.

For a failed verification, inspect the logs in the exact `evidenceDirectory` recorded by `C:\Work\Job_Monitor\.local\verification.json`; correct the issue and rerun all affected checks. Package only after a successful complete stable-source verifier. Tests sharing the replica-set test database must run sequentially; system tests deliberately restart the project-owned MongoDB container. Do not run them while relying on a development server.

## External acceptance gates — still open

Later local implementation is documented in `C:\Work\Job_Monitor\docs\Collection-search-and-privacy.md`: whole-collection title search, unreported/oversized job exports and resume-workspace locking. The accepted three-run archive/validation still identify their original revision; continuation changes require separate stable-source verification and fresh release paths, not resealing historical artifacts.

| Gate | Required decision/resources | Acceptance still needed |
| --- | --- | --- |
| Native Android/iOS/macOS/Windows clients | Platform priorities, confirmed framework/toolchains and devices; React Native is planned, not installed | Native implementation, OS credential providers, packaging, accessibility and real-device tests |
| Employer-page autofill | Trusted isolated browser/native host and bridge design; permitted ATS test scope | Actual page hosting/navigation, field mappings, fresh per-page consent and device/security acceptance; manual preparation is not integrated autofill |
| Email/mobile push | Chosen providers, actual destinations, accounts and securely supplied credentials | Provider retries/idempotency/receipts, real delivery and recovery acceptance |
| Production employer coverage | Explicit named employer/tenant/path scope, permission and sustained budgets/data sources | Live coverage, pagination/count/evidence quality and unresolved/unsupported platforms; no universal completeness claim |
| Supported subscription AI | Chosen supported connector, account registration/consent and credential-security design | Actual integration and provider/account acceptance; isolated experiments are not production sign-in |
| Distribution/deployment | Signing credentials, target platform matrix, update/recovery policy and clean machines | Signed installers/updaters, fresh-machine bootstrap and production-scale/cross-device recovery |
| Independent security | Independent reviewer, scope, devices and deployment environment | Threat-model, remote-access, privacy/credential and release-security review; fixture tests do not substitute |

No useful fixed number of additional runs can be promised for these gates without their dependencies. Continue available implementation and regression work without artificial approval stops; ask only when a real decision, authorization, credential or unavailable environment blocks further safe work. The complete workstream register remains `C:\Work\Job_Monitor\docs\Project-completion.md`.