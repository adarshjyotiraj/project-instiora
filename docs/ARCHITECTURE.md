# Instiora architecture

## Phase 0 topology

The pnpm workspace contains the Express API, the student and staff Vite apps, `@instiora/shared` for validation and business rules, and `@instiora/portal-ui` for the authentication screens and browser session client. The staff app uses `/staff/` as its routing base. Each portal has an install manifest, icons, and a service worker that displays an offline state. Portal requests use a same-origin `/api` path in both Vite development and Compose.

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
```

Each API process validates its environment before serving requests. Both replicas share the same institute ID, JWT secret, MongoDB, and Redis. MongoDB transactions protect first-admin creation, session rotation, successful authentication audit writes, and password changes. Redis provides shared authentication rate limits and the BullMQ password-reset queue. Mailpit receives SMTP mail in the local Compose stack.

`GET /healthz` confirms the HTTP process is alive. `GET /readyz` pings MongoDB and Redis and returns `503` when either is unavailable. Request IDs are returned in `X-Request-Id` and structured errors. Pino records HTTP status, method, and path without logging bodies, query strings, or cookies. The API can forward unexpected exceptions to Sentry when `SENTRY_DSN` is set.

## Tenant and session boundaries

One deployment serves `TENANT_INSTITUTE_ID` from its environment. Every MongoDB collection has an `instituteId`, and the institute document uses its own `_id` for that value. Authentication lookups use the configured tenant. Unique indexes scope usernames, emails, and token digests to their institute. TTL indexes remove expired session and token records, and request-time checks enforce expiration independently.

The first administrator is created by CLI with a temporary password. The password login endpoint supports username or email and uses Argon2id. Five failed password checks lock an account for 15 minutes, and Redis applies additional per-IP limits. Password login availability comes from `Institute.settings`. The student portal accepts student accounts, and the staff portal accepts teacher, admin, and staff accounts.

An access JWT lasts 15 minutes. The server verifies the tenant claim, session, active user, and credential version before resolving the current database role. A refresh session expires seven days after sign-in. Each use rotates the opaque refresh token in a transaction, and a replay revokes that session. Both cookies are host-only, `HttpOnly`, and `SameSite=Strict`. Production requires `Secure` cookies and HTTPS portal URLs. The access cookie is scoped to `/api`, and the refresh cookie is scoped to `/api/auth`.

The forced-change screen is required for temporary passwords. A password change or reset revokes existing sessions by increasing the credential version and updating session records. Reset tokens expire after 30 minutes and only their hashes are stored in MongoDB. The queue payload is encrypted and the worker delivers through SMTP with retries. Reset links use the configured public URL for the user’s portal and put the token in the URL fragment, which browsers omit from HTTP requests. Audit records cover login, failed login, logout of an active session, password changes and resets, and refresh replay.

## Phase boundaries

Phase 0 exposes authentication and health endpoints. The portals show an authenticated entry screen. Phase 1 adds academic resources, role and ownership middleware for those resources, dashboard data, and the student splash and layout. Phase 1B adds Google and Microsoft OpenID Connect, provider links, identity policy administration, and invites. The identity settings schema already holds policy defaults. Later phases add fees, communication, S3-backed uploads, campus services, and operational hardening.

Vitest and Supertest cover shared rules, authentication, CLI behavior, and API boundaries. Playwright runs both portals with the real API, a disposable MongoDB replica set, and Redis. GitHub Actions runs lint, typecheck, Vitest, a production build, and Playwright.
