# Deploy Instiora

Deploy both portals behind one HTTPS origin. This guide uses a TLS edge on the same host as a private Nginx gateway, two API replicas, and two static portal containers. It uses managed MongoDB, Redis, SMTP, and a private S3-compatible bucket. The repository Compose file starts the local development stack with a single-member MongoDB replica set, local Redis and MinIO, and Mailpit. Use the separate production service definition below so the local stack's inline configuration stays out of the deployment. [Architecture](ARCHITECTURE.md) · [Local development](../README.md)

## Prepare services and ingress

- Give both APIs access to the same MongoDB replica set or sharded cluster and database. Use authenticated, encrypted connections and a dedicated database credential with the privileges to create the application's indexes and read and write its collections. MongoDB transactions are required and a standalone server fails startup.
- Give both APIs the same private Redis instance or managed endpoint with TLS and authentication. Enable persistence for the password-reset queue and use a `noeviction` policy so memory pressure cannot silently evict jobs or shared rate-limit state. Monitor memory and reconnect errors.
- Provision a private, encrypted bucket with versioning and a recovery policy for finalized `attachments/` and `photos/` keys. Give the service access to read, write, and delete the application's keys. Allow browser `POST` from the public portal origin in the bucket CORS configuration. Keep the public signing hostname browser-reachable over HTTPS, with the URL and host preserved by any storage proxy. The storage provider must support presigned POST and conditional `PutObject` with `If-None-Match: *`. Apply the staging lifecycle rule. For versioned buckets, expire noncurrent staging versions and remove expired staging delete markers. Verify in staging that the provider preserves uploaded object metadata. [Staging lifecycle JSON](../infra/storage/lifecycle.json)
- Provision a TLS-enabled SMTP relay and authorized sender. Use `smtps://` for implicit TLS or `smtp://` with a STARTTLS-capable relay. Configure SPF, DKIM, and DMARC for the sender domain. Allow outbound access to the providers you enable, including Google, Microsoft, Web Push, SMS, and Sentry as applicable.
- Terminate TLS at the public edge and send `/`, `/staff/`, `/api/`, and probe routes to the gateway. Redirect HTTP to HTTPS, set HSTS at the edge, and forward the public host. Keep API, portal container, database, Redis, and unencrypted gateway ports off public networks. The portal containers set their own Content Security Policy and allow browser requests to HTTPS storage and loopback MinIO. Preserve their security and cache headers at the edge. Pass `SIGTERM` to the API and allow at least 20 seconds for shutdown. The API stops accepting requests, closes its workers and dependency clients, and enforces a 15-second shutdown deadline. [Gateway configuration](../infra/nginx/default.conf) · [API server](../apps/api/src/server.ts)

The edge must overwrite forwarding headers with trusted values. If it proxies to the gateway, configure the gateway's Nginx `set_real_ip_from` for the edge's actual source address or narrow network and use `real_ip_header X-Forwarded-For`. Have the edge send the original client as the single `X-Forwarded-For` value. The gateway then overwrites the API's forwarding header from `$remote_addr`. The API typically uses `TRUST_PROXY_HOPS=1` in this configuration because it sees one trusted gateway and one forwarded client address. Use the actual trusted chain when your topology differs. Verify in staging that client IPs stay distinct through the edge, and that a caller-supplied forwarding header cannot change the resolved client IP. This affects shared authentication limits.

## Configure the API replicas

Inject the same settings and secrets into both replicas using your deployment secret manager. For the Compose example, inject them as literal `KEY=value` lines into an owner-readable `api.env` outside the repository and build context. Keep release metadata in a separate `release.env`. Use this public URL shape for `erp.example.edu` and replace the example hostname everywhere.

```dotenv
NODE_ENV=production
PORT=4000
COOKIE_SECURE=true
TRUST_PROXY_HOPS=1
WEB_ORIGINS=https://erp.example.edu
STUDENT_WEB_URL=https://erp.example.edu/
STAFF_WEB_URL=https://erp.example.edu/staff/
LOG_LEVEL=info
```

