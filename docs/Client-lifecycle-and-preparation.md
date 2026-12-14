# Client lifecycle and application preparation — three-run continuation, run 2

Historical run-2 behavior is recorded below. Post-RC changes supersede its current-page-only search, missing unreported/collected export alternative and resume-locking limitations: `C:\Work\Job_Monitor\docs\Collection-search-and-privacy.md`. Current title searches cover the saved collection; current-observation and collected-inventory exports include unreported jobs; hiding Resume & skills locks the whole private workspace until explicit reload. Historical evidence is not rewritten.

This block improves the existing authenticated loopback dashboard. It does not introduce a native client, employer browser, external notification provider, new employer traffic or background service.

## Whole observed jobs, including older records

**Jobs** now loads `GET /api/v1/profiles/:id/observation-history?before=OBSERVATION_ID` instead of polling the compatibility-limited observations endpoint. Each page contains at most 20 whole current observations and stays below 1.5 MiB serialized UTF-8, including response metadata. No description is shortened. A single oversized job fails explicitly; use its saved report export if one exists. An unreported observation does not acquire an export merely by being viewed.

Ordering is descending `(lastSeenAt, _id)`; the continuation is the last emitted ID, bound to that profile. Missing/deleted/foreign anchors fail instead of restarting silently. This is a live collection, not a snapshot: a rescan can move records, so restart with **Newest observed jobs** after a scan. A supporting compound index is created through the existing Store initialization. Historical discovery snapshots are not duplicated into these current-observation DTOs.

**Older observed jobs**, **Previous observed jobs page** and **Newest observed jobs** replace displayed records rather than append indefinitely. Only prior cursor IDs are kept while this view is mounted; descriptions are not retained in a page cache. The title filter is explicitly **current-page-only**, not collection-wide search. Location explanations stay beside each job and use current profile settings, not rewritten historical report decisions. Hiding, changing profile or leaving the view invalidates pending reads. After hiding, explicitly load newest again.

The older `/observations` endpoint remains compatibility-limited to 200 records. It is no longer fetched every four seconds by the dashboard overview. This block does not change the separately bounded source-health, run, device or research lists.

## Collected public inventory

Collected inventory continues to support at most 100 jobs per page, now also with a 1.5 MiB whole-record byte budget including run/matching/freshness metadata. Continuations are validated against the selected collection and profile. One oversized record fails; none is silently skipped. As with the shared whole-record report helper, its error mentions report exports; a collected nonmatch may have no stored report and therefore no export alternative.

The UI replaces the current collected-job page on continuation. Reopen **View collected inventory** to start again. Hidden-page handling also clears collected detail and collection consent. Ready report paging/JSONL export and explicit collection authorization are otherwise unchanged. Reading pages neither starts collection nor fetches employers.

## Contact editor and return flow

From **Applications**, **Edit saved application contacts** opens the existing owner contact editor under **Resume & skills**. This action deliberately loads all supported saved fields for owner editing, not the narrower selected-only disclosure endpoint. **Return to application preparation** retains only the chosen job ID/title/HTTPS destination in browser memory. No reviewed values, selected fields, disclosure consent, clipboard consent or selected-value review are carried back. Contacts are loaded into preparation only after fresh selected-only confirmation against the current saved revision.

The contact editor clears its values/draft, confirmation and resume candidates when hidden. Pending reads/saves/deletions cannot repopulate or unlock it. **Reload application contacts and discard draft** is required to edit again. A save/deletion already dispatched can still complete server-side; hiding does not undo it. The resume editor is separate and is not claimed to erase all dashboard memory on hiding.

Job targets are still discarded on profile change, disconnect or reload. Leaving preparation discards the selected-contact session. Manual clipboard operations remain expiring, separately confirmed and one-use, with no employer navigation, form filling or submission. See `C:\Work\Job_Monitor\docs\Application-workspace.md`.

## Connection lifecycle

The owner API client now increments a connection generation and aborts tracked requests on disconnect/reconnect. A response—including JSON parsing completed late—cannot be accepted by a new connection even when the owner enters the identical token again. Authentication stays in memory/Authorization headers; redirects, cookies and browser storage are not used. Top-level action errors and connection completion are also generation-fenced. Periodic overview refreshes no longer overlap each other when a request is slow. Component-level profile/view guards still apply; disconnect cancellation does not recall server mutations already accepted.

## Validation and remaining gates

Synthetic real-database tests traverse 237 equal-time observations, exercise multibyte byte-budget continuation and explicit oversized failures, and reject foreign/malformed/unknown cursors and unauthenticated/cross-origin reads. Synthetic collected-inventory tests traverse 225 jobs in Chromium with at most 100 rendered cards, plus multibyte whole-record and foreign-cursor checks. Browser tests exercise older-page application selection, edited-contact return with fresh review, hidden pending reads, contact-editor locking, same-token reconnect, 390 px layout, empty browser storage and no employer traffic. Unit tests explicitly simulate a fetch that ignores abort and late JSON parsing.

Evidence and portable installation rehearsal for this run use fresh paths under `C:\Work\Job_Monitor\.local\three-run-two-block`, separate from run 1 and earlier evidence. Focused initial failures remain distinguishable from final verification. Tests and integrator source inspection are not independent security review or real-device acceptance.

Run 3 remains final local regression/recovery/install rehearsal and external-acceptance handoff. Native apps/toolchains, a trusted employer browser/bridge, signing, provider accounts/destinations and actual external delivery, sustained employer coverage and independent review remain open. Three runs are a local release-candidate target, not full-product completion.