# Instiora

Instiora is a college ERP with separate student and staff portals. Phase 0 provides the authentication and deployment foundation. See the [architecture](docs/ARCHITECTURE.md) and [assumptions](docs/ASSUMPTIONS.md) for the design and phase boundaries.

## Local configuration

Copy `.env.example` to `.env` and paste the generated value into `JWT_SECRET`. Both API replicas use this same secret to validate sessions.

```sh
cp .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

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
| Staff | `demo.admin` | `InstioraAdminTest!23` |
| Student, first sign-in requires a password change | `demo.first` | `InstioraFirstTest!23` |

To test password reset with Mailpit, request a link for `student@instiora.test` from the student portal or `admin@instiora.test` from the staff portal.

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
