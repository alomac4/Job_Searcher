# Job_Searcher

Job Monitor searches employer sites for new openings, checks job descriptions against saved searches and helps you prepare applications. The Windows desktop app hosts the server for the optional Android client.

## Getting started

Use Node.js 24 and pnpm 10.12.4. From the repository root in PowerShell, install the shared dependencies and then the desktop dependencies.

```powershell
pnpm install --frozen-lockfile
Set-Location sample-app
npm.cmd ci
npm.cmd test
npm.cmd run desktop
```

See the [desktop and Android guide](sample-app/README.md) for packaging, phone pairing and AI settings. To populate a fresh installation, follow the [DFW employer research guide](research/dfw-employers/README.md) and use **Settings → Reload employer research**. The repository excludes generated search data, credentials, personal resumes and application profiles.

## Job Monitor — M4/M5 continuation

Collection skills review now adds traversable observation/collected-inventory analyses, literal title filtering, streamed bounded statistics and saved-resume-revision recommendations. Usage and explicit statistics/non-snapshot/privacy limits: `C:\Work\Job_Monitor\docs\Collection-skills-review.md`.

Post-RC continuation adds collection-wide literal title search, complete current-observation/collected-inventory JSONL downloads (including unreported/oversized jobs), and whole-resume-workspace hidden-page locking with fresh reload/consent. Usage, API limits and privacy boundaries: `C:\Work\Job_Monitor\docs\Collection-search-and-privacy.md`. Historical three-run local RC acceptance remains preserved; this is additional product work, not full-product completion.

Run 2 adds whole-record **Jobs** navigation beyond the old 200-observation limit, bounded collected-inventory pages, a contact-edit-and-return application-preparation flow, hidden-page contact-editor locking and connection-generation fencing across same-token reconnects. Usage and limits: `C:\Work\Job_Monitor\docs\Client-lifecycle-and-preparation.md`. This remains the existing local dashboard, not native-client/autofill or external-delivery acceptance.

Owner **Reports**, **Public inventory** and **Delivery** now offer cursor history, whole-record byte-bounded detail pages, complete JSONL downloads and profile-scoped local delivery/retry operations. A local sent/file-ready record or browser page acknowledgment is **not email/mobile push delivery or proof of human reading**. Recovery requires fresh explicit revision-bound confirmation and does not start workers or repeat employer requests. Usage, API compatibility changes and limits: `C:\Work\Job_Monitor\docs\Report-delivery-operations.md`. This is run 1 of the requested three-longer-run local release-candidate target, not a full-product completion claim.

Bounded local source-review subagent tools: `C:\Work\Job_Monitor\docs\Subagent-tools.md`. Whole-project delivery and remaining work: `C:\Work\Job_Monitor\docs\Project-completion.md`. These tools delegate separate local-model reviews; they do not make the native-client/autofill roadmap complete or add tools to the host chat environment.

DFW test continuation: `C:\Work\Job_Monitor\docs\DFW-test-scope.md` documents the explicit Arlington 50-mile/US-remote test preset, authorized local embedding model, region-only Overture Places acquisition and review/import limitations. It does not equate the circle with the entire metro or enable monitoring automatically.

The dashboard now includes **Resume & skills** and **Employer research**. See `C:\Work\Job_Monitor\docs\M4-M5-design-and-usage.md` for local PDF/DOCX review, encrypted resume storage, evidence-based skill statistics, optional local embeddings/model actions, confirmed green geographic scope, multi-location uncertainty and durable candidate research. Public geographic research and local models are explicit opt-in; no source/schedule is enabled automatically. ChatGPT/Claude subscription connections and broad sustained geographic backend remain unfinished capability/authorization work, not implicitly supported. Historical M2/M3 sections below describe that earlier checkpoint; this continuation document supersedes their statements that resume/business research are entirely absent. No exhaustive coverage claim.

## Historical M2 hybrid monitoring and M3 local dashboard

