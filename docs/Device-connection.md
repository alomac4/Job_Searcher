# Opt-in device connection foundation — not native-client acceptance

## Delivered boundary

The existing dashboard/owner API stays on `127.0.0.1` with its original Host, origin and owner-token checks. Never port-forward that API or copy its owner token onto another device. Creating invitations does not start a gateway, modify a firewall, activate a worker or contact employers.

An independent, explicitly launched TLS 1.3 gateway implements only:

- `POST /device/v1/enroll`: a five-minute, one-use invitation plus a client-generated 32-byte secret requests enrollment. It does **not** authorize report access.
- `GET /device/v1/session`: verifies an approved device credential.
- `GET /device/v1/reports?before=CURSOR`: up to 50 verified-publication summaries for exactly the enrolled profile, with older-page navigation. Ordering is descending creation time, then ID; `nextCursor` is the last emitted report ID.
- `GET /device/v1/reports/:id?after=CURSOR`: at most 20 whole jobs per page, with complete descriptions and an explicit `nextCursor` (last emitted item ID).
- `GET /device/v1/reports/:id/discoveries?after=CURSOR`: separate first-observed snapshots, explicitly **not necessarily newly published**. Requires the new expanded scope.
- `GET /device/v1/inventory-reports?before=CURSOR` and `GET /device/v1/inventory-reports/:id?after=CURSOR`: ready-only public-inventory report summaries/details, including description/publication/location evidence and deterministic matching uncertainty. Requires the new expanded scope. Building reports and other profiles' reports/cursors are unavailable.

The default `profile-reports-read-v1` scope stays verified-publication-only. The owner must separately select **Also include public-inventory reports** and confirm a fresh invitation to grant `profile-all-reports-read-v2`. Existing invitations/devices are never silently upgraded; migrate by creating/approving a new expanded invitation and explicitly revoking old access. Expanded DTOs exclude saved profile/resume/contact/analysis data, internal fetched evidence, file/delivery tokens and browser receipts. Matching/location explanations can still reveal search interests; the owner disclosure says so.

Only `Authorization: Device DEVICE_ID.DEVICE_SECRET` works on read routes. Owner Bearer tokens never authenticate here. The gateway has no dashboard assets, CORS, owner-API proxy, remote URL fetching, contact/resume/model access, schedules, scan controls, report acknowledgment or employer actions. The gateway requires a direct TLS socket, exact configured Host, and no Origin, cookies, browser fetch-site or forwarding headers. HTTPS test injection without a real TLS socket is refused. TLS-terminating reverse proxies are unsupported. The optional companion below is a separate local report reader, never an owner-API bridge.

The owner creates an invitation in **Devices** for an existing profile. Transfer its ID/secret to the intended client. Before approval, compare the **entire 64-character device fingerprint** with the requesting device through a trusted separate channel and enter it in the dashboard with separate consent. A familiar device name is not identity evidence. Invitation theft can consume an invitation or cause denial of enrollment, not automatic approval. Revoke a mismatched request and create a fresh invitation.

Approval lasts 30 days with no automatic refresh. Authentication checks persisted state/expiry and current owner identity every time. Revocation takes effect on subsequent checks, including a second check after report reads. It cannot recall downloaded copies or responses already dispatched; database checking and network dispatch are not atomic. Owner identity changes invalidate prior authorization, but no owner-token rotation/migration utility is delivered. An owner-token holder retains existing owner capabilities.

## Explicit developer gateway launch

Provision your own unique private key and valid certificate matching the hostname/IP, secure their files, configure reachability/firewall/VPN deliberately, and distribute the certificate and **complete certificate SHA-256 fingerprint** through a trusted separate channel. No certificate generator, tunnel, DNS service, router forwarding or firewall rule is installed. Never deploy the public synthetic test key in `C:\Work\Job_Monitor\tests\device-tls-fixture.ts`.

```powershell
Set-Location 'C:\Work\Job_Monitor'
node --env-file=.env scripts/device-gateway.mjs --confirm-read-only-tls --host 192.168.1.20 --origin https://192.168.1.20:3443 --cert 'C:\Private\JobMonitor\server.pem' --key 'C:\Private\JobMonitor\server.key'
```

These are illustrative operator-owned addresses/files, not provisioned resources. Select exactly one loopback/private IPv4 interface; wildcard/public bindings are refused. Port: 1024–65535. Certificate validity, host and matching private key are checked before listening. The script prints public connection identity, never credentials. Start the normal owner server separately for approval/revocation. The worker is not started or required. This gateway is not added to ordinary combined startup.

Use a stable reachable hostname with a matching certificate if needed. Discovery, public Internet/NAT traversal and automatic trust establishment are not implemented. Stop the gateway when unused. It uses the existing explicit local database/owner configuration.

## Developer Node client rehearsal

