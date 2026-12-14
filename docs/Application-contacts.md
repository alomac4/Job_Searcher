# Reviewed application contacts

Open **Resume & skills → Application contact profile**. Enter and review your first/last name, email, phone, city, state/region, country, postal code, HTTPS website and LinkedIn URL. Nothing is inferred from your name, skills or eligibility. Blank fields are omitted. Each edit resets confirmation; explicitly confirm again before saving.

**Review resume contact candidates for application profile** searches the current resume draft in this browser for literal email, phone and HTTPS links, with exact offsets. Selecting a candidate only changes the unsaved contact draft; it does not save or transmit it. Editing the resume invalidates the displayed candidates. Names, addresses, credentials, signatures, demographic answers, disability, work authorization and sponsorship are not inferred or supported.

Contact fields are encrypted separately from resumes in `applicationProfiles`, using the existing owner-token-based authenticated encryption and a distinct profile-bound context. No raw contact history or analysis cache is created. Resume deletion does not delete contacts, and contact deletion does not alter the resume. Delete each independently when needed. The renderer keeps drafts only in memory; changing profiles, leaving the panel or disconnecting discards them.

Saves and deletion use an expected revision to reject stale tabs. On conflict, the draft stays visible but is not saved; **Reload application contacts and discard draft** explicitly loads the latest version. Controls stay disabled until the initial read succeeds. If the owner token changed, restore the original token or explicitly delete the unreadable row using its current metadata revision, then re-enter contacts. No silent overwrite or decryption fallback exists.

## Local owner API

- `GET /api/v1/profiles/:id/application-profile`: fields, revision and update time, or nulls when absent.
- `GET /api/v1/profiles/:id/application-profile/metadata`: revision and update time only, including when the encrypted value is unreadable.
- `POST /api/v1/profiles/:id/application-profile/selected`: confirmed, current-revision-bound selection; only exactly selected saved fields returned. Manual application preparation is documented in `C:\Work\Job_Monitor\docs\Application-workspace.md`.
- `PUT /api/v1/profiles/:id/application-profile`: `{ fields, confirmed: true, expectedRevision }`; null revision only for first creation.
- `DELETE /api/v1/profiles/:id/application-profile`: `{ expectedRevision }`.

The existing loopback Host/Origin checks, owner authentication, no-store response headers and restrictive CSP apply. Schemas reject extra fields and unconfirmed saves. No destination, employer authorization, schedule, account sign-in, model call or external request is created by these routes.

## Not yet native autofill

This delivers reviewed data preparation, not the complete M7 workflow. No embedded browser or browser extension is installed, no application URL is fetched, no fields on employer sites are populated, no page transitions are automated and no application is submitted. Secure native pairing/transport, reviewed per-origin/page mapping, explicit user-directed filling, sensitive-input safeguards and device/site acceptance remain separate work. No React Native dependency was added.

## Validation

`C:\Work\Job_Monitor\tests\unit\application-profile.test.ts` covers the allowlist, limits, normalization, unsafe URLs and unsupported/sensitive fields. API/service integration tests cover ciphertext, reconnect, token/profile-context isolation, schema/auth/Origin rejection, simultaneous edits, stale deletion and unreadable-data recovery. Playwright dashboard tests exercise explicit candidate acceptance, confirmation reset, save/reload/delete, stale-tab draft retention, mobile layout, no browser storage, no external requests and disconnect cleanup using synthetic contacts only.

The same continuation also isolates inventory-file delivery failures in the monitoring worker: a failed directory write retains its persistent retry/backoff but no longer prevents unrelated monitoring runs or independent outbox delivery. This is covered by `C:\Work\Job_Monitor\tests\integration\inventory-delivery-recovery.test.ts`.

Run the full sequential verifier with `node C:\Work\Job_Monitor\scripts\verify.mjs` from the workspace. The original contact block under `C:\Work\Job_Monitor\.local\application-contacts-block` is historical: do not rerun its collector over that directory. Current manual-workspace evidence belongs in a new block, preserving previous verifier/receipt snapshots. Local-model reviews cover only their recorded source snapshots, not later changes.