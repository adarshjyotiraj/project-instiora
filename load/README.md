# Portal API load test

Install k6 with native TypeScript support. The profiles were verified with k6 2.4.0. Run them against a dedicated staging institute or a seeded local environment. Using the Compose gateway at `http://127.0.0.1:8080` exercises both API replicas. The [workspace setup](../README.md#docker-compose) explains how to start and seed the stack.

For a standalone API fixture, use Node.js 20.19 or later in the Node 20 line and pnpm 10.17.1. Start Redis on `127.0.0.1:6379` or set `REDIS_URL` to your dedicated Redis instance, then run the following from the workspace root. The fixture starts a disposable MongoDB replica set and creates the demo accounts. Use the same loopback origin for `E2E_API_URL` and `K6_BASE_URL`.

```sh
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm --filter @instiora/shared build
E2E_API_URL=http://127.0.0.1:4000 pnpm --filter @instiora/api e2e:start
```

In PowerShell, set `$env:E2E_API_URL = 'http://127.0.0.1:4000'` before running `pnpm --filter @instiora/api e2e:start`.

## Test accounts

Create `load/.env.load.json`, which is ignored by Git. Configure at least one dedicated active account per role. Use distinct identifiers with password login enabled and any required first-login password change already completed. Add students from several batches and teachers with different timetables to exercise more cache keys and enrollments. The local demo usernames and passwords are in the [development README](../README.md#demo-accounts).

```json
{
  "student": [{ "identifier": "load.student.1", "password": "replace-me" }],
  "teacher": [{ "identifier": "load.teacher.1", "password": "replace-me" }],
  "admin": [{ "identifier": "load.admin.1", "password": "replace-me" }]
}
```

Set `K6_CREDENTIALS_FILE` to an absolute path to read a file provisioned outside the repository. The script opens the file in the k6 init stage. Keep execution local when using this file and leave HTTP debug output off so passwords and cookies stay out of logs.

The harness signs in once per configured account during setup and revokes the resulting sessions during teardown. Additional accounts of a role are selected on successive passes through the route mix. A source IP can make 15 password login attempts in 15 minutes under the default API limit. Account count and repeated runs both consume the budget. Access cookies expire after 15 minutes; keep custom test durations within that window.

## Run the profiles

The smoke profile covers all six routes in 12 requests. The baseline ramps from two to eight reads per second over 10 seconds, holds for 25 seconds, and ramps down over 10 seconds. Students account for 75% of reads and cover the dashboard, attendance, marks, and fees. Teachers and admins exercise their academic dashboards. Read metrics carry `phase`, `role`, and a stable `route` tag. The harness checks HTTP 200, key response fields, and pagination shape. Both profiles require every read to pass, zero dropped iterations, p95 below 500 ms, and p99 below 1000 ms. Login and logout are excluded from the read thresholds.

From the repository root with the Compose gateway running, use either these Bash commands or the PowerShell equivalents below. Use port 4000 for the standalone fixture if you kept its default. For staging, replace the loopback origin with your staging HTTPS origin.

```sh
k6 run -e K6_BASE_URL=http://127.0.0.1:8080 -e K6_PROFILE=smoke load/portal.ts
k6 run -e K6_BASE_URL=http://127.0.0.1:8080 -e K6_PROFILE=baseline load/portal.ts
```

```powershell
k6 run -e 'K6_BASE_URL=http://127.0.0.1:8080' -e 'K6_PROFILE=smoke' load/portal.ts
k6 run -e 'K6_BASE_URL=http://127.0.0.1:8080' -e 'K6_PROFILE=baseline' load/portal.ts
```

Compare `http_req_duration{phase:read}`, `http_req_failed{phase:read}`, `http_reqs{phase:read}`, and `dropped_iterations` across runs under the same data and deployment configuration. The baseline measures the selected portal read mix for that deployment. Sizing a production deployment requires repeating it with staging data and infrastructure at the expected traffic rate.

## Local baseline results

Both profiles ran against one API process with a disposable MongoDB replica set, shared Redis, and one demo account per role on 29 November 2026.

| Profile | Successful reads | Failed reads | Dropped iterations | Read p95 | Read p99 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Smoke | 12 | 0 | 0 | 41.30 ms | 49.38 ms |
| Baseline | 299 | 0 | 0 | 25.46 ms | 33.49 ms |