`C:\Work\Job_Monitor\packages\storage\src\device-client.ts` is a bounded Node HTTPS client seam, **not** native platform UI or OS secure storage. It checks certificate trust, hostname, expiry and the exact configured certificate fingerprint; no first-connection trust discovery, redirects, retries, session cache or plaintext fallback. The additional pin is not a substitute for normal identity verification. Certificate replacement requires fresh trusted certificate/pin distribution; no automatic rotation acceptance.

Prepare a private request JSON with exactly six fields: `origin`, `certificateFile` (absolute path), `fingerprint` (all 64 lowercase hex characters acquired separately from the trusted PC), `id` (owner-created device ID), `invitation` (fresh secret), `confirmed: true`. Do not put secrets in command-line arguments, screenshots, issue trackers or shared logs. Then run:

```powershell
node scripts/device-client.mjs enroll --request 'C:\Private\JobMonitor\invitation.json' --credential 'C:\Private\JobMonitor\my-device.json'
node scripts/device-client.mjs session --credential 'C:\Private\JobMonitor\my-device.json'
node scripts/device-client.mjs reports --credential 'C:\Private\JobMonitor\my-device.json'
```

Enrollment privately publishes a new credential file **before** consuming the invitation. Existing files are never overwritten. Enrollment prints the full device fingerprint for owner comparison, not its secret/invitation/owner token. Reads fail until PC approval. Failed/uncertain enrollment is not retried; a private pending file may remain for manual review. Do not reuse it for a different invitation. Delete the request/invitation file manually afterward; no secure-deletion promise. Report output can reveal job interests and should not go to shared logs.

The older developer credential file is private (Windows owner ACL/POSIX 0600), but **not encrypted**. It remains explicitly opt-in for compatibility; no existing file is silently migrated. Prefer the protected Windows workflow below. Secure parent directories and operator-supplied TLS keys too. This is not production/native credential acceptance.

## Windows CurrentUser DPAPI vault

`C:\Work\Job_Monitor\scripts\device-vault.mjs` uses the existing Windows DPAPI provider, restricted private-file publication and an exact device-purpose schema. The envelope identifies the provider and contains only ciphertext; origin, certificate, pin, device ID and secret are inside. No plaintext fallback or alternate provider is chosen automatically. Same-account malware/administrators, memory capture, compromised local browser extensions and terminal disclosure remain outside this protection. Other OS providers are not implemented.

Use the same exact enrollment JSON described above, then:

```powershell
node scripts/device-vault.mjs enroll --request 'C:\Private\JobMonitor\invitation.json' --output 'C:\Private\JobMonitor\device.vault'
node scripts/device-vault.mjs session --vault 'C:\Private\JobMonitor\device.vault'
node scripts/device-vault.mjs reports --vault 'C:\Private\JobMonitor\device.vault'
node scripts/device-vault.mjs inventory-reports --vault 'C:\Private\JobMonitor\device.vault'
```

Vault persistence completes **before** the invitation is consumed. Failed persistence cannot enroll. A failed/uncertain network enrollment can leave a protected pending file for manual review; no retry/replacement invitation is automatic. Protect/delete the plaintext invitation request manually after review; no secure deletion is promised.

Explicit old-file migration preserves the original plaintext file (including its risk):

```powershell
node scripts/device-vault.mjs import --source 'C:\Private\JobMonitor\my-device.json' --output 'C:\Private\JobMonitor\imported-device.vault' --confirm
```

All paths must be absolute, parent directories must exist, and every destination must be new. `--help` lists summary `--before ID` and detail `--id REPORT_ID [--after ID]` syntax for `report`, `inventory-report` and `discoveries`. Report output may reveal search interests; do not save it to shared logs. Provider/purpose/schema/UTF-8/encoding/size/tamper failures refuse instead of returning partial data. File-size bounds are checked before allocating content buffers.

## Explicit offline certificate re-trust

Acquire the new certificate and compare the **complete lowercase 64-hex SHA-256 certificate digest through a trusted separate channel**. A downloaded certificate, familiar hostname or failed connection is not authorization to change trust. The public `identity --origin HTTPS_ORIGIN --cert ABSOLUTE_PEM` command displays a certificate digest but does not establish trust.

Prepare a private JSON file containing exactly `certificateFile` (absolute replacement PEM path), `fingerprint` (separately compared full digest) and `confirmed: true`. Then:

```powershell
node scripts/device-vault.mjs retrust --source 'C:\Private\JobMonitor\device.vault' --request 'C:\Private\JobMonitor\replacement-trust.json' --output 'C:\Private\JobMonitor\rotated-device.vault'
node scripts/device-vault.mjs session --vault 'C:\Private\JobMonitor\rotated-device.vault'
```

Re-trust performs **zero network requests**, requires a different currently valid host-matching replacement certificate with the exact confirmed digest, preserves origin/device ID/secret, publishes only a new protected file and preserves the source. The old certificate need not still be within validity to decrypt/review it. It does not change server pairing approval, expiry or revocation; session verification is a separate manual operation. There is no TOFU/download, fallback HTTP, redirect following, automatic reconnect/retry or in-place overwrite. Changing the origin requires fresh enrollment, not this operation.

