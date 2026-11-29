# Instiora architecture

## Deployment topology

The pnpm workspace contains the Express API, the student and staff Vite apps, `@instiora/shared` for validation and business rules, and `@instiora/portal-ui` for common authentication, layout and profile screens. The staff app uses `/staff/` as its routing base. Each portal has an install manifest, icons, and a service worker that displays an offline state. Portal requests use a same-origin `/api` path in both Vite development and Compose.

```mermaid
flowchart LR
  Browser --> Gateway[Nginx gateway]
  Gateway -->|/| Student[Student web]
  Gateway -->|/staff/| Staff[Staff web]
  Gateway -->|/api and probes| API1[API instance 1]
  Gateway -->|/api and probes| API2[API instance 2]
  API1 --> Mongo[(MongoDB replica set)]
  API2 --> Mongo
  API1 --> Redis[(Redis)]
  API2 --> Redis
  API1 --> SMTP[SMTP]
  API2 --> SMTP
  Browser -. presigned uploads and downloads .-> Storage[(Private S3 bucket)]
  API1 --> Storage
  API2 --> Storage
```

Each API process validates its environment before serving requests. Both replicas share the same institute ID, JWT secret, MongoDB, and Redis. MongoDB transactions protect first-admin creation, session rotation, successful authentication audit writes, and password changes. Redis provides shared authentication rate limits and the BullMQ password-reset queue. Mailpit receives SMTP mail in the local Compose stack.

`GET /healthz` confirms the HTTP process is alive. `GET /readyz` pings MongoDB and Redis and returns `503` when either is unavailable. Request IDs are returned in `X-Request-Id` and structured errors. Pino records HTTP status, method, and path without logging bodies, query strings, or cookies. The API can forward unexpected exceptions to Sentry when `SENTRY_DSN` is set.

## Tenant and session boundaries

One deployment serves `TENANT_INSTITUTE_ID` from its environment. Every MongoDB collection has an `instituteId`, and the institute document uses its own `_id` for that value. Authentication lookups use the configured tenant. Unique indexes scope usernames, emails, and token digests to their institute. TTL indexes remove expired session and token records, and request-time checks enforce expiration independently.

The first administrator is created by CLI with a temporary password. The password login endpoint supports username or email and uses Argon2id. Five failed password checks lock an account for 15 minutes, and Redis applies additional per-IP limits. Password login availability comes from `Institute.settings`. The student portal accepts student accounts, and the staff portal accepts teacher, admin, and staff accounts.

An access JWT lasts 15 minutes. The server verifies the tenant claim, session, active user, and credential version before resolving the current database role. A refresh session expires seven days after sign-in. Each use rotates the opaque refresh token in a transaction, and a replay revokes that session. Both cookies are host-only, `HttpOnly`, and `SameSite=Strict`. Production requires `Secure` cookies and HTTPS portal URLs. The access cookie is scoped to `/api`, and the refresh cookie is scoped to `/api/auth`.

The forced-change screen is required for temporary passwords. A password change or reset revokes existing sessions by increasing the credential version and updating session records. Reset tokens expire after 30 minutes and only their hashes are stored in MongoDB. The queue payload is encrypted and the worker delivers through SMTP with retries. Reset links use the configured public URL for the user’s portal and put the token in the URL fragment, which browsers omit from HTTP requests. Audit records cover login, failed login, logout of an active session, password changes and resets, and refresh replay.

## Identity and invitations

The authentication settings live on the institute record. `/api/v1/identity/options` exposes the institute name and the intersection of administrator-enabled providers and server configuration. The remaining settings require an administrator session. Password sign-in, invite issuance, provider linking, and policy changes serialize against the institute's identity settings so a concurrent policy edit cannot admit a stale sign-in.

Google and Microsoft use Authorization Code with PKCE through `openid-client`. Authorization attempts live in MongoDB and expire after five minutes. Each attempt is consumed once and requires its state and a browser-bound `SameSite=Lax` context cookie. The provider adapter validates the ID token, nonce, and OAuth grant. A successful callback creates the same access and refresh cookies used for password sign-in. Google links use `sub`, Microsoft links use `tid` and `oid`, and the user and role are resolved from the database. Institutional first-link matching requires trusted provider claims and a pre-registered email. Once linked, mutable addresses do not resolve the account.

Invites grant a pre-registered user permission to link a provider under the institute's current policy. The code is random and stored as a digest. Issue, reissue, and redemption use MongoDB transactions and redemption applies the link and audit in the same transaction. Print and SMS can be used for students without a registered email address. The delivery address is never a provider identity key. Printable links use a fragment to stay out of access logs and the portal removes the fragment after reading it. Redis rate limits sign-in starts, callbacks and password reauthentication across replicas.

Managing linked methods requires a recent proof from an existing enabled method in the active session. A user must retain an enabled sign-in method. Unlinking revokes sessions created with that method and clears matching reauthentication proofs. Invite and account provisioning, policy changes, provider linking and unlinking, and rejected attempts are written to the tenant's audit log.

Changing another staff portal account's role also requires recent reauthentication. The API checks the account's sign-in methods against the destination role and preserves historical classes. One MongoDB transaction applies the role, advances the credential version, revokes sessions and pending invites, clears outstanding password-reset credentials, and records the previous and new roles in the audit log.

