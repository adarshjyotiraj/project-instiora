import { Router } from 'express';
import { MemoryStore } from 'express-rate-limit';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createConnection, Types, type Connection } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../../app.js';
import { hashPassword } from '../../auth/crypto.js';
import { createAuthRouter, createRequireAuth, requireExpectedActor } from '../../auth/router.js';
import { parseEnv } from '../../env.js';
import { createAuthModels } from '../../models/auth.js';
import { createLogger } from '../../observability.js';
import { createCampusAccess } from '../access.js';
import { createCampusModels } from '../models.js';
import { createLibraryModels } from './models.js';
import { createLibraryRouter } from './router.js';

const instituteId = new Types.ObjectId();
const otherInstituteId = new Types.ObjectId();
const api = '/api/v1/campus/library';
const password = 'campus-library-test-password';
const origin = 'http://localhost:5173';
const config = parseEnv({
  NODE_ENV: 'test', MONGODB_URI: 'mongodb://localhost/erp', REDIS_URL: 'redis://localhost:6379',
  TENANT_INSTITUTE_ID: instituteId.toString(), JWT_SECRET: '7d'.repeat(32), COOKIE_SECURE: 'false',
  WEB_ORIGINS: origin, STUDENT_WEB_URL: origin, STAFF_WEB_URL: `${origin}/staff/`, LOG_LEVEL: 'silent',
});
const book = { title: 'Modern Calculus', author: 'Jane Adams', catalogCode: 'CALC-101', totalCopies: 1 };

let replica: MongoMemoryReplSet;
let connection: Connection;
let app: ReturnType<typeof createApp>;
let studentId: string;
let foreignBookId: string;
let models: ReturnType<typeof createAuthModels>;
let campus: ReturnType<typeof createCampusModels>;

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  connection = await createConnection(replica.getUri(), { serverSelectionTimeoutMS: 10_000 }).asPromise();
  models = createAuthModels(connection);
  campus = createCampusModels(connection);
  const library = createLibraryModels(connection);
  await Promise.all([models.initialize(), campus.initialize(), library.initialize()]);
  await models.Institute.create([
    { _id: instituteId, instituteId, name: 'Institute A' },
    { _id: otherInstituteId, instituteId: otherInstituteId, name: 'Institute B' },
  ]);
  const passwordHash = await hashPassword(password);
  const student = await models.User.create({
    username: 'library.student', displayName: 'Library Student', role: 'student', instituteId, passwordHash, mustChangePassword: false,
  });
  studentId = student._id.toString();
  const others = await models.User.create([
    { username: 'library.admin', displayName: 'Library Admin', role: 'admin' },
    { username: 'library.teacher', displayName: 'Library Teacher', role: 'teacher' },
    { username: 'library.staff', displayName: 'Library Staff', role: 'staff' },
    { username: 'library.student2', displayName: 'Other Student', role: 'student' },
  ].map((account) => ({ instituteId, passwordHash, mustChangePassword: false, ...account })));
  await campus.InstituteModule.create({ instituteId, module: 'library', enabled: true });
  await campus.StudentService.create([
    { instituteId, studentId: student._id, service: 'library', active: true },
    ...others.filter(({ role }) => role === 'student').map(({ _id }) => ({ instituteId, studentId: _id, service: 'library', active: true })),
  ]);
  const foreignBook = await library.Book.create({ ...book, instituteId: otherInstituteId });
  foreignBookId = foreignBook._id.toString();
  const deps = { instituteId, jwtSecret: config.JWT_SECRET, models };
  const campusRouter = Router();
  campusRouter.use(createRequireAuth(deps), requireExpectedActor);
  campusRouter.use('/library', createLibraryRouter({ ...deps, library, gate: createCampusAccess({ instituteId, campus }).gate }));
  app = createApp({
    config, logger: createLogger(config), checkReadiness: async () => true,
    createRateLimitStore: () => new MemoryStore(), passwordLoginLimit: 100,
    auth: await createAuthRouter({ ...deps, secureCookies: false, sendPasswordReset: async () => {} }),
    campus: campusRouter,
  });
}, 180_000);

afterAll(async () => {
  await connection?.close();
  await replica?.stop();
});

async function signIn(identifier: string) {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ identifier: `library.${identifier}`, password }).expect(200);
  return agent;
}

it('validates and paginates the tenant catalog and protects inventory writes', async () => {
  const staff = await signIn('staff');
  const student = await signIn('student');
  const teacher = await signIn('teacher');
  await request(app).get(`${api}/books`).expect(401);
  await teacher.get(`${api}/books`).expect(403);
  await student.post(`${api}/books`).send(book).expect(403);
  await staff.post(`${api}/books`).send({ ...book, totalCopies: -1 }).expect(400);
  await staff.post(`${api}/books`).send({ ...book, catalogCode: 'ß'.repeat(33) }).expect(400);
  const { body: first } = await staff.post(`${api}/books`).send(book).expect(201);
  await staff.post(`${api}/books`).send({ ...book, catalogCode: 'calc-101' }).expect(409);
  await staff.post(`${api}/books`).send({ ...book, title: 'Applied Calculus', catalogCode: 'CALC-201' }).expect(201);

  const { body: page } = await student.get(`${api}/books?q=calculus&limit=1&page=2`).expect(200);
  expect(page).toMatchObject({ page: 2, limit: 1, total: 2, items: [{ id: first.id, availableCopies: 1 }] });
  expect((await student.get(`${api}/books?q=.*`).expect(200)).body.items).toEqual([]);
  await student.get(`${api}/books?status=archived`).expect(403);
  await student.post(`${api}/reservations`).send({ bookId: foreignBookId }).expect(404);

  await staff.patch(`${api}/books/${first.id}`).send({ ...book, title: 'Updated Calculus', revision: 0 }).expect(200);
  await staff.patch(`${api}/books/${first.id}`).send({ ...book, revision: 0 }).expect(409);
  await staff.patch(`${api}/books/${first.id}/status`).send({ archived: true, revision: 1 }).expect(200);
  expect((await student.get(`${api}/books?q=CALC-101`).expect(200)).body.items).toEqual([]);
  expect((await staff.get(`${api}/books?status=archived`).expect(200)).body.items)
    .toMatchObject([{ id: first.id, title: 'Updated Calculus', archived: true }]);
  await student.post(`${api}/reservations`).send({ bookId: first.id }).expect(404);
});