The accepted M1 workflow is retained. M2 adds bounded employer-direct static/API/isolated-browser extraction, durable pagination and recovery, explicit coverage, source health and timezone schedules. M3 adds a responsive local React dashboard for searches, jobs, reports, run controls and notification consent. This is not universal dynamic-site support or a promise to miss no jobs. Resume/local-AI and bounded research are now in this continuation; native clients, push delivery and autofill remain later milestones. Original requirements in `C:\Work\Job_Monitor\Plan.md` are unchanged. Historical acceptance scope and limitations: `C:\Work\Job_Monitor\docs\M2-M3-acceptance.md`.

**Broad production discovery is still required:** bounded geographic candidate enumeration/import/checkpointing and reviewed website research now exist. They do not establish all-business or all-remote-employer coverage. A sustained permitted dataset/backend and remote-hiring evidence remain required for the full large-research goal. Users can discover candidate websites rather than typing every URL, but must approve employer ownership before autonomous website requests. Amazon and Siemens are test employers, not a hardcoded production employer list.

## Run locally (Windows PowerShell)

The **Devices** workspace offers explicit read-only invitation/fingerprint approval/revocation with a separately confirmed expanded report scope. The manually launched TLS gateway/pinned client now support whole-description byte-bounded legacy/history/discovery and ready-only inventory pages. A Windows CurrentUser DPAPI vault, explicit offline new-file certificate re-trust and separate ephemeral-token loopback companion reader are documented in `C:\Work\Job_Monitor\docs\Device-connection.md`. Normal startup remains loopback-only; invitations do not expose a listener. No owner token is shared with devices. Installed native apps, non-Windows OS credential providers and production security/real-device acceptance remain unfinished. Historical portable ZIPs are unchanged and do not acquire later blocks.

Read-only prerequisites, unsigned portable developer packaging and trusted-digest new-directory installation: `C:\Work\Job_Monitor\docs\Portable-release.md`. Run `node scripts/doctor.mjs` for local prerequisite failures/warnings without reading private configuration contents or starting services. `node scripts/portable-install.mjs --help` describes the explicit no-overwrite operation; it does not bootstrap dependencies, copy private state or start services. A successful diagnostic/installation is not authenticated application readiness or native-client completion.

Application contact preparation is available under **Resume & skills**: separately encrypted contact fields, explicit confirmation, browser-local resume contact candidates, concurrent-edit protection and deletion. No employer page is opened or filled. See `C:\Work\Job_Monitor\docs\Application-contacts.md` for the exact supported fields, recovery and unfinished native/autofill boundaries.

Job and inventory-report cards now offer **Prepare application contacts** under **Applications**: metadata-only initial loading, explicitly selected value review and a separately confirmed, expiring one-use manual clipboard operation. No employer navigation, page filling or submission. Clipboard history can retain copied values. See `C:\Work\Job_Monitor\docs\Application-workspace.md`; this is not the unfinished native autofill integration.

Prerequisites: Node 24, pnpm 10.12.4 and running Docker Desktop with Linux containers. Dependencies include Fastify, the official MongoDB driver, React, Vite, Playwright and TypeScript; exact versions and transitive dependencies are locked. Browser extraction requires the pinned container image; local browser tests require Chromium.

```powershell
Set-Location 'C:\Work\Job_Monitor'
pnpm.cmd install --frozen-lockfile
docker pull mcr.microsoft.com/playwright:v1.64.1-noble
pnpm.cmd exec playwright install chromium
pnpm.cmd db:setup
pnpm.cmd build
pnpm.cmd start
```

`db:setup` explicitly downloads MongoDB 8.0, pins the resolved image digest in owner-restricted local state, and starts **only** `job-monitor-m1-mongo`. It publishes `127.0.0.1:27027`, uses replica-set transactions, authentication, resource limits and the dedicated `job-monitor-m1-mongo-data` volume. No existing container is reused or modified. A single node is **not** high availability. MongoDB restarts are manual, not an automatically enabled PC service.

Owner-restricted `C:\Work\Job_Monitor\.env` contains the generated API token, app MongoDB connection and separate test connection. `C:\Work\Job_Monitor\.local\database.json` contains recovery/bootstrap secrets and the pinned digest. **Do not share, print, upload or commit either file**, and do not copy credentials into reports. `.env` and `.local` contents are ignored. The application DB user can access only `job_monitor`; the test user can administer only `job_monitor_tests`. Keep Docker's administration socket private. Do not expose the database/API to LAN or change Docker networking for mobile clients in M1.

