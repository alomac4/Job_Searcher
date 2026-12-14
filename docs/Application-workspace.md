# Manual application preparation — not native autofill

The dashboard now has an **Applications** tab. On an observed job, historical report job, collected public-inventory job or public-inventory report job, select **Prepare application contacts**. This transfers only the chosen job ID, title and HTTPS application destination into a local preparation panel. It does not open the link, fetch an employer, embed a browser, write a form or submit anything. The destination is listing evidence, not independent proof of employer ownership or application safety.

## Review and manual copy

Run 2 adds **Edit saved application contacts** and **Return to application preparation**. The chosen job stays in memory; selected values, fields and consent do not survive the round trip. The editor deliberately reads all saved supported fields, then locks/clears on hiding until explicitly reloaded. Jobs can now be selected beyond the old 200-observation cap, using whole-record cursor pages. Connection generations reject responses from a prior connection even when reconnecting with the same token. Full behavior and limits: `C:\Work\Job_Monitor\docs\Client-lifecycle-and-preparation.md`.

1. First save your reviewed contacts under **Resume & skills → Application contact profile**. This existing editor deliberately reads all supported saved contact fields for owner editing; it is not the selected-only review endpoint.
2. Choose a job and select **Prepare application contacts**. The panel loads only the contact revision/update metadata. It does not request saved values automatically. With no saved contacts, it explains how to prepare them; it does not invent missing answers.
3. Select one or more of the ten supported contact fields. No selection is prechecked. Confirm the disclosure to request only those saved values. Missing saved values fail the review rather than silently falling back to all fields or returning a partial selection.
4. Inspect the exact selected values. The review is browser-memory-only, bound to the chosen profile, saved revision and selected application target. It expires after two minutes. There is no employer page generation in this manual workflow because no employer page is loaded.
5. Separately approve clipboard sharing, then press **Copy reviewed [field]**. The client rechecks the contact revision immediately before dispatch. Only that value is passed to the browser clipboard API. Every attempt consumes the whole review—including stale data, missing clipboard support or denied/uncertain writes. Another value needs another review. There is no automatic retry, legacy clipboard fallback or clipboard read/clear.
6. Use the value manually outside the panel if you choose. Clipboard history and other apps may read or retain it. Pasting into a real employer page may transmit it immediately through page scripts. The panel cannot prevent this, revoke an already dispatched clipboard write, erase external copies or verify application success.

Changing the selected fields resets disclosure and revokes approval. Reloading contact metadata, clearing the application, leaving the tab, switching profiles, disconnecting, hiding the page or reloading discards the selected-value review. Pending reads and metadata/clipboard results are fenced so they cannot create fresh approval after cancellation. A cancellation cannot recall data already returned by the server or an OS/browser write already dispatched. The client rechecks metadata, but there is no atomic lock across a separate database process and the system clipboard.

The clipboard feature may be unavailable or refused by browser permissions, focus or transient user-activation policy. It reports failure without retrying; manually selecting a displayed value is an operator choice outside this API. Synthetic Chromium tests include a real permitted clipboard operation; this is not macOS/iOS/Android/Windows native-device clipboard acceptance.

## API and data boundary

`POST /api/v1/profiles/:id/application-profile/selected` accepts exactly:

```json
{
  "selection": ["email"],
  "expectedRevision": "current-saved-revision",
  "confirmed": true
}
```

It requires existing loopback Host/same-origin/owner authentication and rejects extra body/query properties, null or malformed revisions, empty/duplicate/unknown/sensitive selections and unconfirmed requests. A single encrypted saved row binds values and revision; the response contains **only** exactly selected fields plus revision/update time. Changed/deleted contacts return conflict; missing fields or unreadable/cross-profile/token-mismatched ciphertext return a bounded error without values. The service does not write contacts, revisions, history, reports, schedules or a disclosure log.

The owner-only contact editor GET remains available for editing. The new narrower route does not protect against an owner credential holder choosing to call that existing editor API. No owner token, contacts, privileged bridge, page script, postMessage channel or resume/model payload is passed to the application destination. CSP/Host/origin controls are unchanged, and no remote pairing or anonymous access was introduced.

## Implementation and validation

- `C:\Work\Job_Monitor\apps\web\src\ApplicationWorkspace.tsx`: explicit local review UI and lifecycle cleanup.
- `C:\Work\Job_Monitor\packages\talent\src\manual-application.ts`: browser-safe selected-only, revision-bound, expiring one-use copy coordinator.
- `C:\Work\Job_Monitor\apps\server\src\applications.ts` and `C:\Work\Job_Monitor\packages\talent\src\application-profiles.ts`: confirmed selected-value route and decryption/selection boundary.
- `C:\Work\Job_Monitor\tests\unit\manual-application.test.ts`: expiry, exact selection, target validation, cancellation before/after dispatch, replacement, returned-data mutation, concurrent commands and denied-copy consumption.
- `C:\Work\Job_Monitor\tests\integration\application-workspace.test.ts`: actual local dashboard, metadata-only default, selected values, real/mocked Chromium clipboard, stale/deleted revision, expiry, page hiding, profile/disconnect cleanup, public-inventory/report navigation and no employer traffic.

Historical report loading also now rejects late responses after tab/profile changes before rendering or acknowledging them. It cannot recall a read receipt already dispatched. Search-profile changes clear old profile-specific views immediately rather than leaving an old job actionable while new settings load.

**Remaining:** trusted native embedded browser, isolated authenticated bridge and out-of-page consent, live page mappings, per-page navigation generation, secure native pairing/transport, native clients, platform signing and live ATS/device acceptance. This manual panel is useful preparation, not the `ContactAutofillSession` connected to an employer page and not completion of M7.