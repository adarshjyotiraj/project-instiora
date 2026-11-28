import { createECDH, randomBytes } from 'node:crypto';
import express from 'express';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createConnection, Types, type Connection } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAcademicModels } from '../academics/models.js';
import { hashPassword } from '../auth/crypto.js';
import { createAuthRouter } from '../auth/router.js';
import { handleErrors } from '../errors.js';
import { createAuthModels } from '../models/auth.js';
import { enqueueLowAttendanceNotifications } from './attendance.js';
import { createNotificationModels } from './models.js';
import { enqueueDueInstallmentReminders, type FeeReminderSource } from './reminders.js';
import { createNotificationRouter } from './router.js';
import { enqueueCampusPublicationNotification } from './service.js';
import { endpointHash } from './subscriptions.js';

const instituteId = new Types.ObjectId();
const otherInstituteId = new Types.ObjectId();
const password = 'notification-test-password';
const path = '/api/v1/notifications';

describe('notifications', () => {
  let replica: MongoMemoryReplSet;
  let connection: Connection;
  let deps: {
    models: ReturnType<typeof createAuthModels>;
    academics: ReturnType<typeof createAcademicModels>;
    notifications: ReturnType<typeof createNotificationModels>;
    instituteId: Types.ObjectId;
    jwtSecret: string;
    timeZone: string;
  };
  let firstStudent: Types.ObjectId;
  let app: ReturnType<typeof express>;

  beforeAll(async () => {
    replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    connection = await createConnection(replica.getUri()).asPromise();
    const models = createAuthModels(connection);
    const academics = createAcademicModels(connection);
    const notifications = createNotificationModels(connection);
    deps = { models, academics, notifications, instituteId, jwtSecret: 'b6'.repeat(32), timeZone: 'Asia/Kolkata' };
    await Promise.all([models.initialize(), academics.initialize(), notifications.initialize()]);
    await models.Institute.create({ _id: instituteId, instituteId, name: 'Notification College' });
    const passwordHash = await hashPassword(password);
    const [first] = await models.User.create([
      { username: 'first.student', role: 'student' },
      { username: 'second.student', role: 'student' },
      { username: 'first.teacher', role: 'teacher' },
    ].map(({ username, role }) => ({ instituteId, username, role, displayName: username, passwordHash, mustChangePassword: false })));
    firstStudent = first!._id;
    app = express();
    app.use(express.json());
    app.use('/api/auth', await createAuthRouter({ ...deps, secureCookies: false, sendPasswordReset: async () => {} }));
    app.use(path, createNotificationRouter({ ...deps, vapidPublicKey: 'configured-for-tests' }));
    app.use((_req, res) => { res.sendStatus(404); });
    app.use(handleErrors(() => {}));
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

  it('shows committed audience alerts only and persists independent read receipts', async () => {
    const publication = {
      instituteId, kind: 'campus_publication' as const, sourceId: 'notice-1', title: 'Campus notice',
      href: '/notices?publication=notice-1', audience: 'students' as const, publishedAt: new Date(),
    };
    await expect(connection.transaction(async (session) => {
      await enqueueCampusPublicationNotification(deps, { ...publication, sourceId: 'aborted' }, session);
      throw new Error('Abort publication');
    })).rejects.toThrow('Abort publication');
    await connection.transaction(async (session) => {
      await enqueueCampusPublicationNotification(deps, publication, session);
      await enqueueCampusPublicationNotification(deps, publication, session);
      await enqueueCampusPublicationNotification(deps, { ...publication, instituteId: otherInstituteId }, session);
    });
    const [student, peer, teacher] = await Promise.all([
      signIn('first.student'), signIn('second.student'), signIn('first.teacher'),
    ]);
    await request(app).get(path).expect(401);
    const { body } = await student.get(path).expect(200);
    expect(body).toMatchObject({ total: 1, unreadCount: 1, items: [{ title: publication.title, readAt: null }] });
    const id = body.items[0].id as string;
    await teacher.patch(`${path}/${id}/read`).expect(404);
    expect((await teacher.get(path).expect(200)).body.items).toEqual([]);
    await student.patch(`${path}/${id}/read`).expect(204);
    const read = (await student.get(path).expect(200)).body;
    expect(read.unreadCount).toBe(0);
    expect(read.items[0].readAt).toEqual(expect.any(String));
    expect((await peer.get(path).expect(200)).body.unreadCount).toBe(1);
    await peer.post(`${path}/read-all`).expect(204);
    expect((await peer.get(path).expect(200)).body.unreadCount).toBe(0);
  });

  it('warns only when regular subject attendance falls across 75 percent', async () => {
    const termId = new Types.ObjectId();
    const subjectId = new Types.ObjectId();
    const slotId = new Types.ObjectId();
    const batchId = new Types.ObjectId();
    const filter = { instituteId, termId, subjectId, batchId, studentId: firstStudent };
    await deps.academics.Term.create({ _id: termId, instituteId, name: 'Test term', startsOn: '2020-01-01', endsOn: '2090-12-31' });
    await deps.academics.Subject.create({ _id: subjectId, instituteId, name: 'Physics', code: 'PHY', type: 'core' });
    await deps.academics.AttendanceRecord.create([
      { ...filter, slotId, date: '2025-02-01', status: 'Present', isExtra: false },
      { ...filter, slotId, date: '2025-02-02', status: 'Present', isExtra: false },
      { ...filter, slotId, date: '2025-02-03', status: 'Present', isExtra: false },
      { ...filter, slotId, date: '2025-02-04', status: 'Absent', isExtra: false },
      { ...filter, slotId, date: '2025-02-05', status: 'Absent', isExtra: true },
    ]);
    const student = await signIn('first.student');
    const peer = await signIn('second.student');
    const warningCount = async (agent: typeof student) => {
      const { body } = await agent.get(path).expect(200);
      return (body.items as Array<{ kind: string }>).filter(({ kind }) => kind === 'low_attendance').length;
    };
    async function change(date: string, previousStatus: 'Present' | 'Absent', status: 'Present' | 'Absent', isExtra = false) {
      await connection.transaction(async (session) => {
        await deps.academics.AttendanceRecord.updateOne({ ...filter, slotId, date }, { $set: { status } }, { session });
        await enqueueLowAttendanceNotifications(deps, {
          termId, subjectId, isExtra, changes: [{ studentId: firstStudent, previousStatus, status }],
        }, session);
      });
    }

    await change('2025-02-05', 'Absent', 'Present', true);
    expect(await warningCount(student)).toBe(0);
    await change('2025-02-01', 'Present', 'Absent');
    await change('2025-02-02', 'Present', 'Absent');
    expect(await warningCount(student)).toBe(1);
    await change('2025-02-01', 'Absent', 'Present');
    await change('2025-02-02', 'Absent', 'Present');
    await change('2025-02-01', 'Present', 'Absent');
    expect(await warningCount(student)).toBe(2);
    expect(await warningCount(peer)).toBe(0);
  });

  it('keeps browser subscriptions and email preferences bound to the account that enabled them', async () => {
    const [student, peer] = await Promise.all([signIn('first.student'), signIn('second.student')]);
    const endpoint = 'https://fcm.googleapis.com/fcm/send/example';
    const keys = {
      p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    };
    const subscription = { endpoint, keys, expirationTime: null };
    const subscriptionPath = `${path}/push-subscription`;
    const settingsPath = `${path}/settings?endpointHash=${endpointHash(endpoint)}`;

    await student.put(subscriptionPath).send({ ...subscription, endpoint: 'https://example.com/push' }).expect(400);
    await student.put(subscriptionPath).send(subscription).expect(204);
    await student.put(subscriptionPath).send(subscription).expect(204);
    await peer.put(subscriptionPath).send(subscription).expect(409);
    await peer.delete(subscriptionPath).send({ endpoint }).expect(204);

    const enabled = await student.patch(settingsPath).send({ emailEnabled: true }).expect(200);
    expect(enabled.body).toMatchObject({ emailEnabled: true, pushSubscribed: true });
    const other = await peer.get(settingsPath).expect(200);
    expect(other.body).toMatchObject({ emailEnabled: false, pushSubscribed: false });

    await student.delete(subscriptionPath).send({ endpoint }).expect(204);
    const disabled = await student.get(settingsPath).expect(200);
    expect(disabled.body).toMatchObject({ emailEnabled: true, pushSubscribed: false });
  });

  it('queues an upcoming reminder and an overdue reminder once per installment', async () => {
    const installment = { installmentId: 'one-installment', studentId: firstStudent.toHexString(), dueOn: '2026-01-05', title: 'Tuition' };
    const source: FeeReminderSource = async ({ through, cursor }) => ({
      items: through >= installment.dueOn && cursor ? [installment] : [],
      nextCursor: cursor ? undefined : 'next-page',
    });
    const filter = { instituteId, sourceId: installment.installmentId };
    await enqueueDueInstallmentReminders(deps, source, '2026-01-01');
    expect(await deps.notifications.Notification.countDocuments(filter)).toBe(0);
    for (const today of ['2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07']) {
      await enqueueDueInstallmentReminders(deps, source, today);
    }
    const reminders = await deps.notifications.Notification.find(filter).lean();
    expect(reminders.map(({ kind }) => kind).sort()).toEqual(['installment_overdue', 'installment_upcoming']);
    const jobs = await deps.notifications.Outbox.find({ instituteId, notificationId: { $in: reminders.map(({ _id }) => _id) } }).lean();
    expect(jobs.map(({ stage }) => stage)).toEqual(['dispatch', 'dispatch']);
  });
});
