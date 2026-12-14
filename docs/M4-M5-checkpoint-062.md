# Checkpoint 062: bounded employer pilot and ancestor-bootstrap experiment

This is a partial M4/M5 continuation, not milestone completion or security acceptance. Paths below are relative to `C:\Work\Job_Monitor`; historical checkpoint-061 evidence is preserved. The machine clock reported **October 29, 2026**, although supplied environment context said October 28. Pilot UTC timestamps are authoritative observations, not a correction to historical checkpoint dates.

## Authorization and live observations

The owner's “then keep live employer request” was taken as approval of the already proposed Amazon/Siemens public-read pilot only: 10 GET attempts and 10,000,000 completed response-body bytes per origin. No blanket approval of imported candidates, login, applications, resume sharing, schedules, Search downloads or account connection was inferred.

Executed once per named origin on October 29, 2026:

| Origin | GET attempts | Completed body bytes | Distinct parsed jobs | Explicit US-remote evidence |
|---|---:|---:|---:|---|
| `https://www.amazon.jobs` | 10 | 854,746 | 90 | Unknown for all 90 |
| `https://jobs.siemens.com` | 10 | 9,825,133 | 5 | Unknown for all 5 |

Amazon used the selected US software-engineer query; all 90 advertise US locations, and 10 repeated observations occurred across two bounded passes. Siemens used an unfiltered public search; only two of the five parsed jobs advertise US locations. Neither sample establishes employer-wide, role, DFW, current-hiring or remote coverage. Date-only publication observations do not establish the three-hour freshness condition. Siemens's per-discovery 8 MB transport ceiling caused partial/blocked coverage; the pilot's larger cumulative cap did not remove that stricter existing limit. No more employer reads were issued after these pilots.

Exact audits and full parsed results: `C:\Work\Job_Monitor\.local\checkpoint-062\pilot-amazon-4f96797a-164a-42e9-b844-ae8e31227380` and `C:\Work\Job_Monitor\.local\checkpoint-062\pilot-siemens-cdbd924c-f92f-4b17-9f93-cde630733bbe`. These are local evidence files, not imported monitoring approvals. The initial live run preceded subsequent denial-stop hardening and dashboard/service additions; those later changes were tested with synthetic transport and were **not rerun against employers**.

## Application changes

- `C:\Work\Job_Monitor\packages\research\src\employer-pilot.ts`: named-origin sources, shared pilot budgets across passes, durable pre-dispatch audit callbacks, response hashes and conservative review labels. Low-level HTTPS transport supports a remaining-body ceiling. Denials, redirects, unsupported responses, network failures and audit failures stop further pilot dispatch; no fallback origins/browser.
- `C:\Work\Job_Monitor\packages\research\src\employer-pilot-service.ts`: MongoDB audit/result persistence, profile-scoped latest-ten retrieval, durable global exclusion lock and idempotent request keys. Interrupted locks never automatically expire or restart. Manual reconciliation after an interruption remains an operational limitation; do not blindly delete a lock while an owner may be running.
- `C:\Work\Job_Monitor\apps\server\src\employer-pilot.ts`: authenticated strict-schema GET/POST routes. `C:\Work\Job_Monitor\apps\web\src\EmployerPilot.tsx`: fresh explicit named-employer consent, saved uncertainty/provenance, same-key status checking and separate preparation for a newly consented run. Loading/refreshing results never requests an employer. No automatic jobs/source/profile/schedule import.
- `C:\Work\Job_Monitor\scripts\employer-live-pilot.mjs`: opt-in standalone runner with unique audit directories. Each separate invocation is a new pilot, not resumable authorization; do not rerun merely because coverage is partial.
- `C:\Work\Job_Monitor\scripts\employer-pilot-replay.mjs`: already-fetched observations replayed into fresh uniquely identified profiles in the existing dedicated `job_monitor_tests` database. Only the configured loopback MongoDB TCP port is allowed. It never invokes discovery or deletes existing records. Repeat-report and observation deduplication passed for both saved samples. Normal test cleanup may later remove replay records; the JSON evidence remains.

The replay initially failed on URI format, the all-network-denied SDK guard, normalized socket argument handling, then restricted database permissions. No permissions were broadened. The eventual successful replay used the existing test database, not a new database or the application database. These failed attempts are not successful acceptance evidence.

## Native experiment, not a production credential store

`C:\Work\Job_Monitor\scripts\native-storage-spike\probe.cpp` now walks one directory component at a time relative to held handles, starting with a fixed NTFS volume handle. It validates and pins every ancestor without delete sharing, rejects reparse points, noncanonical components and unsafe ancestor mutation grants, and supplies the protected final directory descriptor at creation. Ancestor/root checks repeat before leaf operations and replacement. The previous deliberately accepted ancestor-junction case now requires refusal before DPAPI decryption. Additional tests cover unsafe delete-child/write-DACL/write-owner/write-attribute grants, all-ancestor rename pinning and benign sibling creation. Build output moved to `C:\Work\Job_Monitor\.local\checkpoint-062`; old executable/evidence remains untouched.

Trusted ancestor principals include the current process SID, SYSTEM, Administrators and the fixed TrustedInstaller service SID. This is a stated trust model, not proof against those principals or malicious same-user code. No second-user adversarial acceptance, power-loss recovery, production lifecycle journal, secure deployment/signing or SDK transaction seam was delivered. The fixture-name guard is not a sandbox. The application still does not load this executable or connect a ChatGPT account.

Chronology: Microsoft documentation reads during this continuation occurred after native edits/tests. No before-implementation research claim is made. Handle-relative and no-reparse flag documentation does not by itself establish secure user-mode behavior or race freedom; the component walk and held-object checks are experimental and require independent review. A prior commentary citation used unavailable reference IDs; it is not provenance. Local evidence and successful retrieved documentation, not that citation, govern this record.

## Validation and remaining acceptance

The final machine-readable record is `C:\Work\Job_Monitor\.local\checkpoint-062\validation.json`, with `C:\Work\Job_Monitor\.local\checkpoint-062\final-verified.json` only after successful final verification. Do not infer completion from preliminary test logs. Native, isolated SDK/model/lifecycle assertions include deliberately reproduced historical SDK blockers and remain distinct from security acceptance.

M4 remains blocked on production Windows storage/SDK integration and separately authorized interactive account/capability checks and native Search benchmark. M5 remains incomplete: the large candidate backlog is not qualified, live pilot coverage is partial, remote eligibility is unknown in these samples, and broader permitted datasets/geographies remain unresolved. M6/M7 were not started.