import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Types, type Connection } from 'mongoose';
import { MemoryStore } from 'express-rate-limit';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { hashPassword } from '../auth/crypto.js';
import { createAuthRouter } from '../auth/router.js';
import { createDashboardCache } from '../dashboards/cache.js';
import { parseEnv } from '../env.js';
import { createAuthModels } from '../models/auth.js';
import { createLogger } from '../observability.js';
import { connectMongo } from '../runtime.js';
import { todayInTimeZone, weekdayOf } from './access.js';
import { createAcademicModels } from './models.js';
import { createAcademicRouter } from './router.js';

const instituteId = new Types.ObjectId();
const otherInstituteId = new Types.ObjectId();
const password = 'temporary-password-for-test';
const api = '/api/academics';
const timeZone = 'Asia/Kolkata';
const origin = 'http://localhost:5173';

const config = parseEnv({
  NODE_ENV: 'test', MONGODB_URI: 'mongodb://localhost/erp', REDIS_URL: 'redis://localhost:6379',
  TENANT_INSTITUTE_ID: instituteId.toHexString(), JWT_SECRET: 'a2'.repeat(32), COOKIE_SECURE: 'false',
  WEB_ORIGINS: origin, STUDENT_WEB_URL: origin, STAFF_WEB_URL: 'http://localhost:5173/staff/', LOG_LEVEL: 'silent',
});

