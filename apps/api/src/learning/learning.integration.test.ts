import express from 'express';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createConnection, Types, type Connection } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createAcademicModels } from '../academics/models.js';
import { hashPassword } from '../auth/crypto.js';
import { createAuthRouter } from '../auth/router.js';
import { handleErrors } from '../errors.js';
import { createAuthModels } from '../models/auth.js';
import type { S3Storage } from '../storage/s3.js';
import { createAuthorizeLearningUpload } from './access.js';
import { createLearningModels } from './models.js';
import { createLearningRouter } from './router.js';
import { createLearningAttachments, createLearningUploadRouter, getLearningUploadModel } from './uploads.js';

const tenant = { instituteId: new Types.ObjectId() };
const foreign = { instituteId: new Types.ObjectId() };
const password = 'LearningPasswordForTests!42';
const api = '/api/v1/learning';
let replica: MongoMemoryReplSet;
let connection: Connection;
let app: express.Express;
let learning: ReturnType<typeof createLearningModels>;
let scope: { termId: string; batchId: string; subjectId: string };
let otherScope: typeof scope;

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  connection = await createConnection(replica.getUri(), { serverSelectionTimeoutMS: 10_000 }).asPromise();
  const models = createAuthModels(connection);
  const academics = createAcademicModels(connection);
  learning = createLearningModels(connection);
  const Upload = getLearningUploadModel(connection);
  await Promise.all([models.initialize(), academics.initialize(), learning.initialize(), Upload.init()]);
  await models.Institute.create({ ...tenant, _id: tenant.instituteId, name: 'Learning College' });
  const passwordHash = await hashPassword(password);
  const [teacher, otherTeacher, student, otherStudent, peer] = await models.User.create([
    { username: 'learning.teacher', displayName: 'Learning Teacher', role: 'teacher' },
    { username: 'learning.otherteacher', displayName: 'Other Teacher', role: 'teacher' },
    { username: 'learning.student', displayName: 'Asha Sharma', role: 'student' },
    { username: 'learning.otherstudent', displayName: 'Other Student', role: 'student' },
    { username: 'learning.peer', displayName: 'Class Peer', role: 'student' },
  ].map((user) => ({ ...tenant, ...user, passwordHash, mustChangePassword: false })));
  if (!teacher || !otherTeacher || !student || !otherStudent || !peer) throw new Error('Missing fixture accounts');
  const term = await academics.Term.create({ ...tenant, name: 'Term 1', startsOn: '2026-01-01', endsOn: '2026-12-31' });
  const subject = await academics.Subject.create({ ...tenant, name: 'Calculus', code: 'CALC1', type: 'core' });
  const batch = await academics.Batch.create({ ...tenant, course: 'Mathematics', year: 1, semester: 1, section: 'A' });
  const otherBatch = await academics.Batch.create({ ...tenant, course: 'Mathematics', year: 1, semester: 1, section: 'B' });
  scope = { termId: term.id, batchId: batch.id, subjectId: subject.id };
  otherScope = { ...scope, batchId: otherBatch.id };
  await academics.Enrollment.create([
    { ...tenant, ...scope, studentId: student._id },
    { ...tenant, ...scope, studentId: peer._id },
    { ...tenant, ...otherScope, studentId: otherStudent._id },
  ]);
  await academics.TimetableSlot.create([
    { ...tenant, ...scope, teacherId: teacher._id, weekday: 1, startTime: '10:00', endTime: '11:00' },
    { ...tenant, ...otherScope, teacherId: otherTeacher._id, weekday: 1, startTime: '12:00', endTime: '13:00' },
  ]);
  const deps = { ...tenant, models, academics, learning, jwtSecret: '27'.repeat(32), timeZone: 'Asia/Kolkata' };
  const objects = new Set<string>();
  const storage: S3Storage = {
    async createUpload({ key }) { return { url: 'https://storage.example.test', fields: { key } }; },
    async promote({ key }) { objects.add(key); },
    async createDownload({ key }) {
      if (!objects.has(key)) throw new Error('Object is missing');
      return `https://storage.example.test/${key}`;
    },
    async delete(key) { objects.delete(key); },
    close() {},
  };
  const attachments = createLearningAttachments({ ...tenant, Upload, storage });
  app = express();
  app.use(express.json());
  app.use('/api/auth', await createAuthRouter({ ...deps, secureCookies: false, sendPasswordReset: async () => {} }));
  app.use(`${api}/uploads`, createLearningUploadRouter({ ...deps, attachments, authorizeUpload: createAuthorizeLearningUpload(deps) }));
  app.use(api, createLearningRouter({ ...deps, attachments }));
  app.use(handleErrors(() => {}));
}, 180_000);

