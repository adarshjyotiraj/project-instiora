import express, { type Express } from 'express';
import pino from 'pino';
import { pinoHttp } from 'pino-http';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Types, type Connection } from 'mongoose';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { todayInTimeZone, weekdayOf } from '../../academics/access.js';
import { createAcademicModels } from '../../academics/models.js';
import { hashPassword } from '../../auth/crypto.js';
import { createAuthRouter, createRequireAuth, requireExpectedActor } from '../../auth/router.js';
import { AppError, handleErrors } from '../../errors.js';
import { createAuthModels } from '../../models/auth.js';
import { connectMongo } from '../../runtime.js';
import { createQrAttendanceModels } from './models.js';
import { createQrAttendanceRouter } from './router.js';

const prefix = '/api/v1/campus/qr';
const password = 'qr-attendance-test-password';
const timeZone = 'Asia/Kolkata';
const initialTime = +new Date('2026-11-28T03:00:00Z');
const date = todayInTimeZone(timeZone, new Date(initialTime));
const instituteId = new Types.ObjectId();
const jwtSecret = 'qr-attendance-integration'.repeat(4);

describe('QR attendance', () => {
  let replica: MongoMemoryReplSet;
  let connection: Connection;
  let models: ReturnType<typeof createAuthModels>;
  let academics: ReturnType<typeof createAcademicModels>;
  let qr: ReturnType<typeof createQrAttendanceModels>;
  let now: number;
  let moduleEnabled: boolean;
  let app: Express;
  let otherApp: Express;
  const runtimeErrors: unknown[] = [];
  let slotId: Types.ObjectId;
  let teacherId: Types.ObjectId;
  let otherTeacherId: Types.ObjectId;
  let studentId: Types.ObjectId;
  let enrollmentId: Types.ObjectId;
  let scope: { instituteId: Types.ObjectId; termId: Types.ObjectId; batchId: Types.ObjectId; subjectId: Types.ObjectId };

  const sessionPath = () => `${prefix}/slots/${slotId}/session`;
  const scanPath = `${prefix}/scans`;

  async function tenantApp(id: Types.ObjectId) {
    const deps = { models, instituteId: id, jwtSecret };
    const server = express();
    server.use(pinoHttp({ logger: pino({ level: 'silent' }) }), express.json());
    server.use('/api/auth', await createAuthRouter({ ...deps, secureCookies: false, sendPasswordReset: async () => {} }));
    server.use(prefix, createRequireAuth(deps), requireExpectedActor, createQrAttendanceRouter({
      ...deps, academics, qr, timeZone, now: () => new Date(now),
      requireModule: async () => {
        if (!moduleEnabled) throw new AppError(404, 'CAMPUS_MODULE_DISABLED', 'QR attendance is disabled.');
      },
    }));
    server.use(handleErrors((error) => { runtimeErrors.push(error); }));
    return server;
  }

  beforeAll(async () => {
    replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    connection = await connectMongo(replica.getUri());
    models = createAuthModels(connection);
    academics = createAcademicModels(connection);
    qr = createQrAttendanceModels(connection);
    await Promise.all([models.initialize(), academics.initialize(), qr.initialize()]);
    const otherInstituteId = new Types.ObjectId();
    await models.Institute.create([
      { _id: instituteId, instituteId, name: 'First College' },
      { _id: otherInstituteId, instituteId: otherInstituteId, name: 'Second College' },
    ]);
    const passwordHash = await hashPassword(password);
    const [teacher, otherTeacher, student] = await models.User.create([
      { username: 'qr.teacher', displayName: 'Assigned Teacher', role: 'teacher' },
      { username: 'other.teacher', displayName: 'Other Teacher', role: 'teacher' },
      { username: 'qr.student', displayName: 'Enrolled Student', role: 'student' },
      { username: 'other.student', displayName: 'Unenrolled Student', role: 'student' },
    ].map((account) => ({ ...account, instituteId, passwordHash, mustChangePassword: false })));
    await models.User.create({
      username: 'qr.student', displayName: 'Other Institute Student', role: 'student',
      instituteId: otherInstituteId, passwordHash, mustChangePassword: false,
    });
    teacherId = teacher!._id;
    otherTeacherId = otherTeacher!._id;
    studentId = student!._id;
    const [term, batch, subject] = await Promise.all([
      academics.Term.create({ instituteId, name: 'QR Term', startsOn: '2026-11-01', endsOn: '2026-12-01' }),
      academics.Batch.create({ instituteId, course: 'BSc', year: 1, semester: 1, section: 'A' }),
      academics.Subject.create({ instituteId, name: 'Calculus', code: 'MA1', type: 'core' }),
    ]);
    scope = { instituteId, termId: term._id, batchId: batch._id, subjectId: subject._id };
    const [slot, enrollment] = await Promise.all([
      academics.TimetableSlot.create({ ...scope, teacherId, weekday: weekdayOf(date), startTime: '08:30', endTime: '09:30' }),
      academics.Enrollment.create({ ...scope, studentId }),
    ]);
    slotId = slot._id;
    enrollmentId = enrollment._id;
    app = await tenantApp(instituteId);
    otherApp = await tenantApp(otherInstituteId);
  }, 180_000);

  beforeEach(async () => {
    now = initialTime;
    runtimeErrors.length = 0;
    moduleEnabled = true;
    await Promise.all([
      qr.QrSession.deleteMany({ instituteId }),
      qr.QrScan.deleteMany({ instituteId }),
      models.AuditLog.deleteMany({ instituteId }),
      academics.AttendanceRecord.deleteMany({ instituteId }),
      academics.TimetableSlot.updateOne({ instituteId, _id: slotId }, { $set: { teacherId } }),
      academics.Enrollment.updateOne({ instituteId, _id: enrollmentId }, { $unset: { inactiveFrom: '' } }),
    ]);
  });

  afterEach(() => expect(runtimeErrors).toEqual([]));

  afterAll(async () => {
    await connection?.close();
    await replica?.stop();
  });

  async function signIn(username: string, server = app) {
    const agent = request.agent(server);
    await agent.post('/api/auth/login').send({ identifier: username, password }).expect(200);
    return agent;
  }

  it('rotates the signed token at expiry and accepts only one concurrent scan', async () => {
    const teacher = await signIn('qr.teacher');
    const student = await signIn('qr.student');
    expect((await teacher.get(sessionPath()).expect(200)).body.session).toBeNull();

    const { body: opened } = await teacher.post(sessionPath()).expect(200);
    const initial = opened.session.token as string;
    expect(+new Date(opened.session.codeExpiresAt)).toBe(initialTime + 25_000);
    expect((await teacher.post(sessionPath()).expect(200)).body.session.token).toBe(initial);
    now += 24_999;
    expect((await teacher.get(sessionPath()).expect(200)).body.session.token).toBe(initial);

    now++;
    const { body: expired } = await student.post(scanPath).send({ token: initial }).expect(400);
    expect(expired.error.code).toBe('QR_CODE_INVALID');
    const { body: rotated } = await teacher.get(sessionPath()).expect(200);
    expect(rotated.session.token).not.toBe(initial);

    await academics.AttendanceRecord.create({ ...scope, slotId, date, studentId, status: 'Absent', isExtra: false });
    const scans = await Promise.all([
      student.post(scanPath).send({ token: rotated.session.token }),
      student.post(scanPath).send({ token: rotated.session.token }),
    ]);
    expect(scans.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(scans.find(({ status }) => status === 409)?.body.error.code).toBe('QR_ALREADY_SCANNED');
    expect(scans.find(({ status }) => status === 201)?.body).toMatchObject({ slotId: slotId.toHexString(), date, subjectName: 'Calculus', status: 'Present' });
    expect(await qr.QrScan.countDocuments({ instituteId, studentId })).toBe(1);
    expect(await academics.AttendanceRecord.countDocuments({ instituteId, slotId, date, studentId, status: 'Present' })).toBe(1);
    expect(await models.AuditLog.countDocuments({ instituteId, event: 'attendance_updated', userId: studentId, studentId })).toBe(1);
  });

  it('enforces authentication, role, tenant, active enrollment and module status', async () => {
    await request(app).post(scanPath).send({ token: 'invalid' }).expect(401);
    const teacher = await signIn('qr.teacher');
    const otherTeacher = await signIn('other.teacher');
    const student = await signIn('qr.student');
    const otherStudent = await signIn('other.student');
    const foreignStudent = await signIn('qr.student', otherApp);

    await otherTeacher.post(sessionPath()).expect(404);
    await student.post(sessionPath()).expect(403);
    await teacher.post(scanPath).send({ token: 'invalid' }).expect(403);
    const { body } = await teacher.post(sessionPath()).expect(200);
    const token = body.session.token as string;
    await foreignStudent.post(scanPath).send({ token }).expect(400);
    await student.post(scanPath).send({ token, studentId: studentId.toHexString() }).expect(400);
    await student.post(scanPath).send({ token: token.replace(/^./, 'x') }).expect(400);
    await otherStudent.post(scanPath).send({ token }).expect(404);
    await academics.Enrollment.updateOne({ instituteId, _id: enrollmentId }, { $set: { inactiveFrom: date } });
    await student.post(scanPath).send({ token }).expect(404);
    moduleEnabled = false;
    const disabled = await student.post(scanPath).send({ token }).expect(404);
    expect(disabled.body.error.code).toBe('CAMPUS_MODULE_DISABLED');
    expect(await qr.QrScan.countDocuments({ instituteId })).toBe(0);
  });

  it('invalidates closed and superseded tokens without resetting scan deduplication', async () => {
    const teacher = await signIn('qr.teacher');
    const student = await signIn('qr.student');
    const { body: first } = await teacher.post(sessionPath()).expect(200);
    await academics.AttendanceRecord.create({ ...scope, slotId, date, studentId, status: 'Present', isExtra: false });
    await student.post(scanPath).send({ token: first.session.token }).expect(201);
    expect(await models.AuditLog.countDocuments({ instituteId, event: 'attendance_updated', studentId })).toBe(0);

    await teacher.delete(sessionPath()).expect(204);
    expect((await teacher.get(sessionPath()).expect(200)).body.session).toBeNull();
    await student.post(scanPath).send({ token: first.session.token }).expect(409);
    const { body: reopened } = await teacher.post(sessionPath()).expect(200);
    expect(reopened.session.token).not.toBe(first.session.token);
    await student.post(scanPath).send({ token: first.session.token }).expect(409);
    const repeat = await student.post(scanPath).send({ token: reopened.session.token }).expect(409);
    expect(repeat.body.error.code).toBe('QR_ALREADY_SCANNED');
    expect(await qr.QrSession.countDocuments({ instituteId })).toBe(1);
  });

  it('rejects canceled or reassigned classes and permits scanning once attendance is open again', async () => {
    const teacher = await signIn('qr.teacher');
    const student = await signIn('qr.student');
    const { body } = await teacher.post(sessionPath()).expect(200);
    const token = body.session.token as string;
    const attendance = await academics.AttendanceRecord.create({
      ...scope, slotId, date, studentId, status: 'NoLecture', isExtra: false,
    });
    const canceled = await student.post(scanPath).send({ token }).expect(409);
    expect(canceled.body.error.code).toBe('QR_NO_LECTURE');
    expect(await qr.QrScan.countDocuments({ instituteId })).toBe(0);

    await academics.AttendanceRecord.updateOne({ instituteId, _id: attendance._id }, { $set: { status: 'NotMarked' } });
    await academics.TimetableSlot.updateOne({ instituteId, _id: slotId }, { $set: { teacherId: otherTeacherId } });
    await student.post(scanPath).send({ token }).expect(409);
    await teacher.get(sessionPath()).expect(404);
    const otherTeacher = await signIn('other.teacher');
    expect((await otherTeacher.get(sessionPath()).expect(200)).body.session).toBeNull();
    const { body: reassigned } = await otherTeacher.post(sessionPath()).expect(200);
    await student.post(scanPath).send({ token: reassigned.session.token }).expect(201);
  });

  it('does not open a collection window for an unscheduled date', async () => {
    const teacher = await signIn('qr.teacher');
    now += 24 * 60 * 60_000;
    await teacher.post(sessionPath()).expect(400);
    expect(await qr.QrSession.countDocuments({ instituteId })).toBe(0);
  });
});