## Academic records and access

`/api/academics` requires an active session and enforces the temporary-password gate. Admin routes manage academic setup. Teacher routes verify slot assignment, then resolve enrollments from the slot's term, batch and subject. Student routes derive the student ID from the current session and scope timetable entries to matching enrollments. The student term picker uses `/api/academics/student/terms`, which lists enrolled terms with the newest start date first. Each lookup and aggregation is tenant-scoped. Lists return `items`, `page`, `limit`, and `total`. The student dashboard uses capped previews and links to the full lists.

Portal academic requests send the user ID and role shown in the current tab as an account precondition. The API compares these values with the authenticated session and returns `409` before processing the request if they differ. If another tab switches accounts, the stale tab reloads its session and discards its academic query cache. It leaves the rejected request unapplied.

Terms, batches, subjects, student profiles, enrollments, timetable slots, attendance, and marks use indexed MongoDB collections. Teacher accounts use the existing user collection. The attendance index enforces one record per student, slot and date. Attendance and mark writes validate dates and roster membership. Transactions pair changes with audit records and serialize dated writes against slot reassignment, enrollment changes, class schedule changes, and term edits. Enrollment windows cannot overlap for the same student, term and subject, even across batches. The API rejects term or window edits that would exclude existing records or create overlaps. The shared package supplies the status, counting and percentage rules used by attendance reports and dashboard warnings.

The administrator attendance chart shares one 30-second Redis snapshot per institute and term across API replicas. A cache miss or invalid entry loads the grouped counts from MongoDB. Batch names and pagination still come from MongoDB. Student attendance, teacher dashboards, and the at-risk list read their underlying records on request.

`/api/v1/audit` pages through institute audit events for administrators and supports an event-type filter. The handler returns explicitly selected fields and uses the event time and record ID for deterministic ordering.

## Fee ledger and communication

`/api/v1/fees` scopes student views and receipt downloads to the active student. Administrators can manage schedules and demands, record offline payments and export CSV reports. A MongoDB transaction updates the installment balance, allocates the receipt number, stores the immutable payment and receipt PDF, and writes the audit event. Payments accept an idempotency key. Reversal uniqueness prevents a second reversal of the same payment. Student and administrative balance views use the shared fee and attendance rules.

`/api/v1/communication` provides paginated publication, calendar, leave, and syllabus APIs. Publication creates its in-app alert and delivery outbox entry in the same transaction. The attendance write transaction enqueues a low-attendance alert when a student's regular subject percentage crosses the threshold. A lease shared by the API replicas schedules scans for unpaid installments. Notification recipients, read receipts, preferences, and push subscriptions are tenant-scoped. Delivery workers claim jobs from a durable MongoDB outbox and retry transient failures.

## Learning, attachments, and support

`/api/v1/learning` evaluates resources against the active user's matching term, batch, and subject. Teachers can write for assigned classes and students can submit only their own work. Grades and learning changes are audited. Paginated learning and submission lists include search and date filters where applicable.

The API grants a short-lived browser POST targeting an exact staging key, content type, and size. Completion checks the staged object and streams its bytes to a private object key with a conditional write. Attachment binding and resource writes share a MongoDB transaction. Authorized download requests issue one-minute attachment URLs. Cleanup removes expired unbound uploads and detached files. Browser uploads go directly to S3-compatible storage.

`/api/v1/support` scopes messages and replies to participants. Students see their own grievances, assigned staff see their tickets, and administrators can triage the institute's tickets. Inbox entries and thread updates are written in the same transaction. The unread badge and read state use the current user's inbox records.

## Campus services and QR attendance

`/api/v1/campus` checks the tenant's module switches on the server. The portals hide disabled modules from navigation and show an availability notice at saved URLs. Students need an active service record for library and transport data. Admin and support staff manage transport and library records. Transport resolves the requesting student's assigned stop, route, and vehicle. Library reserves copies and records status transitions in transactions. Gallery serves published albums to students and gives administrators private upload forms. The storage layer checks the staged image signature and signs short-lived image URLs after authorizing the album. The institute directory supplies contact information and links to both portals.

Teachers open QR sessions for their assigned classes on the institute's current date. MongoDB stores the session window and accepted scans. Both API replicas derive the same QR signing key from the shared secret. A scan checks the signed token, the current slot configuration, and the student's dated enrollment before recording attendance. The scan, attendance write, and audit record use a single MongoDB transaction. Teacher-entered attendance and QR scans use the same attendance logic and unique record index.

## Verification

Vitest and Supertest cover shared rules, identity, authorization, tenant isolation, concurrent writes, and campus access. Playwright runs both portals with the real API, a disposable MongoDB replica set, and Redis. Browser coverage includes the three roles with academic workflows, offline payment receipts, learning and support, transport, library, gallery, and QR scanning. GitHub Actions runs lint, typecheck, Vitest, a production build, and Playwright with disposable S3-compatible storage. Playwright also checks administrator audit access and runs axe and keyboard checks on representative screens. The [k6 profiles](../load/README.md) measure authenticated portal reads.
