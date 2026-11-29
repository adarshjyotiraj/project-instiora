import { emptyInstituteDirectory } from '@instiora/shared';
import { MemoryStore } from 'express-rate-limit';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Types, type Connection } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createAcademicModels } from '../academics/models.js';
import { createApp } from '../app.js';
import { hashPassword } from '../auth/crypto.js';
import { createAuthRouter } from '../auth/router.js';
import { createTransportModels } from '../campus-transport/models.js';
import { parseEnv } from '../env.js';
import { createAuthModels } from '../models/auth.js';
import { createLogger } from '../observability.js';
import { connectMongo } from '../runtime.js';
import { createLibraryModels } from './library/models.js';
import { createCampusModels } from './models.js';
import { createQrAttendanceModels } from './qr/models.js';
import { createCampusRouter } from './router.js';

const instituteId = new Types.ObjectId();
const otherInstituteId = new Types.ObjectId();
const studentId = new Types.ObjectId();
const otherStudentId = new Types.ObjectId();
const foreignStudentId = new Types.ObjectId();
const base = '/api/v1/campus';
const password = 'campus-integration-test-password';
const origin = 'http://localhost:5173';
const config = parseEnv({
  NODE_ENV: 'test', MONGODB_URI: 'mongodb://localhost/erp', REDIS_URL: 'redis://localhost:6379',
  TENANT_INSTITUTE_ID: instituteId.toString(), JWT_SECRET: 'a1'.repeat(32), COOKIE_SECURE: 'false',
  WEB_ORIGINS: origin, STUDENT_WEB_URL: origin, STAFF_WEB_URL: `${origin}/staff/`, LOG_LEVEL: 'silent',
});

let replica: MongoMemoryReplSet;
let connection: Connection;
let models: ReturnType<typeof createAuthModels>;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  connection = await connectMongo(replica.getUri());
  models = createAuthModels(connection);
  const academics = createAcademicModels(connection);
  const campus = createCampusModels(connection);
  const transport = createTransportModels(connection);
  const library = createLibraryModels(connection);
  const qr = createQrAttendanceModels(connection);
  await Promise.all([models, academics, campus, transport, library, qr].map((entry) => entry.initialize()));
  await models.Institute.create([
    { _id: instituteId, instituteId, name: 'Example College' },
    { _id: otherInstituteId, instituteId: otherInstituteId, name: 'Other College' },
  ]);
  await campus.InstituteModule.create({ instituteId: otherInstituteId, module: 'library', enabled: false });
  const passwordHash = await hashPassword(password);
  await models.User.create([
    { username: 'campus.admin', displayName: 'Administrator', role: 'admin' },
    { _id: studentId, username: 'campus.student', displayName: 'Anna Student', role: 'student' },
    { _id: otherStudentId, username: 'campus.student2', displayName: 'Zara Student', role: 'student' },
    { _id: foreignStudentId, instituteId: otherInstituteId, username: 'campus.foreign', displayName: 'Foreign Student', role: 'student' },
  ].map((account) => ({ instituteId, passwordHash, mustChangePassword: false, ...account })));
  const deps = { instituteId, models, jwtSecret: config.JWT_SECRET };
  app = createApp({
    config, logger: createLogger(config), checkReadiness: async () => true,
    createRateLimitStore: () => new MemoryStore(),
    auth: await createAuthRouter({ ...deps, secureCookies: false, sendPasswordReset: async () => {} }),
    campus: createCampusRouter({ ...deps, academics, timeZone: 'Asia/Kolkata', campus, transport, library, qr }),
  });
}, 180_000);

afterAll(async () => {
  await connection?.close();
  await replica?.stop();
});

async function signIn(role: 'admin' | 'student') {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ identifier: `campus.${role}`, password }).expect(200);
  return agent;
}

it('enforces administrative module switches before exposing a campus service', async () => {
  const admin = await signIn('admin');
  const student = await signIn('student');
  await request(app).get(`${base}/modules`).expect(401);
  expect((await student.get(`${base}/modules`).expect(200)).body).toEqual({
    transport: true, library: true, gallery: true, qr: true,
  });
  await student.put(`${base}/modules/library`).send({ enabled: false }).expect(403);
  await admin.put(`${base}/modules/unknown`).send({ enabled: false }).expect(400);
  await admin.put(`${base}/modules/library`).send({ enabled: 'false' }).expect(400);
  expect((await admin.put(`${base}/modules/library`).send({ enabled: false }).expect(200)).body.library).toBe(false);
  expect((await student.get(`${base}/library/books`).expect(404)).body.error.code).toBe('CAMPUS_MODULE_DISABLED');
  await admin.put(`${base}/modules/library`).send({ enabled: true }).expect(200);
  expect((await student.get(`${base}/library/books`).expect(403)).body.error.code).toBe('SERVICE_INACTIVE');
  expect(await models.AuditLog.countDocuments({ instituteId, event: 'campus_module_updated' })).toBe(2);
});

it('lists and activates only local student services, with page and search boundaries', async () => {
  const admin = await signIn('admin');
  const student = await signIn('student');
  await student.get(`${base}/services`).expect(403);
  await student.put(`${base}/services/${studentId}/transport`).send({ active: true }).expect(403);
  expect((await admin.get(`${base}/services?page=2&limit=1`).expect(200)).body).toMatchObject({
    page: 2, limit: 1, total: 2, items: [{ id: otherStudentId.toString(), services: { transport: false, library: false } }],
  });
  expect((await admin.get(`${base}/services?q=Foreign`).expect(200)).body.total).toBe(0);
  await admin.put(`${base}/services/${foreignStudentId}/transport`).send({ active: true }).expect(404);
  await admin.put(`${base}/services/${studentId}/transport`).send({ active: 'true' }).expect(400);
  expect((await student.get(`${base}/transport/me`).expect(200)).body).toEqual({ status: 'inactive' });
  await admin.put(`${base}/services/${studentId}/transport`).send({ active: true }).expect(200);
  expect((await student.get(`${base}/transport/me`).expect(200)).body).toEqual({ status: 'unassigned' });
  expect((await admin.get(`${base}/services?q=Anna`).expect(200)).body.items).toMatchObject([
    { id: studentId.toString(), services: { transport: true, library: false } },
  ]);
  expect(await models.AuditLog.countDocuments({ instituteId, event: 'campus_service_updated' })).toBe(1);
});

it('publishes the tenant directory after validating contact and social links', async () => {
  const admin = await signIn('admin');
  const student = await signIn('student');
  const input = { ...emptyInstituteDirectory, website: 'https://college.example', email: 'office@college.example',
    socialLinks: [{ label: 'College news', url: 'https://social.example/college' }] };
  await request(app).get(`${base}/directory`).expect(401);
  expect((await student.get(`${base}/directory`).expect(200)).body).toEqual({
    name: 'Example College', directory: emptyInstituteDirectory,
  });
  await student.put(`${base}/directory`).send(input).expect(403);
  await admin.put(`${base}/directory`).send({ ...input, website: 'http://college.example' }).expect(400);
  await admin.put(`${base}/directory`).send({ ...input, website: 'https://user:password@college.example' }).expect(400);
  await admin.put(`${base}/directory`).send(input).expect(200);
  expect((await student.get(`${base}/directory`).expect(200)).body).toEqual({ name: 'Example College', directory: input });
  expect((await models.Institute.findById(otherInstituteId).lean())?.directory).toBeUndefined();
  expect(await models.AuditLog.countDocuments({ instituteId, event: 'institute_directory_updated' })).toBe(1);
});
