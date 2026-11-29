import { MemoryStore } from 'express-rate-limit';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Types, type Connection } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { hashPassword } from '../auth/crypto.js';
import { createAuthRouter } from '../auth/router.js';
import { parseEnv } from '../env.js';
import { createAuthModels } from '../models/auth.js';
import { createLogger } from '../observability.js';
import { connectMongo } from '../runtime.js';
import { createAuditRouter } from './router.js';

const instituteId = new Types.ObjectId();
const foreignInstituteId = new Types.ObjectId();
const userId = new Types.ObjectId();
const entityId = new Types.ObjectId();
const studentId = new Types.ObjectId();
const firstId = new Types.ObjectId('000000000000000000000001');
const secondId = new Types.ObjectId('000000000000000000000002');
const occurredAt = new Date('2026-10-01T09:00:00Z');
const password = 'audit-integration-test-password';
const origin = 'http://localhost:5173';
const endpoint = '/api/v1/audit';
const config = parseEnv({
  NODE_ENV: 'test', MONGODB_URI: 'mongodb://localhost/erp', REDIS_URL: 'redis://localhost:6379',
  TENANT_INSTITUTE_ID: instituteId.toString(), JWT_SECRET: '61'.repeat(32), COOKIE_SECURE: 'false',
  WEB_ORIGINS: origin, STUDENT_WEB_URL: origin, STAFF_WEB_URL: `${origin}/staff/`, LOG_LEVEL: 'silent',
});

let replica: MongoMemoryReplSet;
let connection: Connection;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  connection = await connectMongo(replica.getUri());
  const models = createAuthModels(connection);
  await models.initialize();
  await models.Institute.create({ _id: instituteId, instituteId, name: 'Audit College' });
  const passwordHash = await hashPassword(password);
  await models.User.create([
    { _id: userId, username: 'audit.admin', role: 'admin' },
    { username: 'audit.teacher', role: 'teacher' },
    { username: 'audit.staff', role: 'staff' },
    { username: 'audit.student', role: 'student' },
  ].map((account) => ({ instituteId, displayName: account.username, passwordHash, mustChangePassword: false, ...account })));
  // Insert directly to simulate legacy records with fields outside the current schema.
  await models.AuditLog.collection.insertMany([
    { _id: firstId, instituteId, event: 'attendance_updated', occurredAt },
    { _id: secondId, instituteId, event: 'attendance_updated', occurredAt, userId, entityId, studentId,
      requestId: 'test-request', privatePayload: 'legacy metadata' },
    { instituteId: foreignInstituteId, event: 'attendance_updated', occurredAt },
  ]);
  const deps = { instituteId, models, jwtSecret: config.JWT_SECRET };
  app = createApp({
    config, logger: createLogger(config), checkReadiness: async () => true,
    createRateLimitStore: () => new MemoryStore(),
    auth: await createAuthRouter({ ...deps, secureCookies: false, sendPasswordReset: async () => {} }),
    audit: createAuditRouter(deps),
  });
}, 180_000);

afterAll(async () => {
  await connection?.close();
  await replica?.stop();
});

async function signIn(role: 'admin' | 'teacher' | 'staff' | 'student') {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ identifier: `audit.${role}`, password }).expect(200);
  return agent;
}

it('requires an authenticated administrator with a current portal account', async () => {
  await request(app).get(endpoint).expect(401);
  for (const role of ['teacher', 'staff', 'student'] as const) {
    await (await signIn(role)).get(endpoint).expect(403);
  }
  await (await signIn('admin')).get(endpoint).set('X-Instiora-Actor', `${studentId}:admin`).expect(409);
});

it('returns only local audit metadata in stable chronological pages', async () => {
  const admin = await signIn('admin');
  const first = await admin.get(endpoint).query({ event: 'attendance_updated', page: 1, limit: 1 }).expect(200);
  expect(first.headers['cache-control']).toBe('no-store');
  expect(first.body).toEqual({
    items: [{ id: secondId.toHexString(), event: 'attendance_updated', occurredAt: '2026-10-01T09:00:00.000Z',
      userId: userId.toHexString(), entityId: entityId.toHexString(), studentId: studentId.toHexString(), requestId: 'test-request' }],
    page: 1, limit: 1, total: 2,
  });
  const second = await admin.get(endpoint).query({ event: 'attendance_updated', page: 2, limit: 1 }).expect(200);
  expect(second.body).toEqual({
    items: [{ id: firstId.toHexString(), event: 'attendance_updated', occurredAt: '2026-10-01T09:00:00.000Z' }],
    page: 2, limit: 1, total: 2,
  });
  expect((await admin.get(endpoint).query({ event: 'mark_updated' }).expect(200)).body).toEqual({
    items: [], page: 1, limit: 25, total: 0,
  });
});

it('rejects invalid filters and pagination bounds', async () => {
  const admin = await signIn('admin');
  for (const query of ['event=made_up', 'event=login&event=logout', 'page=0', 'limit=101', 'instituteId=other']) {
    expect((await admin.get(`${endpoint}?${query}`).expect(400)).body.error.code).toBe('VALIDATION_ERROR');
  }
});
