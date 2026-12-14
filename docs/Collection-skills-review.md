# Collection-wide local skills review

This post-RC continuation makes deterministic skills review traversable across current observations and a selected saved public-inventory run. It does not authorize employer requests, activate schedules, deliver reports or connect models/providers. Historical acceptance evidence remains unchanged; the new source requires its own verification.

## Dashboard

In **Resume & skills**, **Analyse observed jobs** starts an unfiltered current-observation review. **List saved inventory for skills review**, select **Skills review inventory**, then **Analyse selected collected inventory** reviews that run's saved jobs, including nonmatches and historical cycles even when no report was delivered. The run selector uses the existing latest-100-run list; it is not complete inventory-run history.

**Filter skills review job titles → Search all skills review job titles** applies the existing literal case-insensitive title substring policy (100 printable characters, trimmed; not regex, description or semantic search). **Next skills review jobs** preserves the applied search and replaces displayed analyses rather than growing the DOM. **Restart unfiltered skills review** starts over. Editing a title draft alone does not change the applied filter.

Each page holds at most 20 complete analysis DTOs, ordered by descending `(lastSeenAt, _id)`, with a serialized byte budget below the existing 1.5 MiB owner-page budget. DTOs contain literal skills/evidence, conditional suggestions, confirmed overlap and matching status, not full descriptions, fetched evidence or contact values. An oversized stored description can still have a small complete analysis: the entire description is inspected, not shortened to create evidence. These DTOs are not substitutes for the complete job/JSONL exports. An analysis DTO that itself exceeds the budget fails explicitly rather than being shortened/skipped.

Statistics stream records in cursor batches of one, retaining distinct IDs and finite taxonomy counters, not thousands of full descriptions or per-job date arrays. They scan at most the latest **10,000 matching stored records**, with an explicit partial flag when another exists. This statistics cap does **not** cap analysis navigation or title search: later jobs remain traversable. A narrow title search recomputes its own denominator. Observation statistics deduplicate canonical identity; inventory statistics use stored job identity within one run, not identities across runs or report snapshots. Duplicate observation identities use the newest encountered record; the in-memory compatibility helper keeps its existing last-input-wins behavior before accumulation. This is not an upgrade/migration or a whole-market/employer completeness claim. A single stored record can still be large; streaming bounds retained full-record batches, not process RSS or all driver buffering. Database execution budgets are five seconds per cursor and can fail on large/unindexed collections; this is not an end-to-end CPU/request deadline.

Statistics/analysis reads and resume reads are **not atomic snapshots**. Rescans can move records, deletion can invalidate anchors and concurrent resume edits can change later pages. Restart after changes. The saved resume revision is shown: unsaved editor drafts never silently affect matching. Disabling matching remains respected; literal mentions are not proof of requirements, qualification or experience and never change publication eligibility.

Both observation and collected analyses can request evidence-linked saved-resume recommendations. Collected recommendations are scoped to the selected run/profile and use the same literal, no-fabricated-experience policy. The local-model job-review action remains observation-only; no collected job is silently sent to a model. No resume, contact or analysis cache is written by these read endpoints.

All these controls live inside the existing hidden-page-locked resume workspace. Hiding unmounts analysis pages, selected inventories, search drafts and decrypted recommendations. Explicit reload starts a new session; delayed analysis/recommendation responses cannot repopulate it. Synchronous action locking prevents overlapping workspace button actions. This does not recall already dispatched requests or guarantee browser/OS memory erasure.

## Authenticated owner endpoints

- `GET /api/v1/profiles/:id/analysis?title=ENCODED_LITERAL&before=OBSERVATION_ID`
- `GET /api/v1/inventory/:id/analysis?title=ENCODED_LITERAL&before=COLLECTED_JOB_ID`
- `GET /api/v1/inventory/:id/resume-recommendations?jobId=COLLECTED_JOB_ID`

The existing observation recommendation endpoint is unchanged. Unknown/duplicated fields, malformed input and foreign/nonmatching anchors are rejected. Cursors are existing record IDs bound by lookup to profile/run/applied title, not signed snapshot/session tokens. Existing owner authentication/Host/origin/no-store protections apply; no device permission is expanded.

## Validation and scope

Regression coverage uses the dedicated replica-set test database and loopback Chromium with synthetic jobs/resumes. It exercises more than 200 analyses, literal punctuation, search-preserving continuation, foreign anchors, historical/unreported collected jobs, saved-revision recommendations, 10,003 observations including a later oversized description, mobile rendering and delayed-response hiding/reload. Run affected tests sequentially, then the stable-source verifier before creating a fresh-path package. Current results belong to `C:\Work\Job_Monitor\.local\verification.json` and its immutable per-run directory, not old RC validation records.

**Local RC complete; full product incomplete.** Native clients, trusted employer-browser integration, provider/destination/authorization decisions, signing/clean-machine distribution and independent security acceptance remain tracked in `C:\Work\Job_Monitor\docs\Project-completion.md`.