The server listens only on `127.0.0.1:3000`. Open that loopback address in your browser. The dashboard shell/assets are public locally; **all data APIs**, health and readiness require the owner bearer token. Enter `JOB_MONITOR_TOKEN` from your local `.env` file; the dashboard keeps it in page memory, not browser storage. Cross-origin clients and non-loopback Host headers are rejected. Reload/disconnect requires reconnecting. No LAN exposure/pairing is enabled. Ctrl+C stops the supervised server/worker; separate commands are `pnpm.cmd start:server` and `pnpm.cmd start:worker`. To stop/start the persistent DB without deleting data:

```powershell
pnpm.cmd db:status
pnpm.cmd db:stop
pnpm.cmd db:start
```

No cleanup command deletes volumes or reports. Do not delete `.local` or `.env` while retaining the DB: setup deliberately refuses unknown ownership/conflicting state. Keep recovery material locally protected. The bounded encrypted offline backup/empty-target recovery CLI is documented in `C:\Work\Job_Monitor\docs\Backup-recovery.md`; production-scale/cross-device recovery acceptance remains open. Docker setup uses an owner-restricted bootstrap administrator only for initial user provisioning, not for application execution.

## User-selected schedule, not every three hours

Profiles start **manual-only** with `{ "enabled": false, "intervalMinutes": null }`. The user can choose any whole-minute interval from 1 to 10,080 minutes, edit it, pause with `enabled: false`, resume, or run manually while paused. No interval is inferred from freshness. Alternatively use `{ "enabled": true, "intervalMinutes": null, "wallClock": { "timezone": "America/Chicago", "times": ["08:00", "17:30"] } }`. These are daily local HH:mm slots (maximum 24); nonexistent DST times are skipped and repeated times run once at the first occurrence. Missed slots coalesce into one catch-up run. Pausing keeps configuration but removes next-run state. Supported IANA zones use the Node runtime's timezone data; host timezone is not used.

The original requirement separately selects jobs **published within three hours of the run's reference time**. That is the current strict freshness filter, **not the scan frequency**. Exact offset-bearing publication timestamps and publication evidence are required. Unknown/relative/date-only timestamps are retained as observations but excluded from strict reports; updated/first-observed timestamps are never substituted. M1 trusts owner-attested synthetic evidence, not independently verified live-site evidence. Longer chosen intervals show coverage warnings, and missed slots after sleep/restart coalesce into one run with a gap warning; continuous coverage is not promised.

## Offline demonstration

With no other worker active, run `pnpm.cmd demo` from `C:\Work\Job_Monitor`. It creates a clearly synthetic, manual-only profile in the development DB, imports one fixture, persists a report, reconnects to MongoDB, then verifies the second report contains zero repeated jobs. Demo data is never shown as live discovery. Each invocation deliberately creates a new profile; no automatic delete/reset follows.

## API contract

Use a local CLI client with `Authorization: Bearer <local owner token>` and `Content-Type: application/json`. Read credentials locally without echoing them. No credentials belong in query strings. Examples of valid request bodies are in `C:\Work\Job_Monitor\tests\helpers.ts`; the runnable demonstration is `C:\Work\Job_Monitor\scripts\demo.mjs`.

| Method / route | Behavior |
|---|---|
| GET `/health`, `/ready` | Process information; real database readiness returns 503 during outage |
| POST, GET `/api/v1/profiles` | Create a validated profile; list up to 100 recent profiles |
| GET `/api/v1/profiles/:id` | Profile, chosen interval, coverage warnings and honest M1 estimate state |
| PUT `/api/v1/profiles/:id/schedule` | `{ "enabled": true, "intervalMinutes": 15 }`; edit or pause |
| PUT `/api/v1/profiles/:id/fixture` | Synthetic employer-direct fixture; at most 200 total listings and 2 MiB request |
| POST `/api/v1/profiles/:id/runs` | `{ "idempotencyKey": "my-unique-run-1" }`; one active run per profile |
| GET `/api/v1/runs/:id` | Run status, retries and warnings; no bulk fixture snapshot |
| POST `/api/v1/runs/:id/cancel` | Fence an active run against commit |
| GET `/api/v1/profiles/:id/reports` | Up to 100 most recent reports, including partial-source coverage |
| GET `/api/v1/reports/:id` | Durable report snapshot and new jobs |
| POST `/api/v1/reports/:id/read` | Mark report read without changing deduplication |
| GET `/api/v1/notifications` | Up to 100 minimal local delivery records, not OS/mobile notifications |

