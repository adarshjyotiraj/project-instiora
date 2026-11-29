# Instiora

Instiora is a college ERP with separate student and staff portals. It supports academic records, administrator-managed sign-in, offline fees, campus publications, learning, and student support. See the [architecture](docs/ARCHITECTURE.md) and [assumptions](docs/ASSUMPTIONS.md).

For deployment and operations, see the [deployment guide](docs/DEPLOYMENT.md), [operations and recovery runbook](docs/RUNBOOK.md), [OWASP review](docs/SECURITY-REVIEW.md), and [k6 profiles](load/README.md).

## Local configuration

Copy `.env.example` to `.env` and paste the generated value into `JWT_SECRET`. Both API replicas use this same secret to validate sessions.

```sh
cp .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Set `INSTITUTE_TIME_ZONE` to the institute's IANA time zone. The default is `Asia/Kolkata`.

## Docker Compose

Start the local stack with Docker and the Compose plugin.

```sh
docker compose up -d --build --wait
```

| Service | URL |
| --- | --- |
| Student portal | [http://localhost:8080/](http://localhost:8080/) |
| Staff portal | [http://localhost:8080/staff/](http://localhost:8080/staff/) |
| API liveness | [http://localhost:8080/healthz](http://localhost:8080/healthz) |
| API readiness | [http://localhost:8080/readyz](http://localhost:8080/readyz) |
| Mailpit inbox | [http://localhost:8025/](http://localhost:8025/) |
| Local S3 endpoint | [http://localhost:9000/](http://localhost:9000/) |

The API uses Mailpit for password reset emails when `SMTP_URL` and `SMTP_FROM` are blank in `.env`. Use `docker compose down` to stop the stack.

## Native development

Use Node.js 20.19 or later in the Node 20 line and pnpm 10.17.1. Start local MongoDB on port `27017` with `--replSet rs0 --bind_ip 127.0.0.1` and a writable `--dbpath`. Start Redis on port `6379`. For a fresh MongoDB replica set, run this initialization once in another terminal.

```sh
mongosh "mongodb://127.0.0.1:27017/admin?directConnection=true" --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'
```

Set the public portal URLs in `.env` so password reset links point to the native servers.

```dotenv
STUDENT_WEB_URL=http://localhost:5173/
STAFF_WEB_URL=http://localhost:5174/staff/
```

For native email delivery, set both `SMTP_URL` and `SMTP_FROM`. A local Mailpit server can receive mail at `smtp://127.0.0.1:1025`.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

