import { MemoryStore } from 'express-rate-limit';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createConnection, Types, type Connection } from 'mongoose';
import assert from 'node:assert/strict';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createAcademicModels } from '../academics/models.js';
import { createApp } from '../app.js';
import { hashPassword } from '../auth/crypto.js';
import { createAuthRouter } from '../auth/router.js';
import { parseEnv } from '../env.js';
import { createAuthModels } from '../models/auth.js';
import { createLogger } from '../observability.js';
import { createCommunicationModels } from './models.js';
import { createCommunicationRouter, type CampusPublicationAlert } from './router.js';

const instituteId = new Types.ObjectId();
const otherInstituteId = new Types.ObjectId();
const password = 'campus-password-for-test';
const api = '/api/v1/communication';
const origin = 'http://localhost:5173';
const config = parseEnv({
  NODE_ENV: 'test', MONGODB_URI: 'mongodb://localhost/erp', REDIS_URL: 'redis://localhost:6379',
  TENANT_INSTITUTE_ID: instituteId.toString(), JWT_SECRET: 'b7'.repeat(32), COOKIE_SECURE: 'false',
  WEB_ORIGINS: origin, STUDENT_WEB_URL: origin, STAFF_WEB_URL: `${origin}/staff/`, LOG_LEVEL: 'silent',
});

let replica: MongoMemoryReplSet;
let connection: Connection;
let app: ReturnType<typeof createApp>;
let communication: ReturnType<typeof createCommunicationModels>;
let physicsBatchId: Types.ObjectId;
let chemistryBatchId: Types.ObjectId;
let subjectId: Types.ObjectId;
let slotId: Types.ObjectId;
let foreignSlotId: Types.ObjectId;

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  connection = await createConnection(replica.getUri(), { serverSelectionTimeoutMS: 10_000 }).asPromise();
  const models = createAuthModels(connection);
  const academics = createAcademicModels(connection);
  communication = createCommunicationModels(connection);
  await Promise.all([models.initialize(), academics.initialize(), communication.initialize()]);
  await models.Institute.create([
    { _id: instituteId, instituteId, name: 'Campus College' },
    { _id: otherInstituteId, instituteId: otherInstituteId, name: 'Other College' },
  ]);
  const passwordHash = await hashPassword(password);
  const accounts = await models.User.create([
    { username: 'campus.admin', displayName: 'Campus Admin', role: 'admin' },
    { username: 'campus.teacher', displayName: 'Physics Teacher', role: 'teacher' },
    { username: 'campus.teacher2', displayName: 'Chemistry Teacher', role: 'teacher' },
    { username: 'campus.student', displayName: 'Physics Student', role: 'student' },
    { username: 'campus.student2', displayName: 'Chemistry Student', role: 'student' },
  ].map((account) => ({ ...account, instituteId, passwordHash, mustChangePassword: false })));
  const [, teacher, otherTeacher, student, otherStudent] = accounts;
  assert(teacher && otherTeacher && student && otherStudent);
  const term = await academics.Term.create({ instituteId, name: 'Test Term', startsOn: '2026-01-01', endsOn: '2026-12-31' });
  const [physicsBatch, chemistryBatch] = await academics.Batch.create([
    { instituteId, course: 'Physics', year: 1, semester: 1, section: 'A' },
    { instituteId, course: 'Chemistry', year: 1, semester: 1, section: 'A' },
  ]);
  assert(physicsBatch && chemistryBatch);
  physicsBatchId = physicsBatch._id;
  chemistryBatchId = chemistryBatch._id;
  const subject = await academics.Subject.create({ instituteId, name: 'Experiments', code: 'EXP101', type: 'core' });
  subjectId = subject._id;
  await academics.StudentProfile.create([
    { instituteId, userId: student._id, batchId: physicsBatchId },
    { instituteId, userId: otherStudent._id, batchId: chemistryBatchId },
  ]);
  await academics.Enrollment.create([
    { instituteId, studentId: student._id, termId: term._id, batchId: physicsBatchId, subjectId },
    { instituteId, studentId: otherStudent._id, termId: term._id, batchId: chemistryBatchId, subjectId },
  ]);
  const [slot, foreignSlot] = await academics.TimetableSlot.create([
    { instituteId, teacherId: teacher._id, termId: term._id, batchId: physicsBatchId, subjectId, weekday: 1, startTime: '10:00', endTime: '11:00' },
    { instituteId, teacherId: otherTeacher._id, termId: term._id, batchId: chemistryBatchId, subjectId, weekday: 1, startTime: '10:00', endTime: '11:00' },
  ]);
  assert(slot && foreignSlot);
  slotId = slot._id;
  foreignSlotId = foreignSlot._id;
  const deps = { models, instituteId, jwtSecret: config.JWT_SECRET };
  app = createApp({
    config, logger: createLogger(config), checkReadiness: async () => true,
    createRateLimitStore: () => new MemoryStore(),
    auth: await createAuthRouter({ ...deps, secureCookies: false, sendPasswordReset: async () => {} }),
    communication: createCommunicationRouter({
      ...deps, academics, communication, timeZone: config.INSTITUTE_TIME_ZONE,
      async notifyPublication(alert, session) {
        await connection.collection<CampusPublicationAlert>('test_publication_alerts').insertOne(alert, { session });
        if (alert.title === 'Unavailable') throw new Error('Notification write failed');
      },
    }),
  });
}, 180_000);

afterAll(async () => {
  await connection?.close();
  await replica?.stop();
});

async function signIn(identifier: string) {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ identifier, password }).expect(200);
  return agent;
}