Profile source approval requires an explicit employer origin, careers path, ownership-evidence text and `approved: true`. Fixtures must include exactly one source batch (`complete`, `partial` or `blocked`) per selected source. A blocked batch contains no listings. Known boards/ATS hosts and any listing outside the exact approved origin/career path are rejected. Unknown domains do **not** establish ownership by themselves: the authenticated local owner is responsible for synthetic source attestation. This is not a general-purpose vacancy-feed import. Business directories cannot supply listing provenance. External apply URLs are checked syntactically and stored **without** GET/HEAD/prefetch/preview; they are not discovery permissions.

Synthetic imports remain offline. Live sources require an explicit `live` configuration on **every** source in the profile; mixed live/import monitoring is not supported. `live` contains `adapter` (`structured-html`, `amazon-static`, `siemens-static` or `amazon-json`), `entryUrl` and 1–10 approved `paths`. All fetched paths must also fall within the source's employer-owned `careersPath`. Origin approval is exact: distinct hosts/subdomains are distinct sources and redirects between them stay blocked even if each is separately configured. Do not approve `/` indiscriminately or treat unknown-domain syntax checks as proof of ownership.

The legacy `amazon-static` adapter remains available for explicit search/job-detail HTML inspection; use the new `amazon-json` configuration below for Amazon's actual dynamic search results. Creating a source opts its worker runs into live GETs; nothing is enabled by default. Earlier ten-GET development approvals were bounded inspections, subsequently superseded by the user's hybrid-continuation instruction—not automatically installed scheduled monitoring. No live profile has been installed in the development DB.

**Legacy static limitation:** the Amazon search HTML returned a script-driven shell without embedded job records. `amazon-static` still reports `amazon-script-search-unsupported`, not zero vacancies or successful coverage. It does not silently change adapters or load scripts. Select `amazon-json` to use the verified data endpoint. JSON-LD contract tests are synthetic evidence, not proof Amazon exposes embedded structured jobs. Even parsed static pages are `partial`: they cannot prove complete inventory enumeration. Empty/no-supported data is `blocked`, never empty-complete.

Live transport uses Node HTTPS only, validates exact origin/path on every redirect/detail/pagination destination before dispatch, rejects encoded/ambiguous paths and non-public/mixed DNS answers, and pins an approved address to the connection while retaining TLS hostname checks. There is no proxy/cookie/session/script/frame/subresource/browser support. IPv6 uses a conservative global-unicast allowlist; some legitimate networks are deliberately unsupported. Limits are 2 MB/body, 16 KB headers, 5 seconds/request (including DNS), three redirects, ten requests/source, eight pages/source, 200 listings/run and a 40-second run discovery deadline. External apply URLs are syntax-checked and stored without GET/HEAD/preview. Cancellation/lease ownership is rechecked before each dispatch and all saved progress/discovery is fenced; an already in-flight read may finish after cancellation, but cannot commit a report.

Progress stores source state, request count, elapsed duration and failure/coverage reasons. After successful extraction samples, profile estimates show measured source duration ranges and active queue count—not a guaranteed end-to-end ETA or a forecast for unseen employers. Blocked-source durations do not imply successful-search history. First-observed listings are separate observations: authenticated `GET /api/v1/profiles/:id/observations` returns up to 200 records labeled `first-observed-not-necessarily-newly-published`. Date-only, relative or modified-only dates do not qualify for strict three-hour results. JSON-LD country/location values currently must match profile strings (for example `US`, `Chicago`); no country-code/geographic normalization is claimed.

