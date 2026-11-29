import { Router } from 'express';
import { MemoryStore } from 'express-rate-limit';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createConnection, Types, type Connection } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { todayInTimeZone, weekdayOf } from '../academics/access.js';
import { createAcademicModels } from '../academics/models.js';
import { createAcademicRouter } from '../academics/router.js';
import { createApp } from '../app.js';
import { createAuditRouter } from '../audit/router.js';
import { digestToken, hashPassword, verifyPassword } from '../auth/crypto.js';
import { createAuthRouter } from '../auth/router.js';
import { parseEnv } from '../env.js';
import { createAuthModels } from '../models/auth.js';
import { createLogger } from '../observability.js';
import type { IdentityInviteDelivery } from './invite-delivery.js';
import { consumeIdentityInvite, getIdentityInviteModel } from './invite.js';
import { createIdentityMethodsRouter } from './methods.js';
import { createIdentityProvisioningRouter } from './provisioning-router.js';

const instituteId = new Types.ObjectId();
const otherInstituteId = new Types.ObjectId();
const adminPath = '/api/v1/identity/admin';
const registration = `${adminPath}/registration/csv`;
const invitesPath = `${adminPath}/invites`;
const password = 'provisioning-admin-password';
const timeZone = 'Asia/Kolkata';
const rolePath = (userId: string) => `${adminPath}/users/${userId}/role`;

