<<<<<<< HEAD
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
=======
<<<<<<< HEAD
# Instiora — College ERP web prototype

Instiora is a local College ERP prototype with fictional demo data. Students use a responsive React web app. Teachers and administrators use Streamlit. Both panels use the same MongoDB database through `MONGO_URI`.

## Folder structure

```text
Instiora/
├── README.md
└── college-erp/
    ├── package.json             # Convenience scripts for Node apps
    ├── shared/marks.mjs          # Percentage calculation for API and student UI
    ├── server/                  # Express, Mongoose, JWT, bcryptjs, cors, dotenv
    │   ├── app.js
    │   ├── server.js
    │   ├── models.js
    │   ├── seed.js
    │   ├── attendance.js
    │   ├── attendance.test.js
    │   ├── verify-api.js
    │   ├── verify-curl.js
    │   └── .env.example
    ├── client/                  # React, Vite, React Router; students only
    │   ├── src/
    │   ├── test/client.test.js
    │   ├── eslint.config.js
    │   └── .env.example
    └── staff/                   # Streamlit, PyMongo, pandas, Plotly, bcrypt
        ├── app.py
        ├── data.py
        ├── requirements.txt
        ├── test_data.py
        ├── verify.py
        ├── verify_ui.py
        ├── verify_propagation.py
        ├── .streamlit/config.toml
        └── .env.example
```

Local `.env`, `node_modules`, `.venv`, `.runtime`, and build output are ignored by Git.