afterAll(async () => {
  await connection?.close();
  await replica?.stop();
});

async function signIn(account: string) {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ identifier: `learning.${account}`, password }).expect(200);
  return agent;
}

function assignment(title: string, dueOn = '2026-04-15') {
  return { ...scope, title, body: 'Show your work.', dueOn, maxScore: 10 };
}

it('authorizes assignments by exact class before filtering and paginating', async () => {
  const [teacher, otherTeacher, student, otherStudent] = await Promise.all([
    signIn('teacher'), signIn('otherteacher'), signIn('student'), signIn('otherstudent'),
  ]);
  await request(app).get(`${api}/classes`).expect(401);
  const { body: classes } = await student.get(`${api}/classes`).expect(200);
  expect(classes).toMatchObject({ total: 1, items: [{ ...scope, subjectCode: 'CALC1' }] });
  await student.post(`${api}/assignments`).send(assignment('Unauthorized')).expect(403);
  await teacher.post(`${api}/assignments`).send({ ...assignment('Wrong batch'), ...otherScope }).expect(404);
  const { body: first } = await teacher.post(`${api}/assignments`).send(assignment('Limits [A]')).expect(201);
  await otherTeacher.post(`${api}/assignments`).send({ ...assignment('Limits [B]'), ...otherScope }).expect(201);
  await teacher.post(`${api}/assignments`).send(assignment('Limits in May', '2026-05-01')).expect(201);
  const foreignAssignment = await learning.Assignment.create({ ...assignment('Limits [foreign]'), ...foreign });
  await student.get(`${api}/assignments/${foreignAssignment.id}`).expect(404);
  await otherStudent.get(`${api}/assignments/${first.id}`).expect(404);
  const { body: visible } = await student.get(`${api}/assignments`).query({ month: '2026-04', search: 'limits [', limit: 1 }).expect(200);
  expect(visible).toMatchObject({ page: 1, limit: 1, total: 1, items: [{ id: first.id, submission: null }] });
});

it('lets teachers edit content and enrolled students read it', async () => {
  const [teacher, student, otherStudent] = await Promise.all([signIn('teacher'), signIn('student'), signIn('otherstudent')]);
  const fields = { ...scope, title: 'Derivatives', body: 'Practice the chain rule.', attachmentIds: [] };
  for (const [collection, extra] of [
    ['materials', {}], ['lesson-plans', { plannedOn: '2026-04-13' }], ['content', { module: 'Differentiation' }],
  ] as const) {
    const { body } = await teacher.post(`${api}/${collection}`).send({ ...fields, ...extra }).expect(201);
    const route = `${api}/${collection}/${body.id}`;
    await student.patch(route).send({ title: 'Unauthorized' }).expect(403);
    const { body: edited } = await teacher.patch(route).send({ title: 'Derivative practice' }).expect(200);
    expect(edited).toMatchObject({ title: 'Derivative practice', ...extra });
    await student.get(route).expect(200);
    await otherStudent.get(route).expect(404);
    const { body: otherList } = await otherStudent.get(`${api}/${collection}`).expect(200);
    expect(otherList.total).toBe(0);
  }
});

