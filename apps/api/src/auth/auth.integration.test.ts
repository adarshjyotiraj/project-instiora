import { createHash } from 'node:crypto';
import express, { type ErrorRequestHandler } from 'express';
import { decodeJwt } from 'jose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createConnection, Types, type Connection } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '../errors.js';
import { createAuthModels } from '../models/auth.js';
import type { AuthDependencies } from './context.js';
import { hashPassword } from './crypto.js';
import { createAuthRouter, createRequireAuth } from './router.js';

const instituteId = new Types.ObjectId();
const otherInstituteId = new Types.ObjectId();
const password = 'first-password-for-test';
const nextPassword = 'replacement-password-for-test';
const jwtSecret = '0123456789abcdef'.repeat(4);
const base = '/api/auth';

function cookie(response: request.Response, name: string) {
  const headers = response.get('set-cookie') as unknown as string[];
  const header = headers.find((value) => value.startsWith(`${name}=`));
  expect(header).toBeDefined();
  return header!;
}

const access = 'instiora_access';
const refresh = 'instiora_refresh';
const cookiePair = (header: string) => header.split(';')[0]!;
const cookieValue = (header: string) => cookiePair(header).split('=')[1]!;

describe('password authentication', () => {
  let mongo: MongoMemoryReplSet | undefined;
  let connection: Connection | undefined;
  let models: ReturnType<typeof createAuthModels>;
  let app: express.Express;
  let passwordHash: string;
  const sentTokens = new Map<string, { token: string; expiresAt: Date }>();

  beforeAll(async () => {
    mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    connection = await createConnection(mongo.getUri()).asPromise();
    models = createAuthModels(connection);
    await models.initialize();
    passwordHash = await hashPassword(password);

    const deps: AuthDependencies = {
      models,
      instituteId,
      jwtSecret,
      secureCookies: true,
      sendPasswordReset: async ({ email, token, expiresAt }) => {
        sentTokens.set(email, { token, expiresAt });
      },
    };
    app = express();
    app.use(express.json());
    app.use(base, await createAuthRouter(deps));
    app.get('/api/private', createRequireAuth(deps), (_req, res) => {
      res.json(res.locals.user);
    });
    const handleError: ErrorRequestHandler = (error, _req, res, next) => {
      if (res.headersSent) {
        next(error);
        return;
      }
      if (error instanceof AppError) {
        res.status(error.status).json({ error: { code: error.code } });
      } else {
        res.status(500).json({ unexpected: String(error) });
      }
    };
    app.use(handleError);
  }, 180_000);

  beforeEach(async () => {
    sentTokens.clear();
    await Promise.all([
      models.Institute.deleteMany({ instituteId: { $in: [instituteId, otherInstituteId] } }),
      models.User.deleteMany({ instituteId: { $in: [instituteId, otherInstituteId] } }),
      models.RefreshSession.deleteMany({ instituteId }),
      models.RefreshToken.deleteMany({ instituteId }),
      models.AuditLog.deleteMany({ instituteId }),
    ]);
    await models.Institute.create({ _id: instituteId, instituteId, name: 'Instiora Test' });
    await models.User.create({
      instituteId,
      displayName: 'Test Student',
      username: 'test.student',
      email: 'student@example.test',
      passwordHash,
      role: 'student',
      mustChangePassword: true,
    });
  });

  afterAll(async () => {
    await connection?.close();
    await mongo?.stop();
  });

  const login = () => request(app).post(`${base}/login`).send({
    identifier: 'TEST.Student ',
    password,
    portal: 'student',
  });

  it('authenticates against the configured institute and sends only HttpOnly session cookies', async () => {
    const response = await login().expect(200);
    expect(response.body).toEqual({
      user: { id: expect.any(String), displayName: 'Test Student', role: 'student', mustChangePassword: true },
    });
    const accessHeader = cookie(response, access);
    expect(accessHeader).toContain('Path=/api;');
    const refreshHeader = cookie(response, refresh);
    expect(refreshHeader).toContain('Path=/api/auth;');
    for (const header of [accessHeader, refreshHeader]) {
      expect(header).toContain('HttpOnly');
      expect(header).toContain('Secure');
      expect(header).toContain('SameSite=Strict');
    }
    const { exp, iat } = decodeJwt(cookieValue(accessHeader));
    expect(exp! - iat!).toBe(900);
    const refreshHash = createHash('sha256').update(cookieValue(refreshHeader)).digest('hex');
    expect(await models.RefreshToken.exists({ instituteId, tokenHash: refreshHash })).toBeTruthy();
    await request(app).get(`${base}/me`).set('Cookie', cookiePair(accessHeader)).expect(200, response.body);
  });

  it('enforces the current institute and requested portal', async () => {
    await models.User.create({
      instituteId: otherInstituteId,
      displayName: 'Other Staff',
      username: 'other.staff',
      email: 'other.staff@example.test',
      passwordHash,
      role: 'staff',
    });
    for (const identifier of ['other.staff', 'test.student']) {
      const response = await request(app).post(`${base}/login`).send({
        identifier, password, portal: 'staff',
      }).expect(401);
      expect(response.body.error.code).toBe('INVALID_CREDENTIALS');
      expect(response.get('set-cookie')).toBeUndefined();
    }
  });

  it('allows multiple username-only students to sign in', async () => {
    await models.User.create(['one', 'two'].map((name) => ({
      instituteId,
      displayName: `Student ${name}`,
      username: `student.${name}`,
      passwordHash,
      role: 'student',
    })));
    await request(app).post(`${base}/login`)
      .send({ identifier: 'student.two', password, portal: 'student' }).expect(200);
  });

  it('uses the institute’s password policy immediately', async () => {
    await request(app).get(`${base}/methods`).expect(200, {
      passwordLoginEnabled: true, instituteName: 'Instiora Test',
    });
    await models.Institute.updateOne({ instituteId }, { $set: { 'settings.passwordLoginEnabled': false } });
    await request(app).get(`${base}/methods`).expect(200, {
      passwordLoginEnabled: false, instituteName: 'Instiora Test',
    });
    await login().expect(403);
    expect(await models.AuditLog.countDocuments({ instituteId, event: 'login_failed' })).toBe(1);
  });

  it('does not create a password via account recovery for an SSO-only registration', async () => {
    await models.User.updateOne({ instituteId, username: 'test.student' }, { $unset: { passwordHash: 1 } });
    await request(app).post(`${base}/forgot-password`).send({ email: 'student@example.test' }).expect(204);
    expect(sentTokens.size).toBe(0);
  });

  it('audits invalid login fields without retaining submitted identifiers', async () => {
    const identifier = 'student@example.test';
    await request(app).post(`${base}/login`).send({ identifier }).expect(400);
    const event = await models.AuditLog.findOne({ instituteId, event: 'login_failed' }).lean();
    expect(event).toBeTruthy();
    expect(JSON.stringify(event)).not.toContain(identifier);
    expect(event?.userId).toBeUndefined();
  });

  it('audits login while the configured institute is unavailable', async () => {
    await models.Institute.deleteOne({ _id: instituteId, instituteId });
    const response = await login().expect(503);
    expect(response.body.error.code).toBe('INSTITUTE_NOT_CONFIGURED');
    expect(await models.AuditLog.countDocuments({ instituteId, event: 'login_failed' })).toBe(1);
  });

  it('uses the current database role when restoring an authenticated session', async () => {
    const response = await login().expect(200);
    await models.User.updateOne({ instituteId, username: 'test.student' }, { $set: { role: 'teacher' } });
    const restored = await request(app).get(`${base}/me`).set('Cookie', cookiePair(cookie(response, access))).expect(200);
    expect(restored.body.user.role).toBe('teacher');
  });

  it('restricts first sign-in and updates the password while revoking prior sessions', async () => {
    const first = await login().expect(200);
    const second = await login().expect(200);
    const accessCookie = cookiePair(cookie(first, access));
    const beforeChange = await request(app).get('/api/private').set('Cookie', accessCookie).expect(403);
    expect(beforeChange.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const changed = await request(app).post(`${base}/change-password`).set('Cookie', accessCookie)
      .send({ currentPassword: password, newPassword: nextPassword }).expect(200);
    expect(changed.body.user.mustChangePassword).toBe(false);
    await request(app).get('/api/private').set('Cookie', cookiePair(cookie(changed, access))).expect(200);
    await request(app).get(`${base}/me`).set('Cookie', accessCookie).expect(401);
    await request(app).post(`${base}/refresh`).set('Cookie', cookiePair(cookie(second, refresh))).expect(401);
    await login().expect(401);
    await request(app).post(`${base}/login`).send({ identifier: 'student@example.test', password: nextPassword })
      .expect(200);
    expect(await models.AuditLog.exists({ instituteId, event: 'password_changed' })).toBeTruthy();
  });

  it('revokes a rotating session when a previously used refresh token is presented again', async () => {
    const first = await login().expect(200);
    const oldRefresh = cookiePair(cookie(first, refresh));
    const rotated = await request(app).post(`${base}/refresh`).set('Cookie', oldRefresh).expect(200);
    const newRefresh = cookiePair(cookie(rotated, refresh));
    expect(newRefresh).not.toEqual(oldRefresh);
    await request(app).post(`${base}/refresh`).set('Cookie', oldRefresh).expect(401);
    await request(app).post(`${base}/refresh`).set('Cookie', newRefresh).expect(401);
    await request(app).get(`${base}/me`).set('Cookie', cookiePair(cookie(rotated, access))).expect(401);
    expect(await models.AuditLog.countDocuments({ instituteId, event: 'refresh_reuse' })).toBe(1);
  });

  it('revokes a session at logout even when only the refresh cookie is available', async () => {
    const first = await login().expect(200);
    const refreshCookie = cookiePair(cookie(first, refresh));
    const loggedOut = await request(app).post(`${base}/logout`).set('Cookie', refreshCookie).expect(204);
    expect(cookiePair(cookie(loggedOut, access))).toBe('instiora_access=');
    expect(cookiePair(cookie(loggedOut, refresh))).toBe('instiora_refresh=');
    await request(app).get(`${base}/me`).set('Cookie', cookiePair(cookie(first, access))).expect(401);
    await request(app).post(`${base}/refresh`).set('Cookie', refreshCookie).expect(401);
    expect(await models.AuditLog.exists({ instituteId, event: 'logout' })).toBeTruthy();
  });

  it('locks an account after repeated failures and allows it again after the lock expires', async () => {
    const wrongPassword = () => request(app).post(`${base}/login`).send({
      identifier: 'test.student', password: 'incorrect-password',
    }).expect(401);
    for (let i = 0; i < 5; i += 1) await wrongPassword();
    await login().expect(401);
    expect(await models.AuditLog.countDocuments({ instituteId, event: 'login_failed' })).toBe(6);
    await models.User.updateOne({ instituteId, username: 'test.student' }, { $set: { lockedUntil: new Date(0) } });
    await login().expect(200);
  });

  it('issues a single-use password reset link and revokes all prior sessions', async () => {
    const session = await login().expect(200);
    const forgot = (email: string) => request(app).post(`${base}/forgot-password`).send({ email }).expect(204);
    await forgot('unknown@example.test');
    await forgot('STUDENT@example.test');
    expect([...sentTokens.keys()]).toEqual(['student@example.test']);
    const { token, expiresAt } = sentTokens.get('student@example.test')!;
    const user = await models.User.findOne({ instituteId, email: 'student@example.test' }).select('+resetExpiresAt').lean();
    expect(expiresAt).toBeInstanceOf(Date);
    expect(expiresAt).toEqual(user?.resetExpiresAt);
    const reset = () => request(app).post(`${base}/reset-password`).send({ token, newPassword: nextPassword });
    const results = await Promise.all([reset(), reset()]);
    expect(results.map(({ status }) => status).sort()).toEqual([204, 400]);
    await request(app).get(`${base}/me`).set('Cookie', cookiePair(cookie(session, access))).expect(401);
    await request(app).post(`${base}/refresh`).set('Cookie', cookiePair(cookie(session, refresh))).expect(401);
    const newLogin = await request(app).post(`${base}/login`)
      .send({ identifier: 'test.student', password: nextPassword }).expect(200);
    expect(newLogin.body.user.mustChangePassword).toBe(false);
    expect(await models.AuditLog.countDocuments({ instituteId, event: 'password_reset' })).toBe(1);
  });
});