describe('core academic workflows', () => {
  let replica: MongoMemoryReplSet;
  let connection: Connection;
  let models: ReturnType<typeof createAuthModels>;
  let academics: ReturnType<typeof createAcademicModels>;
  let app: ReturnType<typeof createApp>;
  const rateLimitStores: MemoryStore[] = [];
  const cacheEntries = new Map<string, string>();
  const cacheGet = vi.fn(async (key: string) => cacheEntries.get(key) ?? null);
  const cache = createDashboardCache({
    get: cacheGet,
    async set(key, value) { cacheEntries.set(key, value); },
  });

  beforeAll(async () => {
    replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    connection = await connectMongo(replica.getUri());
    models = createAuthModels(connection);
    academics = createAcademicModels(connection);
    await Promise.all([models.initialize(), academics.initialize()]);
    await models.Institute.create([
      { _id: instituteId, instituteId, name: 'Academic College' },
      { _id: otherInstituteId, instituteId: otherInstituteId, name: 'Other College' },
    ]);
    const passwordHash = await hashPassword(password);
    await models.User.create([
      { username: 'academic.admin', displayName: 'Academic Admin', role: 'admin' },
      { username: 'academic.teacher', displayName: 'Academic Teacher', role: 'teacher' },
      { username: 'second.teacher', displayName: 'Second Teacher', role: 'teacher' },
      { username: 'academic.student', displayName: 'Academic Student', role: 'student' },
      { username: 'second.student', displayName: 'Second Student', role: 'student' },
      { username: 'academic.staff', displayName: 'Academic Support', role: 'staff' },
      { username: 'pending.student', displayName: 'Pending Student', role: 'student', mustChangePassword: true },
    ].map((account) => ({ instituteId, passwordHash, mustChangePassword: false, ...account })));
    const deps = { models, instituteId, jwtSecret: config.JWT_SECRET };
    app = createApp({
      config, logger: createLogger(config), checkReadiness: async () => true,
      createRateLimitStore: () => {
        const store = new MemoryStore();
        rateLimitStores.push(store);
        return store;
      },
      auth: await createAuthRouter({ ...deps, secureCookies: false, sendPasswordReset: async () => {} }),
      academics: createAcademicRouter({ ...deps, academics, timeZone }, cache),
    });
  }, 180_000);

  beforeEach(() => {
    for (const store of rateLimitStores) store.resetAll();
    cacheEntries.clear();
    cacheGet.mockClear();
  });

  afterAll(async () => {
    await connection?.close();
    await replica?.stop();
  });

  async function signIn(identifier: string) {
    const agent = request.agent(app);
    const { body } = await agent.post('/api/auth/login').send({ identifier, password }).expect(200);
    return { agent, id: body.user.id as string };
  }

  it('guards academic routes and scope-changing writes', async () => {
    await request(app).get(api + '/profile').expect(401);
    const { agent: staff } = await signIn('academic.staff');
    await staff.get(api + '/profile').expect(200);
    await staff.get(api + '/slots').expect(403);
    await staff.get(api + '/admin/dashboard').expect(403);
    expect(cacheGet).not.toHaveBeenCalled();
    const { agent: pending } = await signIn('pending.student');
    const result = await pending.get(api + '/profile').expect(403);
    expect(result.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const { agent: student } = await signIn('academic.student');
    await student.get(api + '/students').expect(403);
    await student.get(api + '/teacher/dashboard').expect(403);
    await student.patch(api + '/profile').send({ guardianName: 'Unauthorized edit' }).expect(400);
    await student.patch(api + '/profile').set('Origin', 'https://outside.example').send({ address: 'A Lane' }).expect(403);
  });

  it('provisions accounts and keeps student demographics private', async () => {
    const { agent: admin } = await signIn('academic.admin');
    const studentPayload = {
      displayName: 'Provisioned Student', username: 'new.student', password,
      email: 'NEW.Student@example.test', admissionNo: 'AD-42', rollNo: 'R-004', enrollmentId: 'COL-42',
      dob: '2007-03-21', fatherName: 'Student Father', motherName: 'Student Mother',
      guardianName: 'Student Guardian', guardianMobile: '+91 555 222 3333',
    };
    const created = await admin.post(api + '/students').send(studentPayload).expect(201);
    expect(created.body).toMatchObject({
      displayName: 'Provisioned Student', email: 'new.student@example.test',
      admissionNo: 'AD-42', guardianName: 'Student Guardian',
    });
    expect(created.text).not.toContain('password');
    await admin.post(api + '/students').send(studentPayload).expect(409);
    await admin.post(api + '/teachers').send({ displayName: 'New Teacher', username: 'new.teacher', password }).expect(201);
    await admin.patch(api + '/students/' + created.body.id).send({ guardianMobile: '+91 555 333 2222' }).expect(200);
    const { agent: student } = await signIn('new.student');
    await student.get(api + '/profile').expect(403);
    await student.post('/api/auth/change-password').send({ currentPassword: password, newPassword: password + '-changed' }).expect(200);
    await student.patch(api + '/profile').send({ mobile: '+91 555 111 2222', address: 'A Lane' }).expect(200);
    expect((await student.get(api + '/profile').expect(200)).body).toMatchObject({
      id: created.body.id, dob: '2007-03-21', guardianMobile: '+91 555 333 2222', address: 'A Lane',
    });
    await student.patch(api + '/profile').send({ address: null }).expect(200);
    expect((await student.get(api + '/profile').expect(200)).body.address).toBeUndefined();

    const account = { _id: created.body.id, instituteId };
    await models.User.updateOne(account, { $set: { resetTokenHash: 'obsolete-token', resetExpiresAt: new Date() } });
    const { body: cleared } = await admin.patch(api + '/students/' + created.body.id)
      .send({ email: null, guardianMobile: null }).expect(200);
    expect(cleared.email).toBeUndefined();
    expect(cleared.guardianMobile).toBeUndefined();
    expect(cleared.guardianName).toBe('Student Guardian');
    const storedAccount = await models.User.findOne(account).select('+resetTokenHash +resetExpiresAt').lean().orFail();
    expect(storedAccount.resetTokenHash).toBeUndefined();
    expect(storedAccount.resetExpiresAt).toBeUndefined();

    const { agent: otherStudent } = await signIn('second.student');
    const otherProfile = await otherStudent.get(api + '/profile?studentId=' + created.body.id);
    expect(otherProfile.text).not.toContain('Student Guardian');
    const { agent: teacher } = await signIn('academic.teacher');
    await teacher.get(api + '/students').expect(403);
  });

  it('enforces teacher ownership and enrollment scope across timetable, attendance, marks, and dashboards', async () => {
    const today = todayInTimeZone(timeZone);
    const { agent: admin } = await signIn('academic.admin');
    const { agent: teacher, id: teacherId } = await signIn('academic.teacher');
    const { agent: otherTeacher } = await signIn('second.teacher');
    const { agent: student, id: studentId } = await signIn('academic.student');
    const { agent: unassigned, id: unassignedId } = await signIn('second.student');

    const term = (await admin.post(api + '/terms').send({ name: 'Academic Test Term', startsOn: '2020-01-01', endsOn: '2090-12-31' }).expect(201)).body;
    const batch = (await admin.post(api + '/batches').send({ course: 'BSc', year: 1, semester: 1, section: 'A' }).expect(201)).body;
    const subject = (await admin.post(api + '/subjects').send({ name: 'Calculus', code: 'mat101', type: 'core' }).expect(201)).body;
    const labs = (await admin.post(api + '/subjects').send({ name: 'Circuits', code: 'ele101', type: 'lab' }).expect(201)).body;
    const foreignTerm = await academics.Term.create({ instituteId: otherInstituteId, name: 'Other term', startsOn: '2020-01-01', endsOn: '2090-12-31' });
    const enrollment = { studentId, termId: term.id, batchId: batch.id, subjectId: subject.id };
    await admin.patch(api + '/students/' + studentId).send({ batchId: batch.id }).expect(200);
    await admin.post(api + '/enrollments').send({ ...enrollment, termId: foreignTerm.id }).expect(404);
    await admin.post(api + '/enrollments').send(enrollment).expect(201);
    await admin.post(api + '/enrollments').send(enrollment).expect(409);
    await admin.post(api + '/enrollments').send({ ...enrollment, subjectId: labs.id }).expect(201);
    const history = (await admin.post(api + '/terms').send({ name: 'Prior Academic Term', startsOn: '2019-01-01', endsOn: '2019-12-31' }).expect(201)).body;
    await admin.post(api + '/enrollments').send({ ...enrollment, termId: history.id }).expect(201);
    await admin.post(api + '/terms').send({ name: 'Unassigned Term', startsOn: '2018-01-01', endsOn: '2018-12-31' }).expect(201);
    await teacher.get(api + '/student/terms').expect(403);
    await student.get(api + '/terms').expect(403);
    await student.get(api + '/student/terms').query({ studentId: unassignedId }).expect(400);
    expect((await student.get(api + '/student/terms').query({ limit: 1 }).expect(200)).body)
      .toEqual({ page: 1, limit: 1, items: [term], total: 2 });
    expect((await student.get(api + '/student/terms').query({ page: 2, limit: 1 }).expect(200)).body)
      .toEqual({ page: 2, limit: 1, items: [history], total: 2 });
    expect((await unassigned.get(api + '/student/terms').expect(200)).body).toMatchObject({ items: [], total: 0 });
    const data = { termId: term.id, batchId: batch.id, subjectId: subject.id, teacherId, weekday: weekdayOf(today) };
    const { body: slot } = await admin.post(api + '/slots').send({ ...data, startTime: '10:00', endTime: '11:00' }).expect(201);
    const { body: notHeld } = await admin.post(api + '/slots').send({ ...data, startTime: '12:00', endTime: '13:00' }).expect(201);
    const { body: unmarked } = await admin.post(api + '/slots').send({ ...data, startTime: '14:00', endTime: '15:00' }).expect(201);
    const { body: extra } = await teacher.post(api + '/slots/' + slot.id + '/extra')
      .send({ date: today, startTime: '16:00', endTime: '17:00' }).expect(201);
    const classPath = (id: string) => api + '/slots/' + id;
    const attendance = (id: string, status: string) => teacher.put(classPath(id) + '/attendance').send({ date: today, records: [{ studentId, status }] });

    expect((await student.get(api + '/slots').query({ termId: term.id, limit: 1 }).expect(200)).body)
      .toMatchObject({ total: expect.any(Number), limit: 1, items: [expect.objectContaining({ subjectCode: 'MAT101' })] });
    expect((await unassigned.get(api + '/slots').query({ termId: term.id }).expect(200)).body.items).toEqual([]);
    expect((await teacher.get(api + '/slots').query({ termId: term.id, limit: 1 }).expect(200)).body)
      .toMatchObject({ items: [{ id: slot.id, termName: term.name, termStartsOn: term.startsOn, termEndsOn: term.endsOn }] });
    expect((await otherTeacher.get(api + '/slots').query({ termId: term.id }).expect(200)).body.items).toEqual([]);
    expect((await teacher.get(classPath(slot.id) + '/attendance').query({ date: today, limit: 1 }).expect(200)).body)
      .toMatchObject({ total: 1, items: [{ studentId, status: 'NotMarked' }] });
    await otherTeacher.get(classPath(slot.id) + '/attendance').query({ date: today }).expect(404);
    await otherTeacher.put(classPath(slot.id) + '/attendance').send({ date: today, records: [{ studentId, status: 'Present' }] }).expect(404);
    await student.put(classPath(slot.id) + '/attendance').send({ date: today, records: [{ studentId, status: 'Present' }] }).expect(403);
    expect((await teacher.put(classPath(slot.id) + '/attendance').send({
      date: today, records: [{ studentId, status: 'Present' }, { studentId: unassignedId, status: 'Present' }],
    })).status).toBeGreaterThanOrEqual(400);
    expect(await academics.AttendanceRecord.countDocuments({ instituteId })).toBe(0);
    expect((await attendance(slot.id, 'Absent')).status).toBeLessThan(300);
    expect((await attendance(notHeld.id, 'NoLecture')).status).toBeLessThan(300);
    expect((await attendance(extra.id, 'Present')).status).toBeLessThan(300);

    const report = await student.get(api + '/student/attendance').query({ termId: term.id, limit: 1 }).expect(200);
    expect(report.body).toMatchObject({
      summary: { attended: 0, missed: 1, total: 1, percentage: 0, extra: { attended: 1, total: 1, percentage: 100 } },
      belowThreshold: 1, subjects: { total: 2, items: [{ subjectId: subject.id, percentage: 0 }] },
    });
    const day = await student.get(api + '/student/day').query({ date: today }).expect(200);
    expect(day.body.classes.items).toEqual([
      expect.objectContaining({ id: slot.id, status: 'Absent', teacherName: 'Academic Teacher' }),
      expect.objectContaining({ id: notHeld.id, status: 'NoLecture' }),
      expect.objectContaining({ id: unmarked.id, status: 'NotMarked' }),
      expect.objectContaining({ id: extra.id, status: 'Present' }),
    ]);
    expect((await student.get(api + '/student/dashboard').expect(200)).body).toMatchObject({ today, belowThreshold: 1 });
    expect((await teacher.get(api + '/teacher/dashboard').expect(200)).body).toMatchObject({ today, pendingClasses: 1 });
    expect((await admin.get(api + '/admin/dashboard').query({ termId: term.id }).expect(200)).body)
      .toMatchObject({ summary: { percentage: 0 }, batches: { items: [{ batchId: batch.id, percentage: 0 }] } });

    await admin.get(api + '/admin/dashboard').query({ termId: foreignTerm.id }).expect(404);
    expect(cacheGet).toHaveBeenCalledTimes(1);
    expect((await attendance(slot.id, 'Present')).status).toBeLessThan(300);
    expect((await student.get(api + '/student/dashboard').expect(200)).body.summary.percentage).toBe(100);
    expect((await admin.get(api + '/admin/dashboard').query({ termId: term.id, page: 2, limit: 1 }).expect(200)).body)
      .toMatchObject({ summary: { percentage: 0 }, batches: { page: 2, limit: 1, items: [] } });
    expect(cacheEntries.size).toBe(1);
    cacheEntries.clear();
    expect((await admin.get(api + '/admin/dashboard').query({ termId: term.id }).expect(200)).body)
      .toMatchObject({ summary: { percentage: 100 }, batches: { items: [{ batchId: batch.id, percentage: 100 }] } });

    const mark = { studentId, title: 'Quiz', assessedOn: today, score: 9.5, maxScore: 10 };
    await otherTeacher.put(classPath(slot.id) + '/marks').send(mark).expect(404);
    await teacher.put(classPath(slot.id) + '/marks').send({ ...mark, score: 11 }).expect(400);
    expect((await teacher.put(classPath(slot.id) + '/marks').send(mark)).status).toBeLessThan(300);
    expect((await teacher.put(classPath(slot.id) + '/marks').send({ ...mark, score: 8 })).status).toBeLessThan(300);
    expect((await teacher.get(classPath(slot.id) + '/marks').expect(200)).body)
      .toMatchObject({ total: 1, items: [{ studentId, score: 8, title: 'Quiz' }] });
    expect((await student.get(api + '/student/marks').query({ termId: term.id }).expect(200)).body)
      .toMatchObject({ total: 1, items: [{ score: 8, subjectName: 'Calculus' }] });
    expect((await unassigned.get(api + '/student/marks').query({ termId: term.id }).expect(200)).body.items).toEqual([]);
    await student.get(api + '/student/marks').query({ studentId: unassignedId }).expect(400);
    await student.get(api + '/student/attendance').query({ termId: foreignTerm.id }).expect(404);

    await Promise.all([attendance(slot.id, 'Present'), attendance(slot.id, 'Present')]).then((responses) => {
      expect(responses.every(({ status }) => status < 300)).toBe(true);
    });
    expect(await academics.AttendanceRecord.countDocuments({ instituteId, slotId: slot.id, studentId, date: today })).toBe(1);
    expect(await models.AuditLog.countDocuments({ instituteId, event: 'attendance_updated' })).toBe(4);
    expect(await models.AuditLog.countDocuments({ instituteId, event: 'mark_updated' })).toBe(2);
  });

  it('allows term dates to narrow only when all dated academic records still fit', async () => {
    const { agent: admin } = await signIn('academic.admin');
    const { agent: teacher, id: teacherId } = await signIn('academic.teacher');
    const { id: studentId } = await signIn('second.student');
    const dates = { name: 'Term date edit', startsOn: '2025-01-01', endsOn: '2025-01-31' };
    const { body: term } = await admin.post(api + '/terms').send(dates).expect(201);
    const { body: batch } = await admin.post(api + '/batches')
      .send({ course: 'BSc', year: 1, semester: 1, section: 'B' }).expect(201);
    const { body: subject } = await admin.post(api + '/subjects')
      .send({ name: 'Statistics', code: 'STA101', type: 'core' }).expect(201);
    const scope = { termId: term.id, batchId: batch.id, subjectId: subject.id };
    await admin.post(api + '/enrollments').send({ ...scope, studentId }).expect(201);
    const { body: slot } = await admin.post(api + '/slots')
      .send({ ...scope, teacherId, weekday: 1, startTime: '10:00', endTime: '11:00' }).expect(201);

    const updateTerm = (bounds: Partial<typeof dates>) => admin.patch(`${api}/terms/${term.id}`).send({ ...dates, ...bounds });
    const classPath = `${api}/slots/${slot.id}`;
    const addExtra = (date: string) => teacher.post(classPath + '/extra').send({ date, startTime: '12:00', endTime: '13:00' });

    await addExtra('2025-01-05').expect(201);
    await updateTerm({ startsOn: '2025-01-06' }).expect(409);
    await teacher.put(classPath + '/attendance')
      .send({ date: '2025-01-27', records: [{ studentId, status: 'Present' }] }).expect(204);
    await updateTerm({ endsOn: '2025-01-26' }).expect(409);
    await teacher.put(classPath + '/marks')
      .send({ studentId, title: 'Quiz', assessedOn: '2025-01-29', score: 9, maxScore: 10 }).expect(200);
    await updateTerm({ endsOn: '2025-01-28' }).expect(409);

    await updateTerm({ startsOn: '2025-01-04', endsOn: '2025-01-30' }).expect(200);
    const [extra, shrink] = await Promise.all([
      addExtra('2025-01-04'), updateTerm({ startsOn: '2025-01-05', endsOn: '2025-01-29' }),
    ]);
    expect([[201, 409], [400, 200]]).toContainEqual([extra.status, shrink.status]);
  });

  it('rejects an earlier term start that would overlap recurring slots', async () => {
    const { agent: admin } = await signIn('academic.admin');
    const { id: teacherId } = await signIn('academic.teacher');
    const firstDay = '2025-03-10';
    const earlierStart = '2025-03-03';
    const dates = { name: 'Term start extension', startsOn: firstDay, endsOn: '2025-04-04' };
    const { body: term } = await admin.post(api + '/terms').send(dates).expect(201);
    const { body: batch } = await admin.post(api + '/batches')
      .send({ course: 'BSc', year: 2, semester: 4, section: 'B' }).expect(201);
    const { body: subject } = await admin.post(api + '/subjects')
      .send({ name: 'Optics', code: 'PHY202', type: 'core' }).expect(201);
    const slotInput = {
      termId: term.id, batchId: batch.id, subjectId: subject.id, teacherId,
      weekday: weekdayOf(firstDay), startTime: '11:00', endTime: '12:00',
    };
    const { body: original } = await admin.post(api + '/slots').send(slotInput).expect(201);
    await admin.patch(`${api}/slots/${original.id}/retirement`).send({ inactiveFrom: firstDay }).expect(200);
    const { body: successor } = await admin.post(api + '/slots').send(slotInput).expect(201);
    const moveStartEarlier = () => admin.patch(`${api}/terms/${term.id}`).send({ ...dates, startsOn: earlierStart });

    await moveStartEarlier().expect(409);
    expect((await academics.Term.findById(term.id).lean())?.startsOn).toBe(firstDay);

    await admin.patch(`${api}/slots/${successor.id}`).send({ ...slotInput, activeFrom: firstDay }).expect(200);
    const { body: widened } = await moveStartEarlier().expect(200);
    expect(widened.startsOn).toBe(earlierStart);
  });

  it('ends enrollments and retires classes without removing saved history', async () => {
    const today = todayInTimeZone(timeZone);
    const past = new Date(Date.parse(today) - 7 * 86_400_000).toISOString().slice(0, 10);
    const { agent: admin } = await signIn('academic.admin');
    const { agent: teacher, id: teacherId } = await signIn('academic.teacher');
    const { id: remainingStudentId } = await signIn('academic.student');
    const { agent: student, id: studentId } = await signIn('second.student');
    const term = (await admin.post(api + '/terms').send({
      name: 'Attendance history', startsOn: past, endsOn: today,
    }).expect(201)).body;
    const batch = (await admin.post(api + '/batches').send({ course: 'BSc', year: 2, semester: 3, section: 'A' }).expect(201)).body;
    const subject = (await admin.post(api + '/subjects').send({ name: 'Physics', code: 'PHY101', type: 'core' }).expect(201)).body;
    const scope = { termId: term.id, batchId: batch.id, subjectId: subject.id };
    const enrollment = (await admin.post(api + '/enrollments').send({ ...scope, studentId }).expect(201)).body;
    await admin.post(api + '/enrollments').send({ ...scope, studentId: remainingStudentId }).expect(201);
    const slot = (await admin.post(api + '/slots').send({
      ...scope, teacherId, weekday: weekdayOf(today), startTime: '18:00', endTime: '19:00',
    }).expect(201)).body;
    const classPath = `${api}/slots/${slot.id}`;
    const endEnrollment = `${api}/enrollments/${enrollment.id}/end`;
    const retirement = classPath + '/retirement';
    const mark = { studentId, title: 'Stored quiz', assessedOn: past, score: 7, maxScore: 10 };
    const attendanceAt = (date: string) => ({ date, records: [{ studentId, status: 'Present' }] });

    await teacher.put(classPath + '/attendance').send(attendanceAt(past)).expect(204);
    await teacher.put(classPath + '/marks').send(mark).expect(200);
    await teacher.patch(endEnrollment).send({ inactiveFrom: today }).expect(403);
    await admin.patch(endEnrollment).send({ inactiveFrom: '1900-01-01' }).expect(400);
    await admin.patch(endEnrollment).send({ inactiveFrom: past }).expect(409);
    const { body: ended } = await admin.patch(endEnrollment).send({ inactiveFrom: today }).expect(200);
    expect(ended.inactiveFrom).toBe(today);

    const { body: oldDay } = await student.get(api + '/student/day').query({ date: past }).expect(200);
    expect(oldDay.classes.items).toContainEqual(expect.objectContaining({ id: slot.id, status: 'Present' }));
    const { body: newDay } = await student.get(api + '/student/day').query({ date: today }).expect(200);
    expect(newDay.classes.items).not.toContainEqual(expect.objectContaining({ id: slot.id }));
    for (const date of [undefined, today]) {
      const query = { termId: term.id, ...(date && { date }) };
      expect((await student.get(api + '/slots').query(query).expect(200)).body.total).toBe(0);
    }
    expect((await teacher.get(classPath + '/attendance').query({ date: today }).expect(200)).body)
      .toMatchObject({ total: 1, items: [{ studentId: remainingStudentId }] });
    const { body: activeDashboard } = await teacher.get(api + '/teacher/dashboard').expect(200);
    expect(activeDashboard.classes.items).toContainEqual(expect.objectContaining({ id: slot.id, studentCount: 1 }));
    await teacher.put(classPath + '/attendance').send(attendanceAt(today)).expect(404);
    await teacher.put(classPath + '/marks').send({ ...mark, assessedOn: today }).expect(404);

    await teacher.patch(retirement).send({ inactiveFrom: today }).expect(403);
    await admin.patch(retirement).send({ inactiveFrom: past }).expect(409);
    const { body: retired } = await admin.patch(retirement).send({ inactiveFrom: today }).expect(200);
    expect(retired.inactiveFrom).toBe(today);
    const { body: teacherClasses } = await teacher.get(api + '/slots').query({ termId: term.id }).expect(200);
    expect(teacherClasses.items).toMatchObject([{ id: slot.id, inactiveFrom: today }]);
    const { body: dashboard } = await teacher.get(api + '/teacher/dashboard').expect(200);
    expect(dashboard.classes.items).not.toContainEqual(expect.objectContaining({ id: slot.id }));
    await teacher.get(classPath + '/attendance').query({ date: today }).expect(400);
    await teacher.post(classPath + '/extra').send({ date: today, startTime: '19:00', endTime: '20:00' }).expect(400);
    expect((await teacher.get(classPath + '/attendance').query({ date: past }).expect(200)).body.total).toBe(2);
    expect((await student.get(api + '/student/marks').query({ termId: term.id }).expect(200)).body.items)
      .toMatchObject([{ title: 'Stored quiz', score: 7 }]);

    await admin.patch(retirement).send({ inactiveFrom: null }).expect(200);
    await admin.patch(endEnrollment).send({ inactiveFrom: null }).expect(200);
    expect((await teacher.get(classPath + '/attendance').query({ date: today }).expect(200)).body.total).toBe(2);
    expect((await student.get(api + '/slots').query({ termId: term.id }).expect(200)).body.total).toBe(1);
  });

  it('applies the first active date to slot replacements and transfers between batches', async () => {
    const { agent: admin } = await signIn('academic.admin');
    const { agent: teacher, id: teacherId } = await signIn('academic.teacher');
    const { agent: student, id: studentId } = await signIn('second.student');
    const { agent: peer, id: peerId } = await signIn('academic.student');
    const firstDay = '2025-02-03';
    const replacementDay = '2025-02-10';
    const transferDay = '2025-02-17';
    const returnDay = '2025-02-24';
    const termDates = { name: 'Midterm transfer', startsOn: firstDay, endsOn: '2025-02-28' };
    const { body: term } = await admin.post(api + '/terms').send(termDates).expect(201);
    const { body: originalBatch } = await admin.post(api + '/batches')
      .send({ course: 'Engineering', year: 2, semester: 3, section: 'A' }).expect(201);
    const { body: nextBatch } = await admin.post(api + '/batches')
      .send({ course: 'Engineering', year: 2, semester: 3, section: 'B' }).expect(201);
    const { body: subject } = await admin.post(api + '/subjects')
      .send({ name: 'Materials', code: 'ENG210', type: 'core' }).expect(201);
    const scope = { termId: term.id, subjectId: subject.id, batchId: originalBatch.id };
    const nextScope = { ...scope, batchId: nextBatch.id };
    const slotInput = { ...scope, teacherId, weekday: 1, startTime: '10:00', endTime: '11:00' };
    const { body: previousEnrollment } = await admin.post(api + '/enrollments').send({ ...scope, studentId }).expect(201);
    await admin.post(api + '/enrollments').send({ ...scope, studentId: peerId }).expect(201);
    const { body: previousClass } = await admin.post(api + '/slots').send(slotInput).expect(201);
    const { body: nextClass } = await admin.post(api + '/slots').send({ ...slotInput, ...nextScope }).expect(201);
    const path = (id: string) => `${api}/slots/${id}`;
    const oldEnrollmentEnd = `${api}/enrollments/${previousEnrollment.id}/end`;
    const oldSlotRetirement = path(previousClass.id) + '/retirement';
    const recordAttendance = (id: string, date: string, attendee = studentId) => teacher.put(path(id) + '/attendance')
      .send({ date, records: [{ studentId: attendee, status: 'Present' }] });
    const recordMark = (id: string, assessedOn: string, attendee = studentId) => teacher.put(path(id) + '/marks')
      .send({ studentId: attendee, assessedOn, title: 'Weekly quiz', score: 9, maxScore: 10 });
    const narrowTerm = (endsOn: string) => admin.patch(`${api}/terms/${term.id}`).send({ ...termDates, endsOn });

    await recordAttendance(previousClass.id, firstDay).expect(204);
    const { body: preTransferExtra } = await teacher.post(path(nextClass.id) + '/extra')
      .send({ date: firstDay, startTime: '13:00', endTime: '14:00' }).expect(201);
    await admin.post(api + '/enrollments').send({ ...nextScope, studentId, activeFrom: '2025-02-02' }).expect(400);
    await admin.post(api + '/enrollments').send({ ...nextScope, studentId, activeFrom: transferDay }).expect(409);
    await admin.patch(oldEnrollmentEnd).send({ inactiveFrom: replacementDay }).expect(200);
    const { body: nextEnrollment } = await admin.post(api + '/enrollments')
      .send({ ...nextScope, studentId, activeFrom: transferDay }).expect(201);
    expect(nextEnrollment.activeFrom).toBe(transferDay);
    await narrowTerm('2025-02-16').expect(409);
    await admin.patch(oldEnrollmentEnd).send({ inactiveFrom: null }).expect(409);

    const replacementInput = { ...slotInput, activeFrom: replacementDay };
    await admin.post(api + '/slots').send({ ...replacementInput, activeFrom: '2025-03-01' }).expect(400);
    await admin.post(api + '/slots').send(replacementInput).expect(409);
    await admin.patch(oldSlotRetirement).send({ inactiveFrom: replacementDay }).expect(200);
    const replacements = await Promise.all([
      admin.post(api + '/slots').send(replacementInput), admin.post(api + '/slots').send(replacementInput),
    ]);
    expect(replacements.map(({ status }) => status).sort()).toEqual([201, 409]);
    const { body: replacement } = replacements.find(({ status }) => status === 201)!;
    await admin.patch(oldSlotRetirement).send({ inactiveFrom: null }).expect(409);
    await admin.patch(path(replacement.id) + '/retirement').send({ inactiveFrom: '2025-02-09' }).expect(400);
    await admin.patch(`${api}/enrollments/${nextEnrollment.id}/end`).send({ inactiveFrom: replacementDay }).expect(400);

    const { body: firstDaySchedule } = await student.get(api + '/student/day').query({ date: firstDay }).expect(200);
    expect(firstDaySchedule.classes.items).toMatchObject([{ id: previousClass.id, status: 'Present' }]);
    const { body: betweenBatches } = await student.get(api + '/student/day').query({ date: replacementDay }).expect(200);
    expect(betweenBatches.classes.items).toEqual([]);
    const { body: transferDaySchedule } = await student.get(api + '/student/day').query({ date: transferDay }).expect(200);
    expect(transferDaySchedule.classes.items).toMatchObject([{ id: nextClass.id, status: 'NotMarked' }]);
    const { body: studentTimetable } = await student.get(api + '/slots').query({ termId: term.id }).expect(200);
    expect(studentTimetable.items).toMatchObject([{ id: nextClass.id }]);
    const { body: peerBefore } = await peer.get(api + '/slots').query({ termId: term.id, date: firstDay }).expect(200);
    expect(peerBefore.items).toMatchObject([{ id: previousClass.id }]);
    const { body: peerAfter } = await peer.get(api + '/slots').query({ termId: term.id, date: replacementDay }).expect(200);
    expect(peerAfter.items).toMatchObject([{ id: replacement.id, activeFrom: replacementDay }]);
    const { body: beforeRoster } = await teacher.get(path(nextClass.id) + '/roster').query({ date: firstDay }).expect(200);
    expect(beforeRoster.items).toEqual([]);
    const { body: afterRoster } = await teacher.get(path(nextClass.id) + '/roster').query({ date: transferDay }).expect(200);
    expect(afterRoster.items).toMatchObject([{ studentId }]);
    const { body: attendanceBefore } = await teacher.get(path(nextClass.id) + '/attendance').query({ date: firstDay }).expect(200);
    expect(attendanceBefore.items).toEqual([]);
    await recordAttendance(nextClass.id, firstDay).expect(404);
    await recordMark(nextClass.id, firstDay).expect(404);
    await recordAttendance(nextClass.id, transferDay).expect(204);
    await recordMark(nextClass.id, transferDay).expect(200);
    await recordMark(preTransferExtra.id, transferDay).expect(200);

    await teacher.get(path(replacement.id) + '/attendance').query({ date: firstDay }).expect(400);
    await recordAttendance(replacement.id, firstDay, peerId).expect(400);
    await recordMark(replacement.id, firstDay, peerId).expect(400);
    await recordMark(replacement.id, replacementDay, peerId).expect(200);
    await admin.patch(path(replacement.id)).send({ ...slotInput, activeFrom: transferDay }).expect(409);
    await admin.patch(path(replacement.id)).send({ ...slotInput, activeFrom: null }).expect(409);
    const { body: saved } = await admin.patch(path(replacement.id)).send({ ...slotInput, room: 'Lab 2' }).expect(200);
    expect(saved.activeFrom).toBe(replacementDay);
    await recordAttendance(replacement.id, replacementDay, peerId).expect(204);

    const returnEnrollment = { ...scope, studentId, activeFrom: returnDay };
    await admin.post(api + '/enrollments').send(returnEnrollment).expect(409);
    await admin.patch(`${api}/enrollments/${nextEnrollment.id}/end`).send({ inactiveFrom: returnDay }).expect(200);
    await admin.post(api + '/enrollments').send(returnEnrollment).expect(201);
    await recordAttendance(nextClass.id, returnDay).expect(404);
    await recordAttendance(replacement.id, returnDay).expect(204);
    await recordMark(replacement.id, returnDay).expect(200);

    const newCutoff = '2025-02-09';
    const { body: shortened } = await admin.patch(oldEnrollmentEnd).send({ inactiveFrom: newCutoff }).expect(200);
    expect(shortened.inactiveFrom).toBe(newCutoff);
    await admin.patch(oldEnrollmentEnd).send({ inactiveFrom: firstDay }).expect(409);
    const { body: originalRoster } = await teacher.get(path(replacement.id) + '/roster').expect(200);
    expect(originalRoster.total).toBe(2);
    expect(originalRoster.items.map(({ studentId: id }: { studentId: string }) => id).sort())
      .toEqual([studentId, peerId].sort());
  });
});
