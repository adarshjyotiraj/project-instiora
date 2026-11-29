# Instiora operations runbook

Record the incident start time in UTC, the affected portal or workflow, the deployed release, and a request ID from an affected response. Record who owns mitigation and who can approve a write outage or recovery cutover. Use the gateway and per-replica probes to locate the failure before restarting a service. [Deployment guide](DEPLOYMENT.md)

## Monitor and triage

Monitor public latency and error rate, per-replica readiness and restart count, MongoDB writable-primary availability and replication lag, Redis memory and persistence, bucket errors, delivery failures, and backup age. Record the last successful backup and restore rehearsal. Collect API and gateway logs centrally. API responses include `X-Request-Id` and API errors can also appear in Sentry. Keep diagnostic output in restricted storage and redact personal data, passwords, session values, invite codes, and presigned URLs before sharing it.

In the production deployment directory, define the release command and check the public route and both API instances. Replace `erp.example.edu` with the deployment hostname.

```sh
erp() { docker compose --env-file release.env -f compose.production.yml "$@"; }
origin=https://erp.example.edu
curl -si "$origin/healthz"
curl -si "$origin/readyz"
erp ps
erp logs --since 15m --tail 250 gateway api-1 api-2
for replica in api-1 api-2; do
  erp exec -T "$replica" node -e 'fetch("http://127.0.0.1:4000/readyz").then(async r => { console.log(r.status, await r.text()); process.exit(r.ok ? 0 : 1); })'
done
```

| Symptom | Check and recovery |
| --- | --- |
| Public `502`, `503`, or `504` | Compare the public probes with both direct API checks. For one unhealthy replica, take it out of rotation if your ingress supports it, correct its configuration or connectivity, then recreate it and verify readiness. For two unhealthy replicas, check MongoDB and Redis from the private network before replacing application containers. If both are ready, check name resolution, edge routing, gateway logs, and TLS. |
| `/healthz` works and `/readyz` fails | Verify MongoDB and Redis are reachable, authenticated, and responsive. Check MongoDB topology and writable primary, Redis memory and persistence, and credential or TLS changes since the last healthy probe. Health only confirms the HTTP process. |
| Portal loads but sign-in or callbacks fail | Check `/api/v1/identity/options`, public host/protocol, cookie flags, both APIs' tenant/configuration, institute settings, and the provider's exact callback registration. For widespread `429` after an ingress change, check the trusted proxy chain and client-IP forwarding. For a single account, review the audit log and use the account recovery workflow. Avoid clearing shared rate limits during a login incident. |
| Password-reset mail or alerts stop arriving | Check SMTP reachability, TLS and sender authorization, and the structured warnings for password-reset jobs and notification delivery. Inspect Redis BullMQ queue health for reset mail and the MongoDB `notification_outbox` collection for alert dispatch. Tests with a controlled recipient should confirm in-app, email, and push independently. If a Web Push key changed, renew browser subscriptions. |
| Signed attachment or gallery operations fail | Check the configured bucket, CORS origin, browser-facing hostname, time synchronization, object permissions, and provider compatibility. Confirm that the presigned POST reaches the bucket and that completion can read staging and create the final key. Compare content type and length. Preserve the failing object key and request ID without recording the presigned URL. |
| Fee receipt, reversal, or balance discrepancy | Record the receipt number and payment reference under restricted access. Review the existing payment, reversal, installment balance, and payment audit. Correct an erroneous payment using the application's reversal workflow. For an ambiguous request outcome, check whether the payment committed before retrying. |
| Public assets or deep links are stale | Check both portal URLs, the Nginx staff path mapping, and the deployed image versions. Verify with a fresh browser and check the existing browser's service-worker update state. Confirm the public edge is serving current HTML and immutable hashed assets. |

Both API replicas run workers. MongoDB leases coordinate fee reminders and outbox jobs, and BullMQ coordinates password-reset mail in Redis. Notification jobs are retried and an exhausted job is marked finished. Preserve failed-job logs before restarting or rolling back and compare them with provider delivery records before any operator replay. Receipt PDFs live in MongoDB as part of the fee ledger. [API runtime](../apps/api/src/runtime.ts) · [Notification worker](../apps/api/src/notifications/worker.ts) · [Password-reset queue](../apps/api/src/password-reset-mail.ts)

## Backup and restore

Agree on a recovery-point objective and recovery-time objective with the institute. Keep encrypted, access-controlled backups outside the application account and apply the institute's retention policy. Record an independent recovery point before breaking changes and rehearse restoration on a separate target after changes to MongoDB, object storage, or deployment tooling.

### Create a coordinated recovery point