## Separate loopback companion reader

```powershell
node scripts/device-companion.mjs --vault 'C:\Private\JobMonitor\device.vault' --port 3555 --confirm-local-reader
```

This explicitly starts only `127.0.0.1:3555`, decrypts the Windows vault locally and uses the pinned TLS client against its fixed configured gateway. Open the printed loopback URL yourself and enter the independently generated local reader token printed once to the private terminal. It is **not** the owner token or device secret. The token is not embedded in HTML/URLs, persisted in browser storage/cookies or forwarded to the gateway. Do not share terminal output. No browser is launched automatically. The owner API and worker are not started by this command.

The local server checks the actual IPv4 loopback connection and exact `127.0.0.1:PORT` Host, allows only matching Origin when present, refuses cookies/forwarding/cross-site headers, and requires the ephemeral token for every fixed read route. It has no arbitrary proxy URL, owner token, enrollment, acknowledgment, application action or external navigation. Asset CSP is same-origin-only; descriptions/evidence/URLs are rendered as text, never employer HTML or active links. Limits: 120 authenticated-or-failed API attempts/minute, four concurrent reads, 1 KiB request bodies and the pinned client's existing response/time bounds. These are local guards, not independent production security acceptance.

The reader exposes legacy/inventory families, older summaries, whole-job pages and separate discoveries. Hiding/leaving the page clears token/report display and fences late responses; reconnect requires re-entering the terminal token. Explicit **Disconnect and lock reader** invalidates that local process session and fences outstanding reads; restart is required for a new token. Browser clearing/revocation cannot erase already downloaded/screen-captured data. `Ctrl+C` stops the local server. This is a browser companion on the client PC, not an installed native or mobile app, trusted employer browser, background notifier or autofill bridge.

## Persistence, recovery and limits

`devicePairings` stores domain-separated SHA-256 hashes of high-entropy invitations/credentials, fingerprint, profile scope and lifecycle metadata, not plaintext secrets. No short PIN. Enrollment and approval use conditional single-document database updates. An owner invite check limits unexpired invited/pending records to 20; it is not an atomic quota against concurrent owner requests. The owner list shows the latest 100 records, not global fleet management. Expired records remain stored but never authenticate.

The backup-v1 inventory remains unchanged: pairing authorization is explicitly known but omitted. Restore refuses nonempty targets **including pairing records in any state**. Restored servers require fresh enrollment/approval. No production restore, migration or device trust import was performed. Stop the device gateway as well as server/worker for backup/recovery.

Gateway requests have a 4 KiB body limit, 10-second request/connection settings, 10 admitted concurrent handlers and a process-local global 120 requests/minute budget. These do not provide distributed/per-device abuse protection or stop TLS-handshake exhaustion. The client has a 10-second overall timer and a 2 MiB response cap, sanitized failures and no partial-success fallback. All report pages enforce a **1.5 MiB serialized JSON budget**, including metadata/cursors/scope, and at most 50 summaries or 20 detail records. Whole records only: byte-limited pages resume after the last emitted record without shortening descriptions. One oversized record/metadata fails explicitly; it is never skipped or truncated. History is traversable, not an atomic snapshot across changing/deleted reports. Cursors must belong to the same profile/report/family.

## Acceptance and remaining work

Synthetic tests cover real loopback TLS enrollment/pinned reads, approval/expiry/revocation and read races, cross-profile denial, unchanged owner API protections, pagination, route/header/browser/proxy refusals, dashboard consent/lifecycle fencing, private no-clobber CLI persistence, restore policy, redirects and budgets. Public test TLS fixtures are time-bounded and are not deployment identity evidence. Runtime evidence timestamps are retained as observed (the environment date supplied to the agent was October 28, 2026; the runtime clock reported November 1, 2026).

The five-block continuation adds synthetic real-DB/TLS/browser acceptance for whole-record byte pages/history/discoveries, ready-only inventory scope/DTOs, protected CLI save-before-enrollment, real Windows CurrentUser DPAPI, offline new-file re-trust and exact-host/token companion/late-read locking. Advisory local-model results are not pass evidence: one report assignment failed; other assignments had limited source reads and several claims were independently rejected as source misreadings. Local-account/token-length timing speculation and a claimed optional-chain fail-open were not established vulnerabilities; the pin comparison already fails closed. Validity checks now explicitly reject nonfinite times.

Still unfinished: installed native apps and non-Windows OS credential providers, trusted native browser/bridge and actual employer autofill, real-device/LAN/VPN/certificate-rotation/recovery acceptance, independent security/abuse review, signed installers/distribution, email/push providers/receipts and sustained verified employer coverage. This foundation is **not secure production remote-access acceptance or project completion**. No employer traffic, application submission, schedule activation or production restore is required by these tests.