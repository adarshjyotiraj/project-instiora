import { check } from 'k6';
import execution from 'k6/execution';
import http, { type Response } from 'k6/http';
import type { Options } from 'k6/options';

const roles = ['student', 'teacher', 'admin'] as const;
type Role = (typeof roles)[number];
type Account = { identifier: string; password: string };
type LoginCookies = { access: string; refresh: string };
type Session = LoginCookies & { actor: string };
type Sessions = Record<Role, Session[]>;

const baseUrl = (__ENV.K6_BASE_URL ?? '').replace(/\/$/, '');
const httpsOrigin = /^https:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d+)?$/i;
const localOrigin = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
if (!httpsOrigin.test(baseUrl) && !localOrigin.test(baseUrl)) {
  throw new Error('Set K6_BASE_URL to an HTTPS origin or a loopback HTTP origin.');
}

const profile = __ENV.K6_PROFILE ?? 'smoke';
if (profile !== 'smoke' && profile !== 'baseline') {
  throw new Error('K6_PROFILE must be smoke or baseline.');
}

const credentials = open(__ENV.K6_CREDENTIALS_FILE ?? './.env.load.json').replace(/^\uFEFF/, '');
const limit = 20;
const paged = `?page=1&limit=${limit}`;
const academic = '/api/academics';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function page(value: unknown, pageLimit = limit) {
  return record(value) && value.page === 1 && value.limit === pageLimit && Array.isArray(value.items)
    && value.items.length <= pageLimit && count(value.total) && value.total >= value.items.length;
}

function day(value: unknown) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function attendanceCounts(value: unknown) {
  if (!record(value)) return false;
  const { attended, missed, total, percentage } = value;
  return count(attended) && count(missed) && total === attended + missed
    && (percentage === null || (typeof percentage === 'number' && percentage >= 0 && percentage <= 100));
}

function attendanceSummary(value: unknown) {
  return record(value) && attendanceCounts(value) && attendanceCounts(value.extra);
}

type ReadRoute = { role: Role; route: string; query?: string; valid: (value: unknown) => boolean };
const routes = {
  studentDashboard: {
    role: 'student', route: `${academic}/student/dashboard`,
    valid: (value) => record(value) && day(value.today) && attendanceSummary(value.summary)
      && page(value.classes, 8) && page(value.subjects, 8) && count(value.belowThreshold),
  },
  studentAttendance: {
    role: 'student', route: `${academic}/student/attendance`, query: paged,
    valid: (value) => record(value) && attendanceSummary(value.summary)
      && page(value.subjects) && count(value.belowThreshold),
  },
  studentMarks: { role: 'student', route: `${academic}/student/marks`, query: paged, valid: page },
  studentFees: {
    role: 'student', route: '/api/v1/fees/student', query: paged,
    valid: (value) => record(value) && typeof value.currency === 'string' && record(value.totals)
      && count(value.totals.amount) && count(value.totals.paid) && count(value.totals.pending)
      && page(value.demands) && page(value.payments),
  },
  teacherDashboard: {
    role: 'teacher', route: `${academic}/teacher/dashboard`, query: paged,
    valid: (value) => record(value) && day(value.today) && count(value.pendingClasses) && page(value.classes),
  },
  adminDashboard: {
    role: 'admin', route: `${academic}/admin/dashboard`, query: paged,
    valid: (value) => record(value) && attendanceSummary(value.summary) && page(value.batches),
  },
} satisfies Record<string, ReadRoute>;

const readPlan: ReadRoute[] = [
  routes.studentDashboard, routes.studentAttendance, routes.teacherDashboard,
  routes.studentDashboard, routes.studentMarks, routes.studentAttendance,
  routes.adminDashboard, routes.studentDashboard, routes.studentAttendance,
  routes.teacherDashboard, routes.studentDashboard, routes.studentFees,
];

export const options: Options = {
  setupTimeout: '2m',
  teardownTimeout: '2m',
  scenarios: profile === 'smoke' ? {
    portal_reads: { executor: 'shared-iterations', vus: 1, iterations: readPlan.length, maxDuration: '30s' },
  } : {
    portal_reads: {
      executor: 'ramping-arrival-rate', startRate: 2, timeUnit: '1s', preAllocatedVUs: 12, maxVUs: 30,
      stages: [{ target: 8, duration: '10s' }, { target: 8, duration: '25s' }, { target: 2, duration: '10s' }],
      gracefulStop: '5s',
    },
  },
  thresholds: {
    'http_reqs{phase:read}': [`count>=${readPlan.length}`],
    'http_req_duration{phase:read}': ['p(95)<500', 'p(99)<1000'],
    'http_req_failed{phase:read}': ['rate==0'],
    'checks{phase:read}': ['rate==1'],
    dropped_iterations: ['count==0'],
  },
};

