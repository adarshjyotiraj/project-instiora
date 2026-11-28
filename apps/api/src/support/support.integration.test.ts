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
import { createSupportModels } from './models.js';
import { createSupportRouter } from './router.js';

const instituteId = new Types.ObjectId();
const otherInstituteId = new Types.ObjectId();
const api = '/api/v1/support';
const password = 'campus-help-desk-password';
const origin = 'http://localhost:5173';
const config = parseEnv({
  NODE_ENV: 'test', MONGODB_URI: 'mongodb://localhost/erp', REDIS_URL: 'redis://localhost:6379',
  TENANT_INSTITUTE_ID: instituteId.toString(), JWT_SECRET: 'c7'.repeat(32), COOKIE_SECURE: 'false',
  WEB_ORIGINS: origin, STUDENT_WEB_URL: origin, STAFF_WEB_URL: `${origin}/staff/`, LOG_LEVEL: 'silent',
});

let replica: MongoMemoryReplSet;
let connection: Connection;
let app: ReturnType<typeof createApp>;
let teacherId: string;
let replacementId: string;
let studentId: string;
let otherStudentId: string;
let staffId: string;
let foreignTeacherId: string;

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  connection = await createConnection(replica.getUri(), { serverSelectionTimeoutMS: 10_000 }).asPromise();
  const models = createAuthModels(connection);
  const academics = createAcademicModels(connection);
  const support = createSupportModels(connection);
  await Promise.all([models.initialize(), academics.initialize(), support.initialize()]);
  await models.Institute.create([
    { _id: instituteId, instituteId, name: 'Institute A' },
    { _id: otherInstituteId, instituteId: otherInstituteId, name: 'Institute B' },
  ]);
  const passwordHash = await hashPassword(password);
  const [admin, teacher, replacement, student, otherStudent, staff, foreignTeacher] = await models.User.create([
    { username: 'test.admin', displayName: 'Admin User', role: 'admin' },
    { username: 'test.teacher', displayName: 'Assigned Teacher', role: 'teacher' },
    { username: 'test.replacement', displayName: 'Replacement Teacher', role: 'teacher' },
    { username: 'test.student', displayName: 'Enrolled Student', role: 'student' },
    { username: 'test.student2', displayName: 'Other Student', role: 'student' },
    { username: 'test.staff', displayName: 'General Staff', role: 'staff' },
    { username: 'test.foreign', displayName: 'Foreign Teacher', role: 'teacher', instituteId: otherInstituteId },
  ].map((account) => ({ instituteId, passwordHash, mustChangePassword: false, ...account })));
  assert(admin && teacher && replacement && student && otherStudent && staff && foreignTeacher);
  teacherId = teacher._id.toString();
  replacementId = replacement._id.toString();
  studentId = student._id.toString();
  otherStudentId = otherStudent._id.toString();
  staffId = staff._id.toString();
  foreignTeacherId = foreignTeacher._id.toString();
  const year = new Date().getUTCFullYear();
  const term = await academics.Term.create({ instituteId, name: 'Current Term', startsOn: `${year}-01-01`, endsOn: `${year}-12-31` });
  const batch = await academics.Batch.create({ instituteId, course: 'Physics', year: 1, semester: 1, section: 'A' });
  const subject = await academics.Subject.create({ instituteId, name: 'Experiments', code: 'EXP101', type: 'core' });
  const scope = { instituteId, termId: term._id, batchId: batch._id, subjectId: subject._id };
  await academics.Enrollment.create({ ...scope, studentId: student._id });
  await academics.TimetableSlot.create({ ...scope, teacherId: teacher._id, weekday: 1, startTime: '10:00', endTime: '11:00' });
  const deps = { instituteId, jwtSecret: config.JWT_SECRET, models };
  app = createApp({
    config, logger: createLogger(config), checkReadiness: async () => true,
    createRateLimitStore: () => new MemoryStore(),
    auth: await createAuthRouter({ ...deps, secureCookies: false, sendPasswordReset: async () => {} }),
    support: createSupportRouter({ ...deps, academics, timeZone: config.INSTITUTE_TIME_ZONE, support }),
  });
}, 180_000);

afterAll(async () => {
  await connection?.close();
  await replica?.stop();
});

async function signIn(identifier: string) {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ identifier: `test.${identifier}`, password }).expect(200);
  return agent;
}