### Siemens static source and required dynamic-source continuation

The `siemens-static` adapter requires exact origin `https://jobs.siemens.com`, `careersPath: "/en_US/externaljobs"`, and explicit SearchJobs/numeric JobDetail paths. It reads static titles, labelled IDs, full description text, work mode and all advertised `locations` (country/location pairs). Existing scalar `location`/`country` fields remain readable summaries; matching checks each pair instead of silently using the first location. Values must still match profile strings; no geographic/country-code normalization is implied. Date-only "Posted since" never becomes a fabricated publication timestamp. The detail page is stored as the apply landing URL; application/account routes are never visited. Unsupported field layouts, malformed identity and unknown work modes are blocked rather than guessed. A failed detail no longer prevents other queued details from being examined within the same unchanged limits.

Saved real Siemens search/detail HTML can be replayed offline through the integrated parser without further employer requests. Such replay demonstrates real-page parsing, not current vacancy availability, US eligibility, complete inventory or permission for scheduled monitoring. Some Siemens details exceed 2 MB and remain blocked. No source was installed in the development DB.

### Amazon dynamic JSON and durable query coverage

`amazon-json` reads the actual employer search endpoint identified in its saved search bundle. Example opt-in configuration (no profile is automatically installed):

```json
{
  "adapter": "amazon-json",
  "entryUrl": "https://www.amazon.jobs/en/search.json?normalized_country_code%5B%5D=USA&offset=0&result_limit=10&sort=recent",
  "paths": ["/en/search.json"]
}
```

Source origin must be exact `https://www.amazon.jobs` or separately selected `https://amazon.jobs`, with `careersPath: "/en"`. Only this JSON route accepts `application/json`; all redirects are blocked for this adapter. Only `base_query`, `normalized_country_code[]` (three-letter source code), `offset`, `result_limit=10`, and `sort=recent` are allowed, without duplicate parameters. Entry offset must be zero. An omitted/empty base_query requests broader country inventory rather than just one title; completeness still depends on source response. `loc_query` is deliberately unsupported: inspection showed visible location text alone did not actually constrain returned geography. Parsed job countries use the advertised two-letter location code (`US`); no general country-name/ISO conversion is implemented for profile matching.

Full descriptions include both basic and preferred qualifications; truncated tiles are never used as descriptions. Numeric IDs must match employer detail paths. Every location pair is retained, including when the readable summary needs truncating. Unknown work mode is explicitly `unknown`, not guessed onsite. Apply URL is the safe job-detail landing page, not the account/application URL. `publicationObservation` preserves displayed posted_date text; no display date or updated_time is promoted to a verified timestamp. These jobs appear in the existing labelled observations endpoint and do not inflate the strict three-hour report. User-facing newly discovered/recovered notification views still need further work.

Each bounded run reads up to eight pages within the unchanged transport limits and global 200-listing cap. Its `checkpoint` stores query configuration hash, next offset, seen IDs/count, warnings and cycle state. The `discoveryStates` collection advances **in the same fenced transaction as observations/report/outbox**. Restart, cancellation or a crash before commit cannot move it ahead of durable results. Changed source configuration resets enumeration. A resumed run checks the newest page first, then continues backfill. Reaching query end starts a new cycle next run. Failed/invalid pages retain the cursor and usable observations, instead of silently skipping the page. Sources sharing a run cannot advance pagination past records excluded by the global capacity. Tracking is bounded to 10,000 IDs; reaching that bound is explicit incomplete coverage requiring partitioning, not silently dropping identities.

Reports/progress expose selected-query counts, distinct IDs, pages, rejected records and count/overlap warnings. **Even query end stays partial:** mutable offsets are not a consistent snapshot. Resumed scans reconcile up to four newest pages until overlap, persisting a reconciliation cursor under bursts and reserving backfill capacity. Explicit `live.partitions` (up to 20 country/query-preserving employer URLs with observed state/city/category filters) rotate durably; the 10,000-result/ID bounds remain explicit partial coverage, never an exhaustive employer claim. Static pending/visited URL checkpoints survive restarts and retain failed details. Transient GET failures retry twice with bounded backoff, never bypass 403/login/challenges. Source-health transitions persist transactionally and appear in dashboard alerts. Automatic business discovery remains later work.