function accounts(): Record<Role, Account[]> {
  let data: unknown;
  try {
    data = JSON.parse(credentials);
  } catch {
    throw new Error('The k6 account file must contain valid JSON.');
  }
  if (!record(data)) throw new Error('The k6 account file must contain account arrays by role.');

  const result: Record<Role, Account[]> = { student: [], teacher: [], admin: [] };
  const seen = new Set<string>();
  for (const role of roles) {
    const rows = data[role];
    if (!Array.isArray(rows) || rows.length === 0) throw new Error(`Provide at least one ${role} account.`);
    for (const row of rows) {
      if (!record(row) || typeof row.identifier !== 'string' || !row.identifier.trim()
        || typeof row.password !== 'string' || !row.password) {
        throw new Error(`Each ${role} account needs an identifier and password.`);
      }
      const identifier = row.identifier.trim();
      if (seen.has(identifier.toLowerCase())) throw new Error('Each k6 account identifier must be unique.');
      seen.add(identifier.toLowerCase());
      result[role].push({ identifier, password: row.password });
    }
  }
  return result;
}

function json(response: Response): unknown {
  try {
    return response.json();
  } catch {
    return null;
  }
}

function revoke(sessions: LoginCookies[]) {
  let failed = 0;
  const route = '/api/auth/logout';
  for (const session of sessions) {
    const response = http.post(`${baseUrl}${route}`, null, {
      cookies: { instiora_access: session.access, instiora_refresh: session.refresh },
      redirects: 0, timeout: '5s', responseType: 'none',
      tags: { name: route, route, phase: 'teardown' },
    });
    if (response.status !== 204) failed++;
  }
  return failed;
}

export function setup(): Sessions {
  const configured = accounts();
  const sessions: Sessions = { student: [], teacher: [], admin: [] };
  const created: LoginCookies[] = [];
  const route = '/api/auth/login';
  try {
    for (const role of roles) {
      for (const [index, account] of configured[role].entries()) {
        const response = http.post(`${baseUrl}${route}`, JSON.stringify(account), {
          jar: new http.CookieJar(), redirects: 0, timeout: '5s', responseType: 'text',
          headers: { 'Content-Type': 'application/json' }, tags: { name: route, route, role, phase: 'setup' },
        });
        const access = response.cookies.instiora_access?.[0]?.value ?? '';
        const refresh = response.cookies.instiora_refresh?.[0]?.value ?? '';
        if (access || refresh) created.push({ access, refresh });
        if (response.status !== 200) {
          throw new Error(`Login failed for ${role} account ${index + 1} (HTTP ${response.status}).`);
        }
        const body = json(response);
        const user = record(body) ? body.user : null;
        if (!record(user) || user.role !== role || typeof user.id !== 'string' || user.mustChangePassword !== false
          || !access || !refresh) {
          throw new Error(`Check the role, password-change status, and session cookies for ${role} account ${index + 1}.`);
        }
        sessions[role].push({ actor: `${user.id}:${role}`, access, refresh });
      }
    }
    return sessions;
  } catch (error) {
    const failed = revoke(created);
    if (failed) console.error(`Could not revoke ${failed} sessions after setup failed.`);
    throw error;
  }
}

export default function portalRead(sessions: Sessions) {
  const iteration = execution.scenario.iterationInTest;
  const route = readPlan[iteration % readPlan.length]!;
  const roleSessions = sessions[route.role];
  const session = roleSessions[Math.floor(iteration / readPlan.length) % roleSessions.length]!;
  const tags = { name: route.route, route: route.route, role: route.role, phase: 'read' };
  const response = http.get(`${baseUrl}${route.route}${route.query ?? ''}`, {
    cookies: { instiora_access: session.access },
    headers: { 'X-Instiora-Actor': session.actor },
    redirects: 0, timeout: '5s', responseType: 'text', responseCallback: http.expectedStatuses(200), tags,
  });
  check(response, { [`${route.route} returns HTTP 200 and the expected JSON`]: (value) =>
    value.status === 200 && route.valid(json(value)) }, tags);
}

export function teardown(sessions: Sessions) {
  const failed = revoke(roles.flatMap((role) => sessions[role]));
  if (failed) throw new Error(`Could not revoke ${failed} k6 sessions.`);
}
