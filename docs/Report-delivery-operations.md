# Owner report history and local delivery operations

## Delivered in three-run continuation, run 1

This is integrated into the existing authenticated loopback dashboard, not a new native client or external notification provider. **Reports**, **Public inventory** and **Delivery** now provide whole-record history/detail navigation and complete stored-report JSONL downloads. Unknown publication time and first-observed discoveries remain separate from verified-publication matches.

### History and detail navigation

- Legacy history: `GET /api/v1/profiles/:id/reports?before=REPORT_ID`.
- Ready inventory history: `GET /api/v1/profiles/:id/inventory-report-history?before=REPORT_ID`.
- History uses descending `(createdAt, _id)`, at most 50 summaries and a serialized UTF-8 byte budget. `nextCursor` is the **last emitted** report ID, even when the byte budget is reached before 50 records. An anchor must belong to the selected profile and family; building inventory is excluded. This is traversable history, not an atomic snapshot over deletion or new reports.
- Legacy detail: `GET /api/v1/reports/:id?after=VERIFIED_JOB_ID&discoveriesAfter=DISCOVERY_ID`. The two record families have independent ascending-ID cursors: `nextJobsCursor` and `nextDiscoveriesCursor`. Omitted cursor starts that family at its first page. Each page contains up to 20 whole records from each family, with a 700 KiB budget per family and a 1.5 MiB final JSON cap. Metadata over 128 KiB fails explicitly. The former silent 4,000-job/200-discovery cutoffs are gone.
- Inventory detail retains its existing `after`/`nextCursor` contract and at most 100 records, now with a 1.5 MiB whole-record byte budget and report-bound cursor validation. Dashboard continuation replaces the rendered job page rather than growing the DOM indefinitely. Inventory collection paging and run-list limits are separate unchanged contracts.
- An individually oversized record fails explicitly with an export alternative; it is never shortened or skipped. There is no promise that all reports fit in a browser detail page. Browser detail rendering acknowledges a **page**, not all report records or human reading. A previously dispatched acknowledgment cannot be recalled on navigation.
- Existing legacy `jobs`, `discovered`, and `report` fields remain, but callers must now follow cursors rather than assume one response is complete. The existing inventory run/history aggregate remains compatibility-limited; the dashboard uses `runsOnly=true` and the dedicated cursor history instead.

### Complete downloads

`GET /api/v1/reports/:id/export` streams report metadata, every stored verified job and every stored first-observed snapshot as JSONL. Discovery export uses the immutable discovery listing when present, not the current changed observation. Inventory uses its existing `/api/v1/inventory-reports/:id/export` route. Both are owner-only; neither export acknowledges rendering or external delivery.

The dashboard passes the owner token only in an Authorization header, never a link/query/storage field. The browser download buffers at most **64 MiB**, has a **60-second deadline** and publishes no partial file on failure, cancellation or scope change. Tab/profile/disconnect/pagehide changes abort or invalidate download publication. Larger exports require a trusted authenticated streaming client. Exports contain owner report data; inventory export includes its saved profile and analysis as before. Save only to an appropriate private location. These are not device DTOs or public sharing links. Server-side stream errors may leave a partial response in a third-party client; that client must treat failed transfers as incomplete. Existing native streams/cursor cleanup are used, not a new bulk-memory server export.

## Delivery workspace and recovery

`GET /api/v1/profiles/:id/delivery-status?family=legacy|inventory&before=REPORT_ID` exposes one profile/family page of sanitized local metadata:

- **local-record-only:** the legacy outbox's pending/sending/sent/failed status, attempts, retry time and idempotent record-sink timestamp. A `sent` record is not a JSONL file, email or push.
- **local-jsonl-file:** pending/writing/file-ready status, attempts, retry time and filename/byte-count/SHA-256 receipt. File metadata records a previous local write/readback; this panel does not continuously check that the file still exists or matches.
- Browser acknowledgment is displayed independently. Lease tokens, owner tokens, raw filesystem errors, saved profile/resume/contact values and job descriptions are excluded from the delivery-status DTO.

An explicit review, unchecked-by-default consent and `POST /api/v1/profiles/:id/delivery-retry` queue one local-only retry using `family`, `reportId`, `expectedAttempts`, `expectedRecoveryRevision`, and `confirmed: true`. The conditional database update requires the exact current profile/report/state/counters. Two approvals for one revision allow at most one update. A stale approval conflicts, including after a later retry cycle; refreshing is required. Hiding/changing the scope discards displayed approval, and a synchronous review-generation fence prevents dispatch from an old UI review. After dispatch, hiding cannot retract a queued update.

- Legacy retry is available only for terminal failed intents. It resets the current five-attempt cycle and increments the recovery revision; the revision retains the number of explicit recovery cycles, not a full attempt audit log. Normal bounded exponential retries and report deduplication remain unchanged.
- Inventory early retry requires a ready/pending report with a recorded write error, no token and no live lease. It clears the error and advances retry time to now, preserves cumulative attempts and increments the recovery revision. It does not overwrite file-ready success or take over writing/active work. Existing automatic inventory backoff remains in place.
- The legacy local record sink now checks ownership through a conditional transactional write before committing its receipt; expired/replaced holders cannot write receipts. Completion also requires the live lease. This does not make an injected/external provider atomic or exactly-once.
- Recovery does not start a worker, contact employers, rescan/rebuild reports, acknowledge browser receipt, configure providers, change schedules, copy secrets or activate a service. A running/explicitly started worker performs eligible local delivery on its next tick. A missed response can mean an update was already queued: **refresh before trying again**.
- Offline backup-v1 inventory is unchanged. Restore advances legacy/inventory recovery revisions, invalidating prior approvals. Unsent legacy intents remain failed until fresh explicit recovery; inventory file claims/errors/attempt state are reset under the existing local-regeneration policy. Restored schedules/research/inventory remain inert as documented in `C:\Work\Job_Monitor\docs\Backup-recovery.md`.

## Verification and remaining acceptance

Unit tests cover multibyte bounds, whole-record failure and cursor syntax. Real database tests traverse tied-time history beyond 100 records, 4,001 verified jobs and 201 discoveries, complete exports, cross-profile/family cursors, failed/concurrent/stale recovery, active/expired lease fencing and offline restore. Real Chromium tests cover both report families, actual JSONL downloads, 390 px layout, no URL/storage tokens, pagehide/profile/tab invalidation, failed downloads and fresh retry consent. Fixtures are synthetic; no new employer traffic or external provider acceptance is involved.

Evidence for this block is captured in `C:\Work\Job_Monitor\.local\three-run-one-block`. Initial focused failures remain separate from final verifier evidence. Local-model reviews are advisory, have limited reads and can fail or make unsupported claims; they do not replace tests or independent review. Historical archives, evidence and prior installation rehearsals are preserved; new releases/installations use fresh paths.

Email/mobile push still need a chosen/configured provider and destination, secret storage/consent, provider-specific receipts and real delivery acceptance. Native apps, trusted employer-page autofill host, production discovery/provider accounts, signing, real-device tests and independent security review remain open. This block is useful product integration, **not full project completion**.