`browser-html` runs Chromium in a non-root, sandboxed, read-only, network-none short-lived Docker container. Only approved GETs are brokered through SafeTransport; exact employer-subdomain script/data `live.resources` are explicitly approved, not wildcard CDN/ATS permission. Service workers/WebSockets/popups and non-GETs are blocked. Thirty requests/8 MB total/2 MB each and bounded deadlines apply. Real Spotify dynamic-list → employer-static-detail product smoke extracted seven jobs with full descriptions/qualifications, 75 pending details and no ATS visits. This is bounded hybrid evidence, not universal support. See the sandbox README and acceptance document. Unknown dates remain observations; first-observed report snapshots never masquerade as verified three-hour matches.

## Persistence and failure semantics

- Immutable run configuration snapshots record the selected profile revision and reference time. Synthetic imports are snapshotted at enqueue; live discovery output/progress is written by the active lease holder before atomic reporting.
- The MongoDB unique indexes enforce run idempotency, one active run per profile, and `(profileId, canonicalJobId)` report deduplication. Content changes update observations but are never new jobs. Job identity uses employer origin, approved source path and stable employer job ID; source aliases require later explicit evidence.
- A transaction commits observations, eligible report items, report, discovery checkpoints, baseline state, run completion and notification intent together. Partial/blocked sources never mark baseline complete. Empty-complete is explicit owner-attested fixture coverage, not a live-site claim.
- Workers lease runs for 60 seconds, fence stale/cancelled holders, retry at most three attempts and continue to other profiles after a failure. Live discovery is bounded to 40 seconds and does not renew a lease; if DB delays consume the lease, stale writes fail and recovery is retried. Database transaction cleanup after a killed process may delay recovery beyond lease expiry; do not interpret an expired lease as immediate release of transaction locks.
- The transactional outbox retries at most five times. The local record sink uses report ID as its idempotency key; report persistence never depends on delivery success. A future external provider would be at-least-once, not automatically exactly-once.
- Persistent queues coalesce missed slots and allow one active run per profile. A schedule requires either a synthetic import or explicitly opted-in live configuration for every source. The API is single-owner and loopback-only; multi-user authorization is not implemented.

## Validation

Local release-candidate behavior, operating references and the still-open external acceptance gates are listed in `C:\Work\Job_Monitor\docs\Local-release-candidate-handoff.md`. Completion of the three-run local target does not mean native clients, trusted employer autofill, external notifications or the full product are complete. Run `node C:\Work\Job_Monitor\scripts\verify.mjs` for the sequential complete verifier; it refuses source changes during testing and retains logs in a fresh per-run evidence directory.

Local recovery operations are documented in `C:\Work\Job_Monitor\docs\Backup-recovery.md`. The encrypted offline CLI refuses existing archives/keys and nonempty restore targets, requires separate backup key/original owner token, and disables consequential restored work. It is not automatic production disaster-recovery acceptance.

The browser-only contact autofill core and its unimplemented trusted/native-host boundary are documented in `C:\Work\Job_Monitor\docs\Autofill-page-agent.md`. The dashboard does not open or fill employer pages; the core's synthetic page tests are not live ATS/native acceptance.

```powershell
Set-Location 'C:\Work\Job_Monitor'
pnpm.cmd typecheck
pnpm.cmd test:unit
pnpm.cmd test:integration
pnpm.cmd test:system
pnpm.cmd audit --prod
```

`pnpm.cmd test` runs the three groups sequentially. Every group requires nonzero passing tests; integration/system tests fail instead of skipping without a real MongoDB replica set. Tests exclusively clear `job_monitor_tests`, never development data. **Do not run integration/system suites concurrently**. System tests launch and kill their own processes, and intentionally stop/restart only the labeled project DB container. Expect the crash-before-commit test to wait for abandoned transaction cleanup. Do not run these while relying on the development server. Test failure is not acceptance; see the task's numbered evidence reports for the actual final outcomes.