| Service | Default address |
|---|---|
| Student app | [http://127.0.0.1:5173](http://127.0.0.1:5173) |
| API health check | [http://localhost:5000/api/health](http://localhost:5000/api/health) |
| Teacher / Admin app | [http://localhost:8501](http://localhost:8501) |
| Local MongoDB | `mongodb://127.0.0.1:27017/instiora_erp` |

## Setup

Use Node.js **24 LTS**. The locked lint dependencies support `^20.19.0 || ^22.13.0 || >=24`. You also need Python 3.10+ with pip and a running local MongoDB server or MongoDB Atlas. Automated API verification requires `curl.exe` on Windows or `curl` on macOS/Linux.

Commands below use **PowerShell**. Start each terminal in the repository root (`Instiora`). On macOS/Linux, use `cp` instead of `Copy-Item`, a text editor instead of `notepad`, and `.venv/bin/python` instead of `.venv\Scripts\python.exe`.

### MongoDB Atlas (optional)

1. Create an Atlas cluster and database user; allow your current IP in Network Access.
2. Copy the application connection URI, substitute the username/password, and include `/instiora_erp` before the query string. URL-encode special characters in the password.
3. Use that exact `MONGO_URI` for both server and staff. Local MongoDB can use the default URI above.

### Terminal 1 — server and demo data

Ensure MongoDB is running first:

```powershell
cd college-erp/server
npm ci
Copy-Item .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
notepad .env
```

Paste the generated value into `JWT_SECRET` and set your MongoDB URI. The example environment contains:

```dotenv
PORT=5000
MONGO_URI=mongodb://127.0.0.1:27017/instiora_erp
JWT_SECRET=replace-with-a-long-random-demo-secret
CLIENT_URL=http://localhost:5173
```

The API deliberately rejects the example secret. Then run:

```powershell
npm run seed
npm run dev
```

The seed prints inserted counts. The API runs on port **5000**. `npm run dev` watches for changes; `npm start` runs without watching.

**Reseeding replaces the eleven Instiora application collections**, including staff edits and changed passwords, while leaving unrelated collections alone. Use a demo database. Repeated runs produce the same counts for the same date with no duplicates. IDs change, so sign out and sign in again after reseeding.

### Terminal 2 — student app

```powershell
cd college-erp/client
npm ci
Copy-Item .env.example .env
npm run dev
```

Default `client/.env`:

```dotenv
VITE_API_URL=
```

Open the URL that Vite prints, normally [http://127.0.0.1:5173](http://127.0.0.1:5173). The empty setting sends `/api` requests through Vite's proxy to port 5000 in both development and `npm run preview`. Restart Vite after environment changes and rebuild to apply them to a built client.

For a separately hosted API, set `VITE_API_URL` to its origin or its base URL ending in `/api`, and set server `CLIENT_URL` to the exact browser origin, including its port. A deployment that leaves `VITE_API_URL` empty must make `/api` available at the same origin as the student app.

### Terminal 3 — teacher and admin app

```powershell
cd college-erp
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r staff\requirements.txt
Copy-Item staff\.env.example staff\.env
notepad staff\.env
```

Set `MONGO_URI` in `staff/.env` to the **same database URI** as `server/.env`. For local MongoDB, use the example value.

```dotenv
MONGO_URI=mongodb://127.0.0.1:27017/instiora_erp
```

Start Streamlit from the `college-erp` terminal, then choose Teacher or Admin and sign in. [Staff app](http://localhost:8501)

```powershell
cd staff
..\.venv\Scripts\python.exe -m streamlit run app.py --server.address 127.0.0.1
```

Staff environment precedence: existing process variables → `staff/.env` → `college-erp/.env` → `server/.env` → local MongoDB default. You can omit `staff/.env` to inherit the server URI. Restart Streamlit after environment changes. Staff connects directly to MongoDB and does not need `JWT_SECRET`; Express is needed for the student app.

## Demo credentials

| Role | Login ID | Password | Panel |
|---|---|---|---|
| Student | `S001` | `demo123` | React, port 5173 |
| Teacher | `T001` | `demo123` | Streamlit, select Teacher |
| Admin | `admin` | `admin123` | Streamlit, select Admin |

Students `S001`–`S030` and teachers `T001`–`T005` initially share `demo123`. Staff IDs are case-sensitive. Passwords use compatible bcrypt hashes, verified by bcryptjs in Node and bcrypt in Python.

## Feature status

“Working” means implemented and exercised locally. See the testing and deployment scope in the [QA report](QA_REPORT.md).

| Feature | Panel | Status |
|---|---|---|
| JWT login, protected routes and sign-out | Student | Working |
| Dashboard greeting, attendance bars, today's schedule/status and latest 3 notices | Student | Working |
| Attendance totals, subjects sorted lowest first, below-75% count and warnings | Student | Working |
| Exam-wise marks with obtained / maximum / percentage | Student | Working |
| Mon–Sat timetable with today highlighted | Student | Working |
| Expandable syllabus with topics and optional resource link | Student | Working |
| Month-grouped calendar with type filters and highlighted holidays | Student | Working |
| Circular / News / Event tabs, search and expandable cards | Student | Working |
| Complete personal/family/contact profile and change password | Student | Working |
| College contact details and website | Student | Working |
| Desktop sidebar, mobile hamburger, loading/error/retry/empty states | Student | Working |
| Teacher/admin bcrypt login, session-based menus and sign-out | Staff | Working |
| Metrics, batch filter, Plotly batch/subject charts and at-risk table/empty state | Admin | Working |
| Searchable student table | Admin | Working |
| Timetable view/add/delete | Admin | Working |
| Calendar holiday/event/exam add/delete | Admin | Working |
| Circular/news/event add/delete | Admin | Working |
| Institute contact and address editing | Admin | Working |
| Assigned-class attendance entry/update on repeat save | Teacher | Working |
| Assigned-class exam marks entry, validation and update on repeat save, including custom exam names | Teacher | Working |
| Syllabus add/edit for assigned subjects | Teacher | Working |

## API and business rules

Public endpoints: `GET /api/health` and `POST /api/auth/login`. Login accepts `{ "admissionNo": "S001", "password": "demo123" }`.

All routes below require `Authorization: Bearer <token>`:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/auth/me` | Signed-in student's profile |
| GET | `/api/dashboard` | Attendance, today's classes, latest notices |
| GET | `/api/attendance` | Own summary and attendance history |
| GET | `/api/marks` | Own exam results |
| GET | `/api/timetable` | Own batch/section timetable |
| GET | `/api/syllabus` | Shared subject syllabuses |
| GET | `/api/calendar` | Academic calendar |
| GET | `/api/circulars` | Circulars, news and events |
| GET | `/api/institute` | College contact details |
| POST | `/api/auth/change-password` | Change own password with `currentPassword`, `newPassword` |

Student identity comes **only from the verified JWT subject**. Request parameters and bodies cannot select another student. Missing, invalid, forged or expired tokens return 401. A signed token with another role is rejected. Student JWTs last eight hours.

Attendance is `Present / (Present + Absent) × 100`; `NotMarked` and `NoLecture` are excluded. Overall and chart percentages use combined counts. Subjects below 75% show warnings. Students with recorded classes and an overall ratio below 75% are at risk. Marks percentage is `obtained / max × 100`.

## Seed data and verification

The seed includes fictional Indian names, parents, guardians, addresses, two batches, two sections, years 1–3, three exams per subject, a Mon–Sat timetable and the previous 40 calendar days of attendance (excluding Sundays). It prints a summary at completion.

Verified twice on **26 November 2026** with identical counts:

| Collection / summary | Count |
|---|---:|
| Students | 30 |
| Teachers | 5 |
| Admins | 1 |
| Subjects | 6 |
| Attendance records | 4,080 |
| Marks | 540 |
| Timetable slots | 96 |
| Calendar entries | 12 |
| Syllabuses | 6 |
| Circular/news/event items | 8 |
| Institute | 1 |
| Students below 75% overall | 6 |

Attendance totals depend on the weekday of a future seed run; same-day reseeds remain reproducible. Today's lectures start as `NotMarked`, ready for teacher entry.

The full regression ran on **26 November 2026** with a fresh local clone and isolated MongoDB data.

- Seeds matched across two runs, including attendance, marks, timetable, calendar and notices. Six students had attendance below 75%.
- The server passed **7 unit tests and 140 curl requests** covering every endpoint, student ownership, CORS, password changes, empty data and IST date boundaries.
- The client passed **35 tests**, ESLint and the production build. Browser checks covered all ten routes at **1440 px and 375 px**, including menu dismissal and keyboard focus. The production build also passed the password-change and restoration flow, expired-session handling and recovery after an API restart.
- Staff passed **4 unit tests**, helper checks and Streamlit AppTest submissions across all nine screens. Desktop Edge also rendered the teacher and admin screens, including both Plotly charts.
- MongoDB, the attendance and dashboard API, the rendered Student dashboards and the Admin at-risk table returned the same overall attendance for S001 (56.3%), S002 (53.7%) and S003 (54.8%).
- Both npm audits reported zero vulnerabilities. Python `pip check` reported no broken requirements.

The [QA report](QA_REPORT.md) records the bugs, fixes, retests, observed warnings and remaining limits.

To rerun the main automated checks, start at the repository root after installation and seeding. MongoDB must be running. The integration checks create and drop uniquely named disposable databases, so the database user needs those permissions. They expect the seeded demo credentials and preserve the configured demo data. `verify-curl.js` and `verify_ui.py` start their own temporary API; the normal API need not be running for these suites.

```powershell
cd college-erp/server
npm test
node verify-curl.js
cd ../client
npm test
npm run lint
npm run build
cd ../staff
..\.venv\Scripts\python.exe -m pip check
..\.venv\Scripts\python.exe -m unittest test_data.py
..\.venv\Scripts\python.exe verify.py
..\.venv\Scripts\python.exe verify_ui.py
```

Optional checks against the normal running demo API (port 5000), from the repository root:

```powershell
cd college-erp/server
node verify-api.js
cd ../staff
..\.venv\Scripts\python.exe verify_propagation.py
```

`verify-api.js` briefly changes a demo password and restores its original hash. `verify_propagation.py` briefly changes demo attendance and restores the exact original records. Run these optional checks on the local prototype without concurrent edits. Streamlit AppTest can print `missing ScriptRunContext` warnings when its helpers run outside a browser session; the test assertions and process exit status determine the result.

## Assumptions and limits

- BCA 2024/2025 are fictional batches. Six subjects are shared across cohorts; years 1–3 are demo attributes rather than derived academic progression.
- Calendar, notices, syllabus and institute details are shared. Profiles, attendance and marks are private; timetables follow the student's batch/section.
- Four daily periods run Monday–Saturday. Sunday displays an empty schedule.
- Academic “today” uses India Standard Time. Date-only values use UTC midnight for the chosen calendar date.
- Attendance is one record per student/subject/calendar day, even with multiple periods. Repeat saves update records; past corrections are allowed and future attendance is blocked.
- Students with no conducted classes display 0% and an empty state; they are excluded from the at-risk count.
- Teacher permissions follow assigned subjects and current timetable classes. One syllabus is shared per subject, editable by teachers assigned that subject.
- Marks are unique per student/subject/exam. Blank cells are skipped; values must be between zero and the maximum. Repeat saves update results.
- Admin students are searchable/read-only. Timetable, calendar and circular management supports add/delete; corrections use delete and add.
- Staff writes directly to MongoDB. Reload or revisit other panels to see changes; there are no live push updates. Multi-record saves validate input but do not use MongoDB transactions.
- Demo syllabus links start blank and are editable. Institute contacts are fictional and its website is a placeholder. The student's staff-portal link assumes port 8501.
- Student tokens use browser local storage; staff login uses `st.session_state`. Password recovery, account administration, rate limiting, audit trails, deployment and production hardening are outside this prototype.

## Troubleshooting

- **MongoDB unavailable:** start local MongoDB or check Atlas credentials, URI/database name and your current IP allowlist. Both panels must use the same database.
- **API refuses to start:** replace the example `JWT_SECRET` and check port 5000 is free.
- **Student network/CORS error:** check API availability, `VITE_API_URL` and the matching `CLIENT_URL` browser origin. Restart after environment edits.
- **Port 5173 occupied:** stop the other process or choose another Vite port and update `CLIENT_URL`. Vite uses a strict port.
- **Login fails after reseeding:** sign out, refresh, then use the demo credentials. Old tokens reference IDs from the previous seed.
- **Staff shows old data/configuration:** refresh the page, or restart Streamlit after changing its MongoDB environment.
=======
# project-instiora
>>>>>>> 12610ad589836b8842513ee889cd2a44856ae309
>>>>>>> de5f3a52e9474ffeb5b95b297fa500f19d7da4a6