it('shows only authorized publications and filters calendar dates and category', async () => {
  const [admin, teacher, student] = await Promise.all([
    signIn('campus.admin'), signIn('campus.teacher'), signIn('campus.student'),
  ]);
  await request(app).get(`${api}/notices`).expect(401);
  const event = { kind: 'event', title: 'Science fair', body: 'Visit the first-floor hall.', audience: 'students', startsOn: '2026-03-02', endsOn: '2026-03-04' };
  const foreign = await communication.Publication.create({ ...event, instituteId: otherInstituteId, publishedAt: new Date() });
  await teacher.post(`${api}/publications`).send(event).expect(403);
  const { body: draft } = await admin.post(`${api}/publications`).send(event).expect(201);
  await student.get(`${api}/publications/${draft.id}`).expect(404);
  await admin.post(`${api}/publications/${draft.id}/publish`).expect(200);
  await admin.post(`${api}/publications/${draft.id}/publish`).expect(200);
  expect(await connection.collection('test_publication_alerts').countDocuments({ sourceId: draft.id })).toBe(1);
  await student.get(`${api}/publications/${foreign._id.toString()}`).expect(404);
  await teacher.get(`${api}/publications/${draft.id}`).expect(404);
  expect((await student.get(`${api}/notices`).expect(200)).body.items).toMatchObject([{ id: draft.id }]);
  expect((await student.get(`${api}/calendar?from=2026-03-04&to=2026-03-05&kind=event`).expect(200)).body.items)
    .toMatchObject([{ id: draft.id }]);
  expect((await student.get(`${api}/calendar?from=2026-03-05&kind=event`).expect(200)).body.items).toEqual([]);
  expect((await student.get(`${api}/calendar?from=2026-03-04&kind=holiday`).expect(200)).body.items).toEqual([]);
  await admin.patch(`${api}/publications/${draft.id}`).send(event).expect(409);
  const { body: failsToPublish } = await admin.post(`${api}/publications`).send({ ...event, title: 'Unavailable' }).expect(201);
  await admin.post(`${api}/publications/${failsToPublish.id}/publish`).expect(500);
  await student.get(`${api}/publications/${failsToPublish.id}`).expect(404);
  expect(await connection.collection('test_publication_alerts').countDocuments({ sourceId: failsToPublish.id })).toBe(0);
});

it('admits only enrolled leave applications and permits one review by its assigned teacher', async () => {
  const [admin, teacher, otherTeacher, student, otherStudent] = await Promise.all([
    signIn('campus.admin'), signIn('campus.teacher'), signIn('campus.teacher2'), signIn('campus.student'), signIn('campus.student2'),
  ]);
  const payload = { startsOn: '2026-03-02', endsOn: '2026-03-03', slotId: slotId.toString(), reason: 'Medical appointment' };
  const choices = await student.get(`${api}/leaves/choices?startsOn=${payload.startsOn}&endsOn=${payload.endsOn}`).expect(200);
  expect(choices.body.items).toMatchObject([{ slotId: slotId.toString(), teacherName: 'Physics Teacher' }]);
  await student.post(`${api}/leaves`).send({ ...payload, slotId: foreignSlotId.toString() }).expect(404);
  const { body: leave } = await student.post(`${api}/leaves`).send(payload).expect(201);
  const review = `${api}/leaves/${leave.id}/review`;
  expect(leave).toMatchObject({ status: 'pending', reason: payload.reason, teacherName: 'Physics Teacher' });
  expect((await otherStudent.get(`${api}/leaves`).expect(200)).body.items).toEqual([]);
  const adminLeaves = (await admin.get(`${api}/leaves?status=pending`).expect(200)).body.items;
  expect(adminLeaves).toMatchObject([{ id: leave.id, status: 'pending' }]);
  expect(adminLeaves[0]).not.toHaveProperty('reason');
  await admin.post(review).send({ status: 'approved' }).expect(403);
  await otherTeacher.post(review).send({ status: 'approved' }).expect(404);
  await teacher.post(review).send({ status: 'approved', note: 'Take care.' }).expect(200);
  await teacher.post(review).send({ status: 'rejected' }).expect(409);
  expect((await student.get(`${api}/leaves`).expect(200)).body.items).toMatchObject([{ id: leave.id, status: 'approved', reviewNote: 'Take care.' }]);
});

it('restricts syllabus reads to the student course and teacher writes to assigned courses', async () => {
  const [admin, teacher, student, otherStudent] = await Promise.all([
    signIn('campus.admin'), signIn('campus.teacher'), signIn('campus.student'), signIn('campus.student2'),
  ]);
  const syllabus = { batchId: physicsBatchId.toString(), subjectId: subjectId.toString(), title: 'Physics syllabus', body: 'Experiments and lab safety.' };
  const chemistry = { ...syllabus, batchId: chemistryBatchId.toString(), title: 'Chemistry syllabus' };
  await student.post(`${api}/syllabus`).send(syllabus).expect(403);
  await teacher.post(`${api}/syllabus`).send(chemistry).expect(404);
  const { body: written } = await teacher.post(`${api}/syllabus`).send(syllabus).expect(201);
  await admin.post(`${api}/syllabus`).send(chemistry).expect(201);
  expect((await student.get(`${api}/syllabus`).expect(200)).body.items).toMatchObject([{ id: written.id, course: 'Physics' }]);
  expect((await otherStudent.get(`${api}/syllabus`).expect(200)).body.items).toMatchObject([{ course: 'Chemistry' }]);
});