| Settings | Production values |
| --- | --- |
| `TENANT_INSTITUTE_ID`, `INSTITUTE_TIME_ZONE` | Preserve the institute's 24-hex-digit ObjectId and use its IANA time zone. A fresh deployment needs a new, stable ObjectId before bootstrap. |
| `JWT_SECRET` | Set the same random 32-byte hexadecimal secret on both replicas. Generate it into protected storage. Keep it available for recovery of matching password-reset queue data. |
| `MONGODB_URI`, `REDIS_URL` | Use authenticated private services and specify the application database in the MongoDB URI. When using a TLS Redis endpoint, use `rediss://`. |
| `SMTP_URL`, `SMTP_FROM` | Configure a working relay and verified sender for reset mail, optional alert mail, and email invites. |
| `S3_BUCKET`, `S3_REGION` | Set the private bucket and its region. Use the AWS credential chain or configure both `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. |
| `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_FORCE_PATH_STYLE` | Set the HTTPS service endpoint for compatible storage and the HTTPS browser signing endpoint when it differs. Enable path style if required by the provider. For standard AWS endpoints, the SDK can derive both URLs. |
| `GOOGLE_OIDC_*`, `MICROSOFT_OIDC_*` | Set the client ID, secret, and redirect URI for each enabled provider. Configure the corresponding institute policy after bootstrap. |
| `VAPID_SUBJECT`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Use a stable matching key pair and a contact URI for browser push. A new pair requires clients to renew their subscriptions. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` | Set all three to send invites by SMS. |
| `SENTRY_DSN` | Enable exception reporting. Correlate a report with structured API logs using the request ID. |

Generate a JWT secret with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` in a trusted terminal and store the output securely. Register the exact callback URIs `https://erp.example.edu/api/v1/identity/oidc/google/callback` and `https://erp.example.edu/api/v1/identity/oidc/microsoft/callback`. Configure the Entra registration for both work or school and personal accounts if your institute uses both. Use the documented Entra claims for verified institutional email auto-linking. [Environment schema](../apps/api/src/env.ts) · [Provider setup](../README.md#google-and-microsoft-sign-in)

## Build and release