1. Identify the release and record the UTC backup cut, institute ID, MongoDB database, object bucket, and backup identifiers. Back up the deployment configuration, gateway file, image digests, and references to recoverable versions of the secrets. Protect the manifest because it maps internal infrastructure. Include the JWT and VAPID keys and applicable storage, SMTP, OIDC, and SMS configuration in the secret manager's recovery plan.
2. Enable maintenance at the public edge and drain requests. Check that operators and scheduled integrations have stopped writing. Stop both APIs with `erp stop api-1 api-2` to pause their notification, reset-mail, and storage cleanup workers. Allow already-issued upload policies to expire or treat their staging objects as disposable. Keep the databases and bucket online for the backup.
3. Create a managed MongoDB point-in-time snapshot or use the archive command below while writes are paused. Capture the matching object-store snapshot or export, with the object keys, version IDs where available, sizes, and service checksums for finalized `attachments/` and `photos/` objects. Preserve object metadata including content type. Retain versioned objects long enough to cover the entire MongoDB backup window. `staging/` is short-lived and may be excluded when restoring finalized content only.
4. Capture a coordinated Redis snapshot if the recovery objective calls for preserving pending reset emails and shared rate-limit state. MongoDB owns the notification outbox and fee-reminder leases. Redis also holds the BullMQ reset-email queue and rate-limit keys. On an empty Redis restore, outstanding reset emails must be re-requested. If restoring Redis job data, use the matching `JWT_SECRET` and institute ID because the queue payloads are encrypted. Record the queue and provider delivery state so restored pending jobs can be reconciled.
5. Verify the backup IDs, object manifest, archive integrity, and encryption. Record the successful completion time. Restart both APIs, verify their individual readiness and the public smoke checks, and lift maintenance.

For a portable MongoDB archive, use the MongoDB Database Tools version compatible with the source. Create protected tool configuration files containing the `uri` field for the source and isolated target, with their credentials furnished by the secret manager. Run the backup during the write pause. In this example, both source and target use a database named `instiora`.

```sh
umask 077
backup_dir=/secure-backups/instiora/2026-11-28T020000Z
mkdir -p "$backup_dir"
mongodump --config=/run/secrets/instiora-backup-mongo.yml --db=instiora \
  --archive="$backup_dir/instiora.archive.gz" --gzip
(
  cd "$backup_dir" && sha256sum instiora.archive.gz > SHA256SUMS
)
```

### Rehearse a restore and verify data

1. Provision an isolated MongoDB replica set, private bucket, and Redis instance with credentials distinct from production. Rehearse on a private hostname, with a test SMTP sink and production OIDC callbacks, VAPID, and SMS delivery credentials omitted. The application starts workers with each API replica. Ensure that the rehearsal cannot reach student delivery endpoints or mutate the live database and bucket.
2. Verify the archive checksum and backup cut, then restore MongoDB into the empty isolated target. Restore the matching bucket versions or exports under the original object keys and metadata. Apply the private CORS and staging lifecycle rules for the restore hostname. Use empty Redis by default for rehearsal. If verifying a coordinated Redis backup, validate the restored queue in isolation with the matching queue secret.
3. Start the release and configure the original institute ID for the restored database. Verify readiness and sign-in for authorized recovery users, the expected collection counts and indexes, selected enrollments and attendance, the last fee receipt and receipt sequence, payment and reversal balances, and the audit history. Compare the object inventory with restored references and open representative authorized assignment attachments and gallery photos. Inspect notification queue pressure and run a controlled mail and push check with rehearsal credentials if those channels are in scope.
4. Record elapsed restore time, recovered cut, missing changes since the cut, and any repair steps. Repeat the rehearsal until the selected recovery point and recovery target meet the agreed objectives.

```sh
backup_dir=/secure-backups/instiora/2026-11-28T020000Z
(
  cd "$backup_dir" && sha256sum --check SHA256SUMS
) && mongorestore --config=/run/secrets/instiora-restore-target-mongo.yml \
  --nsInclude='instiora.*' --archive="$backup_dir/instiora.archive.gz" --gzip --stopOnError
```

### Recover service after data loss

Start with the isolated restore procedure and prefer a new recovery target. Keep the old environment available for investigation and prevent writes to both deployments while switching traffic. Decide how to reconcile offline payments, attendance edits, invitations and other writes after the recovery cut using audit records, intact source data and institute records. Before enabling payment writes, compare the recovered receipt counter with every receipt actually issued and account for numbers issued after the cut. Coordinate credential, access-session, invite, and password-reset recovery with the identity operator because a snapshot can predate their revocations. Keep outbound delivery isolated until older MongoDB outbox jobs and restored Redis reset jobs have been checked against provider delivery history.

After reconciliation, attach the recovered services to the production deployment, restore the intended provider settings, and verify both APIs and the public portals with controlled accounts. Open traffic only after the cutover owner approves the verified recovery point. Monitor authentication, queues, receipt sequence and downloads closely following the change and keep the superseded data intact according to the retention policy. [Release and image rollback](DEPLOYMENT.md#verify-and-roll-out-updates)