it('serializes the last copy and scopes reservations to their student', async () => {
  const admin = await signIn('admin');
  const staff = await signIn('staff');
  const student = await signIn('student');
  const other = await signIn('student2');
  const { body: last } = await admin.post(`${api}/books`).send({ ...book, catalogCode: 'LAST-COPY' }).expect(201);
  const claim = { bookId: last.id };
  const results = await Promise.all([student, other].map((actor) => actor.post(`${api}/reservations`).send(claim)));
  expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
  const firstWon = results[0]?.status === 201;
  const owner = firstWon ? student : other;
  const nonOwner = firstWon ? other : student;
  const reservation = results.find(({ status }) => status === 201)?.body;
  const reservationPath = `${api}/reservations/${reservation.id}`;

  const { body: own } = await owner.get(`${api}/reservations`).expect(200);
  expect(own.items).toMatchObject([{ id: reservation.id, status: 'reserved' }]);
  expect((await nonOwner.get(`${api}/reservations`).expect(200)).body.items).toEqual([]);
  await nonOwner.patch(reservationPath).send({ status: 'cancelled' }).expect(404);
  await owner.patch(reservationPath).send({ status: 'collected' }).expect(403);
  await staff.patch(reservationPath).send({ status: 'returned' }).expect(409);
  await staff.patch(`${api}/books/${last.id}/status`).send({ archived: true, revision: 0 }).expect(409);
  await staff.patch(reservationPath).send({ status: 'collected' }).expect(200);
  await owner.patch(reservationPath).send({ status: 'cancelled' }).expect(409);
  await staff.patch(reservationPath).send({ status: 'returned' }).expect(200);
  expect((await staff.get(`${api}/reservations?status=returned`).expect(200)).body.items)
    .toMatchObject([{ id: reservation.id, status: 'returned' }]);
  await nonOwner.post(`${api}/reservations`).send(claim).expect(201);
  const returnAudit = await models.AuditLog.countDocuments({ instituteId, entityId: reservation.id, event: 'library_reservation_updated' });
  expect(returnAudit).toBe(2);
});

it('keeps one open reservation per student without consuming an extra copy', async () => {
  const staff = await signIn('staff');
  const student = await signIn('student');
  const { body: stocked } = await staff.post(`${api}/books`).send({
    ...book, catalogCode: 'TWO-COPIES', totalCopies: 2,
  }).expect(201);
  const results = await Promise.all(
    [1, 2].map(() => student.post(`${api}/reservations`).send({ bookId: stocked.id })),
  );
  expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
  const reservation = results.find(({ status }) => status === 201)?.body;
  expect(reservation.studentId).toBe(studentId);
  expect((await staff.get(`${api}/books?q=TWO-COPIES`).expect(200)).body.items[0].availableCopies).toBe(1);
  await staff.patch(`${api}/books/${stocked.id}`).send({ ...book, catalogCode: 'TWO-COPIES', totalCopies: 0, revision: 0 }).expect(409);

  await student.patch(`${api}/reservations/${reservation.id}`).send({ status: 'cancelled' }).expect(200);
  expect((await staff.get(`${api}/books?q=TWO-COPIES`).expect(200)).body.items[0].availableCopies).toBe(2);
  await student.post(`${api}/reservations`).send({ bookId: stocked.id }).expect(201);
});

it('requires an active student service and an enabled institute module', async () => {
  const staff = await signIn('staff');
  const student = await signIn('student');
  const service = { instituteId, studentId, service: 'library' } as const;
  await campus.StudentService.updateOne(service, { active: false });
  expect((await student.get(`${api}/books`).expect(403)).body.error.code).toBe('SERVICE_INACTIVE');
  await staff.get(`${api}/books`).expect(200);

  await campus.StudentService.deleteOne(service);
  expect((await student.get(`${api}/reservations`).expect(403)).body.error.code).toBe('SERVICE_INACTIVE');
  await campus.StudentService.create({ ...service, active: true });
  await campus.InstituteModule.updateOne({ instituteId, module: 'library' }, { enabled: false });
  expect((await staff.get(`${api}/books`).expect(404)).body.error.code).toBe('CAMPUS_MODULE_DISABLED');
  expect((await student.get(`${api}/reservations`).expect(404)).body.error.code).toBe('CAMPUS_MODULE_DISABLED');
});