describe('identity provisioning', () => {
  let mongo: MongoMemoryReplSet;
  let connection: Connection;
  let models: ReturnType<typeof createAuthModels>;
  let academics: ReturnType<typeof createAcademicModels>;
  let invites: ReturnType<typeof getIdentityInviteModel>;
  let app: ReturnType<typeof createApp>;
  let admin: ReturnType<typeof request.agent>;
  let passwordHash: string;
  const sendSms = vi.fn<NonNullable<IdentityInviteDelivery['sms']>>().mockResolvedValue(undefined);

  beforeAll(async () => {
    mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    connection = await createConnection(mongo.getUri()).asPromise();
    models = createAuthModels(connection);
    academics = createAcademicModels(connection);
    invites = getIdentityInviteModel(connection);
    await Promise.all([models.initialize(), academics.initialize(), invites.init()]);
    await models.Institute.create({ _id: instituteId, instituteId, name: 'College', settings: { google: { enabled: true } } });
    passwordHash = await hashPassword(password);
    await models.User.create([
      { username: 'test.admin', displayName: 'Provisioning Admin', role: 'admin' },
      { username: 'test.teacher', displayName: 'Provisioning Teacher', role: 'teacher' },
    ].map((account) => ({ instituteId, passwordHash, mustChangePassword: false, ...account })));
    const config = parseEnv({
      NODE_ENV: 'test', MONGODB_URI: 'mongodb://localhost/erp', REDIS_URL: 'redis://localhost:6379',
      TENANT_INSTITUTE_ID: instituteId.toHexString(), JWT_SECRET: 'ab'.repeat(32), COOKIE_SECURE: 'false',
      WEB_ORIGINS: 'https://student.test,https://staff.test', STUDENT_WEB_URL: 'https://student.test/school/',
      STAFF_WEB_URL: 'https://staff.test/', LOG_LEVEL: 'silent',
    });
    const deps = { models, instituteId, jwtSecret: config.JWT_SECRET, configuredProviders: new Set(['google'] as const) };
    const identity = Router();
    identity.use(await createIdentityMethodsRouter(deps));
    identity.use('/admin', createIdentityProvisioningRouter({
      ...deps, academics, invites, timeZone, studentUrl: config.STUDENT_WEB_URL, staffUrl: config.STAFF_WEB_URL,
      delivery: { email: async () => { throw new Error('SMTP failed'); }, sms: sendSms },
    }));
    app = createApp({
      config, identity, logger: createLogger(config), checkReadiness: async () => true,
      createRateLimitStore: () => new MemoryStore(), passwordLoginLimit: 50,
      auth: await createAuthRouter({ ...deps, secureCookies: false, sendPasswordReset: async () => {} }),
      audit: createAuditRouter(deps),
      academics: createAcademicRouter({ ...deps, academics, timeZone }),
    });
    admin = request.agent(app);
    await admin.post('/api/auth/login').send({ identifier: 'test.admin', password, portal: 'staff' }).expect(200);
  });

  afterAll(async () => {
    await connection?.close();
    await mongo?.stop();
  });

  async function user(username: string, tenant = instituteId) {
    return models.User.create({
      instituteId: tenant, role: 'student', displayName: username, username,
      email: `${username}@example.test`, mustChangePassword: false,
    });
  }

  async function staffAccount(username: string, role: 'admin' | 'staff' | 'teacher', tenant = instituteId) {
    return models.User.create({ instituteId: tenant, displayName: username, username, role, passwordHash, mustChangePassword: false });
  }

  async function signIn(username: string, reauthenticate = false) {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ identifier: username, password, portal: 'staff' }).expect(200);
    if (reauthenticate) await agent.post('/api/v1/identity/reauth/password').send({ password }).expect(204);
    return agent;
  }

  it('changes a role, revokes existing credentials, and exposes the audit transition to administrators', async () => {
    const administrator = await signIn('test.admin', true);
    const employee = await staffAccount('promoted.staff', 'staff');
    const priorSession = await signIn(employee.username);
    const secondSession = await signIn(employee.username);
    await models.User.updateOne({ _id: employee._id }, {
      $set: { resetTokenHash: 'previous-reset-hash', resetExpiresAt: new Date(Date.now() + 60_000) },
    });
    const { body: { invite } } = await administrator.post(invitesPath).send({ userId: employee.id, provider: 'google', delivery: 'print' }).expect(201);

    const { body } = await administrator.patch(rolePath(employee.id)).send({ role: 'admin' }).expect(200);
    expect(body).toEqual({ user: { id: employee.id, username: employee.username, displayName: employee.displayName, active: true, role: 'admin' } });
    await priorSession.get('/api/auth/me').expect(401);
    await secondSession.post('/api/auth/refresh').expect(401);
    const updated = await models.User.findById(employee.id).select('+resetTokenHash +resetExpiresAt').lean();
    expect(updated).toMatchObject({ credentialVersion: 1, role: 'admin' });
    expect(updated).not.toHaveProperty('resetTokenHash');
    expect(updated).not.toHaveProperty('resetExpiresAt');
    expect(await invites.findById(invite.id).lean()).toMatchObject({ status: 'revoked', revokedAt: expect.any(Date) });
    const promoted = await signIn(employee.username);
    await promoted.get(`${adminPath}/users`).expect(200);

    // Retrying the completed change preserves the promoted administrator's new session and audit history.
    await administrator.patch(rolePath(employee.id)).send({ role: 'admin' }).expect(200);
    await promoted.get('/api/auth/me').expect(200);
    const actor = await models.User.findOne({ instituteId, username: 'test.admin' }).orFail();
    const audit = await administrator.get('/api/v1/audit').query({ event: 'identity_role_changed' }).expect(200);
    expect(audit.body.items).toEqual([{
      id: expect.any(String), event: 'identity_role_changed', occurredAt: expect.any(String), requestId: expect.any(String),
      userId: actor.id, entityId: employee.id, previousRole: 'staff', newRole: 'admin',
    }]);
  });

  it('requires an active administrator with recent proof and restricts changes to local non-student accounts', async () => {
    const actor = await models.User.findOne({ instituteId, username: 'test.admin' }).orFail();
    const teacher = await models.User.findOne({ instituteId, username: 'test.teacher' }).orFail();
    const student = await user('role.student');
    await academics.StudentProfile.create({ instituteId, userId: student._id, admissionNo: 'role-student' });
    const foreign = await staffAccount('role.foreign', 'staff', otherInstituteId);
    const inactive = await staffAccount('role.inactive', 'staff');
    await models.User.updateOne({ _id: inactive._id }, { $set: { active: false } });

    await request(app).patch(rolePath(teacher.id)).send({ role: 'admin' }).expect(401);
    await (await signIn(teacher.username, true)).patch(rolePath(teacher.id)).send({ role: 'admin' }).expect(403);
    const administrator = await signIn(actor.username);
    const proofRequired = await administrator.patch(rolePath(teacher.id)).send({ role: 'admin' }).expect(403);
    expect(proofRequired.body.error.code).toBe('REAUTHENTICATION_REQUIRED');
    await administrator.post('/api/v1/identity/reauth/password').send({ password }).expect(204);
    for (const data of [{ role: 'student' }, { role: 'admin', active: true }, {}]) {
      await administrator.patch(rolePath(teacher.id)).send(data).expect(400);
    }
    await administrator.patch(rolePath('invalid-id')).send({ role: 'admin' }).expect(400);
    await administrator.patch(rolePath(actor.id)).send({ role: 'staff' }).expect(409);
    await administrator.patch(rolePath(student.id)).send({ role: 'staff' }).expect(409);
    await administrator.patch(rolePath(foreign.id)).send({ role: 'admin' }).expect(404);
    await administrator.patch(rolePath(inactive.id)).send({ role: 'admin' }).expect(404);
    expect(await academics.StudentProfile.exists({ instituteId, userId: student._id, admissionNo: 'role-student' })).toBeTruthy();

    await models.RefreshSession.updateMany({ instituteId, userId: actor._id }, {
      $set: { reauthenticatedAt: new Date(Date.now() - 6 * 60_000) },
    });
    const staleProof = await administrator.patch(rolePath(teacher.id)).send({ role: 'admin' }).expect(403);
    expect(staleProof.body.error.code).toBe('REAUTHENTICATION_REQUIRED');
  });

  it('preserves historical classes and blocks role changes while the teacher still has upcoming classes', async () => {
    const administrator = await signIn('test.admin', true);
    const teacher = await staffAccount('role.assigned', 'teacher');
    const term = await academics.Term.create({ instituteId, name: 'Role Test', startsOn: '2024-01-01', endsOn: '2099-12-31' });
    const [batch, subject] = await Promise.all([
      academics.Batch.create({ instituteId, course: 'Role Test', year: 1, semester: 1, section: 'A' }),
      academics.Subject.create({ instituteId, name: 'Role Test', code: 'ROLE01', type: 'core' }),
    ]);
    const slotInput = { termId: term.id, batchId: batch.id, subjectId: subject.id, teacherId: teacher.id,
      weekday: 1, startTime: '09:00', endTime: '10:00' };
    const schedule = '/api/academics/slots';
    const { body: slot } = await administrator.post(schedule).send(slotInput).expect(201);
    const blocked = await administrator.patch(rolePath(teacher.id)).send({ role: 'staff' }).expect(409);
    expect(blocked.body.error.code).toBe('ACTIVE_TEACHER_ASSIGNMENTS');
    const today = todayInTimeZone(timeZone);
    await administrator.patch(`${schedule}/${slot.id}/retirement`).send({ inactiveFrom: today }).expect(200);
    const extra = await academics.TimetableSlot.create({
      instituteId, ...slotInput, weekday: weekdayOf(today), extraDate: today, startTime: '11:00', endTime: '12:00',
    });
    await administrator.patch(rolePath(teacher.id)).send({ role: 'staff' }).expect(409);
    await academics.TimetableSlot.updateOne({ _id: extra._id }, { $set: { extraDate: '2024-01-01', weekday: 1 } });
    await administrator.patch(rolePath(teacher.id)).send({ role: 'staff' }).expect(200);
    await administrator.patch(`${schedule}/${slot.id}/retirement`).send({ inactiveFrom: null }).expect(409);
    expect(await academics.TimetableSlot.findById(slot.id).lean()).toMatchObject({ teacherId: teacher._id, inactiveFrom: today });
    expect(await academics.TimetableSlot.findById(extra.id).lean()).toMatchObject({ teacherId: teacher._id, extraDate: '2024-01-01' });
  });

  it('preserves a past term while preventing it from scheduling new classes for a former teacher', async () => {
    const administrator = await signIn('test.admin', true);
    const teacher = await staffAccount('role.past.term', 'teacher');
    const termDates = { name: 'Past role test', startsOn: '2022-01-01', endsOn: '2022-12-31' };
    const term = await academics.Term.create({ instituteId, ...termDates });
    const [batch, subject] = await Promise.all([
      academics.Batch.create({ instituteId, course: 'Past role test', year: 1, semester: 1, section: 'A' }),
      academics.Subject.create({ instituteId, name: 'Past role test', code: 'ROLES02', type: 'core' }),
    ]);
    const schedule = '/api/academics/slots';
    const { body: slot } = await administrator.post(schedule).send({
      termId: term.id, batchId: batch.id, subjectId: subject.id, teacherId: teacher.id,
      weekday: 1, startTime: '09:00', endTime: '10:00',
    }).expect(201);
    await administrator.patch(rolePath(teacher.id)).send({ role: 'staff' }).expect(200);
    const blocked = await administrator.patch(`/api/academics/terms/${term.id}`)
      .send({ ...termDates, endsOn: '2099-12-31' }).expect(409);
    expect(blocked.body.error.code).toBe('ACTIVE_TEACHER_REQUIRED');
    await administrator.patch(`${schedule}/${slot.id}/retirement`).send({ inactiveFrom: '2022-12-31' }).expect(200);
    await administrator.patch(`/api/academics/terms/${term.id}`).send({ ...termDates, endsOn: '2099-12-31' }).expect(200);
  });

  it('serializes assigning a teacher to a class with demotion of the same teacher', async () => {
    const administrator = await signIn('test.admin', true);
    const term = await academics.Term.create({ instituteId, name: 'Role assignment race', startsOn: '2024-01-01', endsOn: '2099-12-31' });
    const [batch, subject] = await Promise.all([
      academics.Batch.create({ instituteId, course: 'Role assignment race', year: 1, semester: 1, section: 'A' }),
      academics.Subject.create({ instituteId, name: 'Role assignment race', code: 'ROLE03', type: 'core' }),
    ]);
    for (const index of [0, 1, 2]) {
      const teacher = await staffAccount(`role.assignment.race.${index}`, 'teacher');
      const [assign, demote] = await Promise.all([
        administrator.post('/api/academics/slots').send({
          termId: term.id, batchId: batch.id, subjectId: subject.id, teacherId: teacher.id,
          weekday: index + 1, startTime: '09:00', endTime: '10:00',
        }),
        administrator.patch(rolePath(teacher.id)).send({ role: 'staff' }),
      ]);
      expect([assign.status, demote.status]).toEqual(assign.status === 201 ? [201, 409] : [404, 200]);
    }
  });

  it('blocks policy-ineligible or unusable sign-in methods during a role change', async () => {
    const administrator = await signIn('test.admin', true);
    const policy = (await models.Institute.findById(instituteId).orFail()).settings;
    await models.Institute.updateOne({ _id: instituteId }, {
      $set: { 'settings.personalEmailRoles': ['student', 'staff'], 'settings.allowedEmailDomains': ['college.edu'] },
    });
    try {
      for (const [suffix, extra] of [
        ['personal', { email: 'alias@college.edu', institutional: false }],
        ['legacy', { email: 'legacy@college.edu' }],
      ] as const) {
        const target = await staffAccount(`role.${suffix}`, 'staff');
        // The personal account's verified custom address matches the domain, but has no Workspace proof.
        await models.User.collection.updateOne({ _id: target._id }, { $set: {
          authProviders: [{ provider: 'google', subject: suffix, linkedAt: new Date(), ...extra }],
        } });
        const response = await administrator.patch(rolePath(target.id)).send({ role: 'admin' }).expect(409);
        expect(response.body.error.code).toBe('ROLE_SIGN_IN_POLICY');
        expect(await models.User.exists({ _id: target._id, role: 'staff' })).toBeTruthy();
      }
      const unavailable = await models.User.create({ instituteId, role: 'staff', username: 'role.unavailable', displayName: 'No sign-in',
        authProviders: [{ provider: 'microsoft', subject: 'linked-work-account', tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }] });
      const blocked = await administrator.patch(rolePath(unavailable.id)).send({ role: 'teacher' }).expect(409);
      expect(blocked.body.error.code).toBe('LAST_SIGN_IN_METHOD');
      const institutional = await models.User.create({ instituteId, role: 'staff', username: 'role.institutional', displayName: 'Workspace user' });
      await models.User.collection.updateOne({ _id: institutional._id }, { $set: {
        authProviders: [{ provider: 'google', subject: 'workspace', email: 'workspace@college.edu', institutional: true, linkedAt: new Date() }],
      } });
      await administrator.patch(rolePath(institutional.id)).send({ role: 'admin' }).expect(200);
    } finally {
      await models.Institute.updateOne({ _id: instituteId }, { $set: { settings: policy } });
    }
  });

  it('allows only one of two simultaneous administrators to demote the other', async () => {
    const first = await staffAccount('race.first.admin', 'admin');
    const second = await staffAccount('race.second.admin', 'admin');
    const firstSession = await signIn(first.username, true);
    const secondSession = await signIn(second.username, true);
    const responses = await Promise.all([
      firstSession.patch(rolePath(second.id)).send({ role: 'staff' }),
      secondSession.patch(rolePath(first.id)).send({ role: 'staff' }),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 401]);
    expect(await models.User.countDocuments({ _id: { $in: [first.id, second.id] }, role: 'admin' })).toBe(1);
  });

  it('binds a hashed invite and atomically redeems it once, with rollback and expiry', async () => {
    const recipient = await user('first.student');
    const { body } = await admin.post(invitesPath).send({ userId: recipient.id, provider: 'google', delivery: 'print' }).expect(201);
    const url = new URL(body.delivery.url);
    expect(url.search).toBe('');
    expect(url.hash).toBe(`#invite=${body.delivery.code}`);
    expect(url.pathname).toBe('/school/');
    const tokenHash = digestToken(body.delivery.code);
    const row = await invites.findById(body.invite.id).select('+tokenHash').lean();
    expect(row?.tokenHash).toBe(tokenHash);
    const input = { instituteId, tokenHash, provider: 'google' as const };
    const consume = (claims: Partial<Omit<Parameters<typeof consumeIdentityInvite>[1], 'session'>> = {}) => connection.transaction((session) =>
      consumeIdentityInvite(invites, { ...input, ...claims, session }));
    expect(await consume({ instituteId: otherInstituteId })).toBeNull();
    expect(await consume({ provider: 'microsoft' })).toBeNull();
    expect(await consume({ now: row?.expiresAt })).toBeNull();
    await expect(connection.transaction(async (session) => {
      expect(await consumeIdentityInvite(invites, { ...input, session })).toBeTruthy();
      throw new Error('Link failed');
    })).rejects.toThrow('Link failed');
    const attempts = await Promise.all([consume(), consume()]);
    expect(attempts.filter(Boolean)).toEqual([{ userId: recipient._id, email: recipient.email }]);
  });

  it('preserves an issued invite after a failed delivery, reissues it, and restricts tenant and admin access', async () => {
    const recipient = await user('reissue.student');
    const outsider = await user('other.student', otherInstituteId);
    const send = (userId: string, delivery = 'email') => admin.post(invitesPath).send({ userId, provider: 'google', delivery });
    await send(outsider.id).expect(404);
    await request(app).get(invitesPath).expect(401);
    const teacher = request.agent(app);
    await teacher.post('/api/auth/login').send({ identifier: 'test.teacher', password, portal: 'staff' }).expect(200);
    await teacher.get(invitesPath).expect(403);
    const { body: first } = await send(recipient.id).expect(201);
    expect(first.delivery).toMatchObject({ channel: 'email', status: 'failed' });
    expect(first.delivery).not.toHaveProperty('code');
    await send(recipient.id).expect(409);
    const { body: replacement } = await admin.post(`${invitesPath}/${first.invite.id}/reissue`)
      .send({ delivery: 'print', provider: 'any' }).expect(201);
    expect(replacement.invite.id).not.toBe(first.invite.id);
    const { body: list } = await admin.get(invitesPath).expect(200);
    expect(list.invites).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.invite.id, status: 'revoked' }),
      expect.objectContaining({ id: replacement.invite.id, provider: 'any', status: 'pending' }),
    ]));
    await admin.post(`${invitesPath}/${replacement.invite.id}/revoke`).send({}).expect(200);
    expect(await connection.transaction((session) => consumeIdentityInvite(invites, {
      instituteId, tokenHash: digestToken(replacement.delivery.code), provider: 'google', session,
    }))).toBeNull();
  });

  it('returns each bulk invite result in input order and keeps other institutes out of search', async () => {
    const recipient = await user('bulk.student');
    const second = await user('bulk.second');
    const outsider = await user('bulk.outside', otherInstituteId);
    const row = { provider: 'google', delivery: 'print' };
    const { body } = await admin.post(`${invitesPath}/bulk`).send({ invites: [
      { ...row, userId: outsider.id }, { ...row, userId: recipient.id }, { ...row, userId: recipient.id },
      { ...row, userId: second.id, delivery: 'sms' }, null,
    ] }).expect(200);
    expect(body.results).toMatchObject([
      { index: 0, status: 'failed', error: { code: 'NOT_FOUND' } },
      { index: 1, status: 'issued', invite: { userId: recipient.id }, delivery: { status: 'ready' } },
      { index: 2, status: 'failed', error: { code: 'CONFLICT' } },
      { index: 3, status: 'failed', error: { code: 'PHONE_REQUIRED' } },
      { index: 4, status: 'failed', error: { code: 'VALIDATION_ERROR' } },
    ]);
    const { body: page } = await admin.get(`${adminPath}/users`).query({ search: 'bulk', limit: 1 }).expect(200);
    expect(page).toMatchObject({ total: 2, page: 1, limit: 1, items: [{ id: second.id }] });
  });

  it('imports quoted CSV rows independently and forces a temporary password change', async () => {
    const { body } = await admin.post(registration).send({ credentials: 'temporary_password', csv:
      '\uFEFFusername,displayName,email,admissionNumber\r\nnew.student,"Student, One",NEW@example.test,100\r\n' +
      'new.student,Duplicate,other@example.test,101\r\nBAD NAME,Invalid,bad@example.test,102\r\nsecond.student,Student Two,,\r\n',
    }).expect(200);
    expect(body.results).toMatchObject([
      { row: 2, status: 'registered' }, { row: 3, status: 'failed', error: { code: 'CONFLICT' } },
      { row: 4, status: 'failed', error: { code: 'VALIDATION_ERROR' } }, { row: 5, status: 'registered' },
    ]);
    const account = await models.User.findOne({ instituteId, username: 'new.student' }).select('+passwordHash').lean();
    expect(account).toMatchObject({ email: 'new@example.test', role: 'student', mustChangePassword: true });
    expect(await verifyPassword(account!.passwordHash!, body.results[0].temporaryPassword)).toBe(true);
    const student = request.agent(app);
    const signedIn = await student.post('/api/auth/login')
      .send({ identifier: 'new.student', password: body.results[0].temporaryPassword, portal: 'student' }).expect(200);
    expect(signedIn.body.user.mustChangePassword).toBe(true);
    expect(await connection.collection('student_profiles').findOne({ instituteId, userId: account!._id })).toMatchObject({ admissionNo: '100' });
    const reset = await admin.post(`${adminPath}/users/${account!._id}/reset-password`).send({}).expect(200);
    await student.get('/api/auth/me').expect(401);
    await student.post('/api/auth/login').send({ identifier: 'new.student', password: body.results[0].temporaryPassword }).expect(401);
    const next = await student.post('/api/auth/login').send({ identifier: 'new.student', password: reset.body.temporaryPassword }).expect(200);
    expect(next.body.user.mustChangePassword).toBe(true);
  });

  it('returns committed credentials when an unexpected write failure interrupts a CSV import', async () => {
    const db = connection.db!;
    await db.command({ collMod: 'identity_invites', validator: { username: { $ne: 'partial.failed' } } });
    try {
      const { body } = await admin.post(registration).send({ credentials: 'invite', delivery: 'print', csv:
        'username,displayName\npartial.first,First\npartial.failed,Failed\npartial.skipped,Skipped',
      }).expect(200);
      expect(body.results).toMatchObject([
        { row: 2, status: 'registered', delivery: { status: 'ready', code: expect.any(String) } },
        { row: 3, status: 'failed', error: { code: 'PROVISIONING_UNCONFIRMED' } },
        { row: 4, status: 'failed', error: { code: 'NOT_PROCESSED' } },
      ]);
      const users = await models.User.find({ instituteId, username: /^partial\./ }).lean();
      expect(users.map(({ username }) => username)).toEqual(['partial.first']);
      expect(await invites.findOne({ instituteId, username: 'partial.first' }).select('+tokenHash').lean())
        .toMatchObject({ status: 'pending', tokenHash: digestToken(body.results[0].delivery.code) });
    } finally {
      await db.command({ collMod: 'identity_invites', validator: {} });
    }
  });

  it('creates an invite-only account and revokes the invite when the sign-in address changes', async () => {
    const { body } = await admin.post(registration).send({ credentials: 'invite', provider: 'google', delivery: 'print', csv:
      'username,displayName,email\ninvited.student,Invited Student,invited@example.test',
    }).expect(200);
    const [row] = body.results;
    expect(row).toMatchObject({ status: 'registered', delivery: { status: 'ready' } });
    const account = await models.User.findOne({ instituteId, username: 'invited.student' }).select('+passwordHash').lean();
    expect(account).toMatchObject({ mustChangePassword: false });
    expect(account).not.toHaveProperty('passwordHash');
    await admin.patch(`${adminPath}/users/${row.userId}/email`).send({ email: 'changed@example.test' }).expect(200);
    expect(await invites.findById(row.invite.id).lean()).toMatchObject({ status: 'revoked' });
  });

  it('issues provider-neutral print and SMS invites without a local email address', async () => {
    const { body } = await admin.post(registration).send({ credentials: 'invite', delivery: 'print', csv:
      'username,displayName\nnoemail.student,No Email Student',
    }).expect(200);
    const [row] = body.results;
    expect(row).toMatchObject({ status: 'registered', invite: { channel: 'print', provider: 'any' } });
    expect(row.invite).not.toHaveProperty('email');
    expect(await invites.findById(row.invite.id).lean()).toMatchObject({ channel: 'print', createdBy: expect.any(Types.ObjectId) });
    await admin.post(invitesPath).send({ userId: row.userId, provider: 'google', delivery: 'email' }).expect(400);
    expect(await connection.transaction((session) => consumeIdentityInvite(invites, {
      instituteId, tokenHash: digestToken(row.delivery.code), provider: 'microsoft', session,
    }))).toEqual({ userId: new Types.ObjectId(row.userId) });

    const phone = '+919876543210';
    const { body: sms } = await admin.post(invitesPath).send({ userId: row.userId, delivery: 'sms', phone }).expect(201);
    expect(sms.invite).toMatchObject({ provider: 'any', channel: 'sms' });
    expect(sms.invite).not.toHaveProperty('email');
    expect(sms.delivery).toEqual({ channel: 'sms', status: 'sent' });
    expect(sendSms).toHaveBeenCalledExactlyOnceWith({
      to: phone, url: expect.stringMatching(/^https:\/\/student\.test\/school\/#invite=.+$/), expiresAt: expect.any(Date),
    });
  });
});