it('queues submissions until they are graded and keeps grades private to the student', async () => {
  const [teacher, otherTeacher, student, peer] = await Promise.all([
    signIn('teacher'), signIn('otherteacher'), signIn('student'), signIn('peer'),
  ]);
  const { body: task } = await teacher.post(`${api}/assignments`).send(assignment('Grading workflow', '1900-01-01')).expect(201);
  const route = `${api}/assignments/${task.id}`;
  const [{ body: first }, { body: retry }] = await Promise.all([
    student.put(`${route}/submission`).send({ body: 'First draft', attachmentIds: [] }).expect(200),
    student.put(`${route}/submission`).send({ body: 'First draft', attachmentIds: [] }).expect(200),
  ]);
  expect(retry).toEqual(first);
  const { body: edited } = await student.put(`${route}/submission`).send({ body: 'Updated draft', attachmentIds: [] }).expect(200);
  expect(edited).toMatchObject({ id: first.id, body: 'Updated draft', late: true, studentName: 'Asha Sharma' });
  await otherTeacher.get(`${route}/submissions`).expect(404);
  await peer.get(`${route}/submissions`).expect(403);
  const { body: pending } = await teacher.get(`${api}/assignments/pending-submissions`).expect(200);
  expect(pending).toMatchObject({ total: 1, items: [{ assignment: { id: task.id }, submission: { id: first.id } }] });
  const { body: filtered } = await teacher.get(`${route}/submissions`).query({ search: ' aSHA ', limit: 1 }).expect(200);
  expect(filtered).toMatchObject({ total: 1, items: [{ id: first.id }] });
  const detail = `${route}/submissions/${first.id}`;
  const { body: submission } = await teacher.get(detail).expect(200);
  expect(submission).toEqual(edited);
  await teacher.get(`${route}/submissions/${new Types.ObjectId().toHexString()}`).expect(404);
  const { body: secondTask } = await teacher.post(`${api}/assignments`).send(assignment('Second grading workflow')).expect(201);
  await teacher.get(`${api}/assignments/${secondTask.id}/submissions/${first.id}`).expect(404);
  await otherTeacher.get(detail).expect(404);
  await peer.get(detail).expect(403);
  const grade = `${detail}/grade`;
  await teacher.put(grade).send({ score: 11 }).expect(400);
  await teacher.put(grade).send({ score: 8.5, feedback: 'Good proof.' }).expect(200);
  await teacher.patch(route).send({ maxScore: 8 }).expect(409);
  await student.put(`${route}/submission`).send({ body: 'Late change', attachmentIds: [] }).expect(409);
  const { body: emptyQueue } = await teacher.get(`${api}/assignments/pending-submissions`).expect(200);
  expect(emptyQueue.total).toBe(0);
  const { body: own } = await student.get(route).expect(200);
  expect(own).toMatchObject({ submission: { id: first.id, grade: { score: 8.5, feedback: 'Good proof.' } } });
  const { body: someoneElse } = await peer.get(route).expect(200);
  expect(someoneElse.submission).toBeNull();
});

it('authorizes submission attachments by assignment and student and revokes removed attachments', async () => {
  const [teacher, student, peer] = await Promise.all([signIn('teacher'), signIn('student'), signIn('peer')]);
  const { body: task } = await teacher.post(`${api}/assignments`).send(assignment('Submission attachments')).expect(201);
  const route = `${api}/assignments/${task.id}`;
  const file = { filename: 'Proof.pdf', contentType: 'application/pdf', bytes: 42 };
  const { body: form } = await student.post(`${api}/uploads`).send({
    ...file, target: { ...scope, kind: 'submission', assignmentId: task.id },
  }).expect(201);
  const complete = `${api}/uploads/${form.uploadId}/complete`;
  await peer.post(complete).expect(404);
  await student.post(complete).expect(200);
  const { body: submission } = await student.put(`${route}/submission`).send({
    body: 'My proof', attachmentIds: [form.uploadId],
  }).expect(200);
  expect(submission.attachments).toEqual([{ ...file, id: form.uploadId }]);
  const download = `${route}/submissions/${submission.id}/attachments/${form.uploadId}/download`;
  const { body: grant } = await student.get(download).expect(200);
  expect(grant.url).toMatch(/^https:\/\/storage.example.test\/attachments\//);
  await teacher.get(download).expect(200);
  await peer.get(download).expect(404);
  await student.put(`${route}/submission`).send({ body: 'Revised proof', attachmentIds: [] }).expect(200);
  await student.get(download).expect(404);
  await teacher.get(download).expect(404);
});