it('scopes grievances to the student, admin, and currently assigned teacher', async () => {
  const [student, otherStudent, admin, teacher, replacement, staff] = await Promise.all(
    ['student', 'student2', 'admin', 'teacher', 'replacement', 'staff'].map(signIn),
  );
  assert(student && otherStudent && admin && teacher && replacement && staff);
  await request(app).get(`${api}/grievances`).expect(401);
  await staff.get(`${api}/grievances`).expect(403);
  await student.post(`${api}/grievances`).send({ subject: ' ', body: 'Description' }).expect(400);
  const { body: grievance } = await student.post(`${api}/grievances`).send({ subject: 'Lab access', body: 'The lab was locked.' }).expect(201);
  const path = `${api}/grievances/${grievance.id}`;
  await otherStudent.get(path).expect(404);
  await teacher.get(path).expect(404);
  await teacher.patch(path).send({ revision: 0, assignedTeacherId: teacherId }).expect(403);
  await admin.patch(path).send({ revision: 0, assignedTeacherId: foreignTeacherId }).expect(404);
  await admin.patch(path).send({ revision: 0, assignedTeacherId: teacherId, status: 'in_progress' }).expect(200);
  expect((await teacher.get(`${api}/inbox/unread-count`).expect(200)).body).toEqual({ unreadCount: 1 });
  await teacher.post(`${path}/replies`).send({ body: 'I will check the lock.' }).expect(201);
  const { body: items } = await student.get(`${api}/inbox?limit=1`).expect(200);
  expect(items).toMatchObject({ page: 1, limit: 1, total: 2, items: [{ kind: 'grievance', targetId: grievance.id }] });
  await otherStudent.patch(`${api}/inbox/${items.items[0].id}/read`).expect(404);
  await student.patch(`${api}/inbox/${items.items[0].id}/read`).expect(204);
  await student.patch(`${api}/inbox/${items.items[0].id}/read`).expect(204);
  expect((await student.get(`${api}/inbox/unread-count`).expect(200)).body).toEqual({ unreadCount: 1 });
  await admin.patch(path).send({ revision: 0, status: 'resolved' }).expect(409);
  await admin.patch(path).send({ revision: 1, assignedTeacherId: replacementId }).expect(200);
  await teacher.post(`${path}/replies`).send({ body: 'Old assignment reply.' }).expect(404);
  expect((await teacher.get(`${api}/inbox/unread-count`).expect(200)).body).toEqual({ unreadCount: 0 });
  expect((await replacement.get(path).expect(200)).body.replies.items).toMatchObject([{ body: 'I will check the lock.' }]);
  await admin.patch(path).send({ revision: 2, status: 'resolved' }).expect(200);
  await student.post(`${path}/replies`).send({ body: 'Extra reply.' }).expect(409);
  expect((await student.get(`${api}/grievances?status=resolved&limit=1`).expect(200)).body.items)
    .toMatchObject([{ id: grievance.id, status: 'resolved' }]);
});

it('keeps direct threads private and permits teachers to start messages to enrolled students', async () => {
  const [student, otherStudent, teacher, replacement, staff] = await Promise.all(
    ['student', 'student2', 'teacher', 'replacement', 'staff'].map(signIn),
  );
  assert(student && otherStudent && teacher && replacement && staff);
  const { body: recipients } = await teacher.get(`${api}/messages/recipients?q=Student`).expect(200);
  expect(recipients.items).toEqual([{ id: studentId, displayName: 'Enrolled Student', role: 'student' }]);
  await teacher.post(`${api}/messages`).send({ recipientId: otherStudentId, subject: 'Lab', body: 'Other roster' }).expect(404);
  await staff.post(`${api}/messages`).send({ recipientId: studentId, subject: 'Lab', body: 'Outside staff scope' }).expect(404);
  await student.post(`${api}/messages`).send({ recipientId: foreignTeacherId, subject: 'Lab', body: 'Foreign recipient' }).expect(404);
  const { body: thread } = await teacher.post(`${api}/messages`).send({ recipientId: studentId, subject: 'Lab question', body: 'Will you attend the lab?' }).expect(201);
  const path = `${api}/messages/${thread.id}`;
  await otherStudent.get(path).expect(404);
  await replacement.post(`${path}/replies`).send({ body: 'Uninvited reply' }).expect(404);
  await student.post(`${path}/replies`).send({ body: 'Yes, I will attend.' }).expect(201);
  expect((await teacher.get(path).expect(200)).body.replies.items).toMatchObject([{ body: 'Yes, I will attend.' }]);
  const result = await teacher.get(`${api}/inbox`).expect(200);
  expect(result.body.items).toMatchObject([{ kind: 'message', targetId: thread.id }]);
  await student.get(path).set('X-Instiora-Actor', `${teacherId}:teacher`).expect(409);
  await student.post(`${api}/messages`).send({ recipientId: staffId, subject: 'Library', body: 'Can you confirm hours?' }).expect(201);
  expect((await staff.get(`${api}/messages?limit=1`).expect(200)).body.items).toMatchObject([{ subject: 'Library' }]);
});

it('permits students to start messages only with their assigned teachers and support staff', async () => {
  const [student, otherStudent] = await Promise.all([signIn('student'), signIn('student2')]);
  const { body: recipients } = await student.get(`${api}/messages/recipients?q=Teacher`).expect(200);
  expect(recipients.items).toEqual([{ id: teacherId, displayName: 'Assigned Teacher', role: 'teacher' }]);
  expect((await otherStudent.get(`${api}/messages/recipients?q=Teacher`).expect(200)).body.items).toEqual([]);

  const message = { subject: 'Lab', body: 'When does the lab open?' };
  await student.post(`${api}/messages`).send({ ...message, recipientId: replacementId }).expect(404);
  await otherStudent.post(`${api}/messages`).send({ ...message, recipientId: teacherId }).expect(404);
  await student.post(`${api}/messages`).send({ ...message, recipientId: teacherId }).expect(201);
  await otherStudent.post(`${api}/messages`).send({ ...message, recipientId: staffId }).expect(201);
});