- Student portal at [http://localhost:5173/](http://localhost:5173/)
- Staff portal at [http://localhost:5174/staff/](http://localhost:5174/staff/)
- API readiness at [http://localhost:4000/readyz](http://localhost:4000/readyz)

## Accounts

Choose first administrator setup or demo seeding for a fresh institute.

### First administrator

Set `BOOTSTRAP_ADMIN_PASSWORD` to a temporary password of at least 12 characters. In Bash, prompt with `read -rsp 'Temporary admin password' BOOTSTRAP_ADMIN_PASSWORD` and then run `export BOOTSTRAP_ADMIN_PASSWORD`. In PowerShell 7.2 or later, use `$env:BOOTSTRAP_ADMIN_PASSWORD = Read-Host -MaskInput -Prompt 'Temporary admin password'`.

#### Compose

```sh
docker compose exec -e BOOTSTRAP_ADMIN_PASSWORD api-1 node apps/api/dist/cli/create-admin.js --institute-name "Example College" --name "Institute Admin" --username institute.admin --email admin@example.test
```

#### Native development

```sh
pnpm admin:create --institute-name "Example College" --name "Institute Admin" --username institute.admin --email admin@example.test
```

Clear the password from your shell after setup. The administrator changes the temporary password at first staff portal sign-in.

### Demo accounts

Run `docker compose exec api-1 node apps/api/dist/cli/seed.js` with Compose or `pnpm seed` with the native stack. These accounts are for local development.

| Portal | Username | Password |
| --- | --- | --- |
| Student | `demo.student` | `InstioraStudentTest!23` |
| Staff, admin | `demo.admin` | `InstioraAdminTest!23` |
| Staff, teacher | `demo.teacher` | `InstioraTeacherTest!23` |
| Student, first sign-in requires a password change | `demo.first` | `InstioraFirstTest!23` |

To test password reset with Mailpit, request a link for `student@instiora.test` from the student portal or `admin@instiora.test` from the staff portal.

### Google and Microsoft sign-in

Register web applications with Google and Microsoft Entra. For Microsoft, select the account type that supports both organizational directories and personal Microsoft accounts. Add the `email` and `xms_edov` optional ID-token claims in Entra if the institute wants verified institutional email auto-linking. Some tenants and user accounts omit these claims, in which case the administrator can issue an invite.

Set each provider's `*_OIDC_CLIENT_ID`, `*_OIDC_CLIENT_SECRET`, and `*_OIDC_REDIRECT_URI` in `.env`. For the local Compose gateway, the registered redirect URIs are `http://localhost:8080/api/v1/identity/oidc/google/callback` and `http://localhost:8080/api/v1/identity/oidc/microsoft/callback`. For native development use `http://localhost:4000` as the callback origin and add that origin to `WEB_ORIGINS`. Both portals and the callback use the same host name. In production, use your public HTTPS gateway URL.

Sign in as an administrator and open **Identity** to enable either provider, enter the permitted domains and Microsoft tenant IDs, set the roles permitted to use personal identities, and choose an invite lifetime. Keep password sign-in enabled until the administrator has linked and tested another sign-in method. A user manages their own linked methods under **Profile & settings**.

Use **Identity** to find registered accounts, issue or re-issue invites, change student login emails, or generate temporary passwords. Printed invites can be handed to students who have no registered email address. SMTP sends email invites. SMS delivery uses `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER`. Delivery failure is reported alongside the invite so an administrator can re-issue it using another channel. Printed links, codes, and generated passwords appear only in the issuing response.

To change another staff portal account's role, verify your sign-in under **Profile & settings** and open the account in **Identity → Accounts**. The role change ends the account's existing sessions and revokes pending invites. The audit log records the previous and new roles.

For bulk registration, upload a CSV with a header row. `username` and `displayName` are required. Optional fields include `email`, `phone`, `admissionNumber` and `batchId`. Import results identify failed rows so they can be corrected and submitted again. An email is required for email delivery, and SMS delivery uses an international phone number. Users with a temporary password choose a new password at first sign-in.

## Academic setup

In the Staff Portal, open **Academics** as an administrator. Add a term, batch and subject, then create teacher and student accounts. Enroll each student in a subject for a term and batch. Add a timetable slot that assigns the teacher to that term, batch and subject.

Set a first active date when adding an enrollment or recurring class that starts mid-term. Leave it blank to use the term's first day. To transfer a student, set the current enrollment's first inactive day and start the replacement on that date. A student can return to a previous batch with a new enrollment period. Attendance and marks already saved for an affected period constrain which dates can be changed. Earlier records remain available.

Teachers can open **Classes** or today's schedule to record attendance, add an extra lecture, or enter marks. Students can review their own attendance, day attendance, timetable, marks, and profile. Attendance, timetable, and marks default to the current term, and the term picker lists the student's enrolled terms. The administrator's overview shows regular attendance and extra lecture totals for the selected term, with a batch chart and table.

## Fees, publications, and alerts

- In the Staff Portal, choose **Fees** to create a reusable fee structure, issue a demand with due dates, publish payment instructions, or export fee reports. Open a demand to record an offline payment, download the receipt, or reverse an incorrect payment. The Student Portal shows the student's own demands, installments, payment history, and PDF receipts. The administration dashboard shows pending fees and students who have both a pending balance and regular attendance below 75% in the selected term.
- Administrators create and publish drafts under **Notices** and **Calendar**. Students can open the latest notices from their dashboard. In **Leave**, students submit requests for their enrolled classes, and the assigned teacher reviews them. Teachers and administrators manage course syllabi under **Syllabus**.
- In-app alerts work without additional provider settings. SMTP sends optional email alerts using the configured `SMTP_URL` and `SMTP_FROM`. Generate a VAPID key pair with `pnpm --filter @instiora/api exec web-push generate-vapid-keys` and set `VAPID_SUBJECT`, `VAPID_PUBLIC_KEY`, and `VAPID_PRIVATE_KEY` for browser push. Use the same pair on both API instances. Users manage email and browser push in **Profile & settings**. Push requires a built portal with a service worker, a supporting browser, permission, and HTTPS or localhost.

## Learning and student support

- Teachers use **Learning** to post assignments, study material, lesson plans, and LMS content for assigned classes. Students can search assignments and filter by due month, submit text and files, and view grades and feedback. The teacher dashboard links to **Pending submissions**. Administrators can manage learning records across the institute.
- The mail shortcut opens **Inbox**, where users can read and reply to messages or start a conversation with an eligible recipient. The help-desk shortcut opens **Grievances**. Students can open and reply to their own tickets. Administrators can assign and resolve tickets, and assigned staff can reply.
- Compose provisions a private local object storage bucket. For native development or deployment, set `S3_BUCKET` and `S3_REGION` and give the API credentials for that bucket. The standard AWS credential chain is used when both explicit key variables are absent. Set `S3_ENDPOINT` for compatible storage, `S3_PUBLIC_ENDPOINT` when browsers use a different origin, and `S3_FORCE_PATH_STYLE=true` if required by the provider. Allow browser `POST` requests from both portal origins in the bucket CORS policy. Text-only learning works without a storage configuration.

## Audit log

In the Staff Portal, administrators can open **Audit log**, filter by event type, and page through institute activity with request IDs for correlation.

## Campus services

- Administrators use **Campus settings** to turn Transport, Library, Gallery, and QR attendance on or off. In **Student services**, activate Transport or Library for individual students. A student with an inactive service sees a status notice in that area.
- Admin and staff accounts can set up vehicles, routes and stops in **Transport**, then assign students to pickup stops. In **Library**, staff manage book copies and reservation pickup, cancellation, and return. Students with active service can view their pickup details or search for and reserve available books.
- Administrators manage albums and upload photos with descriptions in **Gallery**. Students can view published albums. Gallery uploads use the same private object storage configuration as learning attachments. Set the contact, help-desk and social information shown in **College contact** through **Campus settings**.
- Teachers open **QR attendance** and start a session for one of today's classes. Students open the scanner in their own portal and grant camera access. The camera requires HTTPS or localhost. Teachers can correct the resulting attendance in the normal class register.

## Checks

Install workspace dependencies with `pnpm install --frozen-lockfile` before running these commands from the repository root. Playwright starts its own API and portal servers on ports `4000`, `5173`, and `5174` and uses a temporary MongoDB replica set. Keep those ports free and have Redis running at `127.0.0.1:6379` or set `REDIS_URL` in the shell.

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install --with-deps chromium
pnpm test:e2e
```

To include the attachment and gallery browser checks, configure a private S3 test bucket with both Playwright portal origins in its CORS policy and export the `S3_*` settings before running Playwright. For the storage integration suite, set `TEST_S3_ENDPOINT` to the disposable MinIO endpoint using the local Compose storage credentials.