Run the release checks from the repository root on a trusted builder. Playwright needs Chromium and a test Redis instance. Use a private, disposable S3 bucket for the browser upload coverage. [Test prerequisites](../README.md#checks)

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install --with-deps chromium
pnpm test:e2e

INSTIORA_RELEASE=$(git rev-parse HEAD)
INSTIORA_IMAGE_REGISTRY=registry.example.edu/instiora
for target in api student-web staff-web gateway; do
  image="$INSTIORA_IMAGE_REGISTRY/$target:$INSTIORA_RELEASE"
  docker build --target "$target" --tag "$image" .
  docker push "$image"
done
```

Use an immutable registry tag policy and record the published digests. The build commands expect the exact revision checked by CI and a clean worktree. On the host, put the values of `INSTIORA_RELEASE` and `INSTIORA_IMAGE_REGISTRY` in `release.env` and save the definition below as `compose.production.yml` in the deployment directory. Copy [the gateway configuration](../infra/nginx/default.conf) there as `gateway.production.conf`. Apply the trusted-edge IP changes described above. Set `proxy_set_header X-Forwarded-Proto https;` for this HTTPS-only edge-to-gateway path.

```yaml
x-api: &api
  image: ${INSTIORA_IMAGE_REGISTRY}/api:${INSTIORA_RELEASE}
  env_file:
    - path: api.env
      format: raw
  restart: unless-stopped
  stop_grace_period: 20s
  healthcheck:
    test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:4000/readyz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
    interval: 10s
    timeout: 5s
    retries: 5
    start_period: 15s

x-portal-healthcheck: &portal-healthcheck
  test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1/"]
  interval: 10s
  timeout: 5s
  retries: 5

services:
  api-1: *api
  api-2: *api
  student-web:
    image: ${INSTIORA_IMAGE_REGISTRY}/student-web:${INSTIORA_RELEASE}
    restart: unless-stopped
    healthcheck: *portal-healthcheck
  staff-web:
    image: ${INSTIORA_IMAGE_REGISTRY}/staff-web:${INSTIORA_RELEASE}
    restart: unless-stopped
    healthcheck: *portal-healthcheck
  gateway:
    image: ${INSTIORA_IMAGE_REGISTRY}/gateway:${INSTIORA_RELEASE}
    restart: unless-stopped
    ports:
      - "127.0.0.1:8080:80"
    volumes:
      - ./gateway.production.conf:/etc/nginx/conf.d/default.conf:ro
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1/readyz"]
      interval: 10s
      timeout: 5s
      retries: 5
```

With Docker and Compose v2.30 or later installed, define this shell function in the deployment directory. Keep the deployment directory or the Compose project name stable across releases.

```sh
erp() { docker compose --env-file release.env -f compose.production.yml "$@"; }
erp config --quiet
erp pull
erp run --rm --no-deps gateway nginx -t
erp up -d --wait
erp ps
```

On a fresh database, inject the temporary password into the operator's shell as `BOOTSTRAP_ADMIN_PASSWORD` through your secret manager. Run the first-admin CLI once from either replica, then clear the shell variable. Sign in at `/staff/` and complete the forced password change. Configure the institute's sign-in policy in **Identity**, and confirm an administrator can sign in with an allowed method before disabling password sign-in.

```sh
export BOOTSTRAP_ADMIN_PASSWORD
erp exec -T -e BOOTSTRAP_ADMIN_PASSWORD api-1 node apps/api/dist/cli/create-admin.js \
  --institute-name "Example College" --name "Institute Admin" \
  --username institute.admin --email admin@example.edu
unset BOOTSTRAP_ADMIN_PASSWORD
```

## Verify and roll out updates

Run public probes and then check readiness inside each API container. `/healthz` checks the HTTP process. `/readyz` pings MongoDB and Redis and returns `503` if either fails. Readiness through the gateway can succeed with only one healthy API, so monitor both replicas individually. Provider checks require real transactions against test accounts or isolated staging services because readiness only pings the data dependencies.

```sh
origin=https://erp.example.edu
curl -fsS "$origin/healthz"
curl -fsS "$origin/readyz"
curl -fsS "$origin/api/v1/identity/options"
curl -fsS -o /dev/null "$origin/"
curl -fsS -o /dev/null "$origin/staff/"
for replica in api-1 api-2; do
  erp exec -T "$replica" node -e 'fetch("http://127.0.0.1:4000/readyz").then(r => process.exit(r.ok ? 0 : 1))'
done
```

Verify sign-in, session refresh and logout in both portals, inspect the cookie flags in browser developer tools, and confirm administrator-only routes reject a student account. In staging, test credential resets, each enabled SSO provider, an invite redemption, a signed upload and authorized download, and enabled notification channels. Use a fresh browser or check the service-worker update state while validating a release. [Incident and recovery procedures](RUNBOOK.md)

For an update that has compatible API, portal, and database changes, take a recovery point, set the new immutable release in `release.env`, pull the images, then run the following commands in sequence. Stop the rollout if a replica fails readiness. Keep the release and gateway configuration used by the last verified deployment.

```sh
erp pull
erp up -d --no-deps --wait api-1
erp up -d --no-deps --wait api-2
erp up -d --no-deps --wait student-web staff-web
erp run --rm --no-deps gateway nginx -t
erp up -d --no-deps --wait --force-recreate gateway
```

Plan maintenance for incompatible API or data changes. Drain public requests before deploying them and verify recovery on an isolated copy first. For an image rollback after a compatible release, restore the previous `release.env` and gateway configuration, repeat the rollout, and verify both replicas. If the newer release wrote data that older code cannot read safely, follow the coordinated recovery procedure before switching traffic. [Backup and restore](RUNBOOK.md#backup-and-restore)
