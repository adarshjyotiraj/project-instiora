import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createConnection, Types, type Connection } from 'mongoose';
import { MemoryStore } from 'express-rate-limit';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAcademicModels } from '../academics/models.js';
import { createApp } from '../app.js';
import { hashPassword } from '../auth/crypto.js';
import { createAuthRouter } from '../auth/router.js';
import { parseEnv } from '../env.js';
import { createAuthModels } from '../models/auth.js';
import { createLogger } from '../observability.js';
import { listDueFeeInstallments } from './due-installments.js';
import { createFeeModels } from './models.js';
import { createFeesRouter, type FeesDependencies } from './router.js';

const root = '/api/v1/fees';
const instituteId = new Types.ObjectId();
const otherInstituteId = new Types.ObjectId();
const studentId = new Types.ObjectId();
const peerId = new Types.ObjectId();
const termId = new Types.ObjectId();
const otherTermId = new Types.ObjectId();
const password = 'temporary-password-for-fees';
const config = parseEnv({
  NODE_ENV: 'test', MONGODB_URI: 'mongodb://localhost/erp', REDIS_URL: 'redis://localhost:6379',
  TENANT_INSTITUTE_ID: instituteId.toString(), JWT_SECRET: '8a'.repeat(32), COOKIE_SECURE: 'false',
  WEB_ORIGINS: 'http://localhost:5173', STUDENT_WEB_URL: 'http://localhost:5173',
  STAFF_WEB_URL: 'http://localhost:5173/staff/', LOG_LEVEL: 'silent',
});

const demand = {
  studentId: studentId.toString(), termId: termId.toString(), title: 'Tuition fee',
  installments: [{ dueOn: '2025-02-15', amount: 80000 }, { dueOn: '2025-03-15', amount: 20000 }],
};

describe('fee ledger', () => {
  let replica: MongoMemoryReplSet;
  let connection: Connection;
  let deps: FeesDependencies;
  let app: ReturnType<typeof createApp>;
  const stores: MemoryStore[] = [];

  beforeAll(async () => {
    replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    connection = await createConnection(replica.getUri()).asPromise();
    const models = createAuthModels(connection);
    const academics = createAcademicModels(connection);
    const fees = createFeeModels(connection);
    deps = { models, academics, fees, instituteId, jwtSecret: config.JWT_SECRET, timeZone: 'Asia/Kolkata' };
    await Promise.all([models.initialize(), academics.initialize(), fees.initialize()]);
    await models.Institute.create({ _id: instituteId, instituteId, name: 'Fee Institute' });
    const passwordHash = await hashPassword(password);
    await models.User.create([
      { username: 'fee.admin', displayName: 'Fee Admin', role: 'admin' },
      { username: 'fee.teacher', displayName: 'Fee Teacher', role: 'teacher' },
      { _id: studentId, username: 'fee.student', displayName: 'आशा José', role: 'student' },
      { _id: peerId, username: 'fee.peer', displayName: 'Fee Peer', role: 'student' },
      { username: 'cross.tenant', displayName: 'Cross Tenant', role: 'student', instituteId: otherInstituteId },
    ].map((user) => ({ instituteId, mustChangePassword: false, passwordHash, ...user })));
    await academics.Term.create([
      { _id: termId, instituteId, name: 'Spring term', startsOn: '2025-01-01', endsOn: '2025-04-30' },
      { _id: otherTermId, instituteId: otherInstituteId, name: 'Other term', startsOn: '2025-01-01', endsOn: '2025-04-30' },
    ]);
    app = createApp({
      config, logger: createLogger(config), checkReadiness: async () => true,
      createRateLimitStore: () => { const store = new MemoryStore(); stores.push(store); return store; },
      auth: await createAuthRouter({ ...deps, secureCookies: false, sendPasswordReset: async () => {} }),
      fees: createFeesRouter(deps),
    });
  }, 180_000);

  beforeEach(async () => {
    stores.forEach((store) => store.resetAll());
    await Promise.all([
      deps.fees.Demand.deleteMany({}), deps.fees.Payment.deleteMany({}), deps.fees.Receipt.deleteMany({}),
      deps.fees.ReceiptCounter.deleteMany({}), deps.fees.Structure.deleteMany({}),
      deps.models.Institute.collection.updateOne({ _id: instituteId }, { $unset: { paymentInstructions: '' } }),
      deps.academics.AttendanceRecord.deleteMany({}),
      deps.models.AuditLog.deleteMany({}), deps.models.User.updateOne({ _id: peerId }, { active: true }),
    ]);
  });

  afterAll(async () => {
    await connection?.close();
    await replica?.stop();
  });

  async function signIn(identifier: string) {
    const client = request.agent(app);
    await client.post('/api/auth/login').send({ identifier, password }).expect(200);
    return client;
  }

  function recordPayment(client: Awaited<ReturnType<typeof signIn>>, id: string, payment: object) {
    return client.post(`${root}/admin/demands/${id}/payments`).send(payment);
  }

  it('scopes demands and ledger pages by tenant and student', async () => {
    await request(app).get(root + '/student').expect(401);
    const [admin, student, peer, teacher] = await Promise.all([
      signIn('fee.admin'), signIn('fee.student'), signIn('fee.peer'), signIn('fee.teacher'),
    ]);
    await teacher.get(root + '/student').expect(403);
    await student.post(root + '/admin/demands').send(demand).expect(403);
    await admin.post(root + '/admin/demands').send({ ...demand, termId: otherTermId.toString() }).expect(404);
    const outside = await deps.models.User.findOne({ instituteId: otherInstituteId }).orFail();
    await admin.post(root + '/admin/demands').send({ ...demand, studentId: outside.id }).expect(404);
    const { body: first } = await admin.post(root + '/admin/demands').send(demand).expect(201);
    const { body: second } = await admin.post(root + '/admin/demands').send({ ...demand, title: 'Lab fee' }).expect(201);
    await admin.post(root + '/admin/demands').send({ ...demand, studentId: peerId.toString() }).expect(201);
    await student.get(root + '/student').query({ studentId: peerId.toString() }).expect(400);
    const { body: page } = await student.get(root + '/student').query({ limit: 1 }).expect(200);
    expect(page).toMatchObject({ currency: 'INR', totals: { amount: 200000, paid: 0, pending: 200000 },
      demands: { items: [{ id: second.id, studentId: studentId.toString() }], total: 2, page: 1, limit: 1 } });
    const { body: other } = await peer.get(root + '/student').expect(200);
    expect(other.demands.items).toHaveLength(1);
    const { body: filtered } = await admin.get(root + '/admin/demands')
      .query({ page: 2, limit: 1, studentId: studentId.toString(), termId: termId.toString() }).expect(200);
    expect(filtered).toMatchObject({ total: 2, items: [{ id: first.id }] });
  });

  it('scopes fee structures and preserves the submitted demand when its structure changes', async () => {
    const [admin, teacher] = await Promise.all([signIn('fee.admin'), signIn('fee.teacher')]);
    const url = root + '/admin/structures';
    const proposal = { title: 'Tuition proposal', installments: demand.installments };
    await teacher.get(url).expect(403);
    await admin.post(url).send({ ...proposal, installments: [] }).expect(400);
    const { body: structure } = await admin.post(url).send(proposal).expect(201);
    expect(structure).toEqual({ ...proposal, id: expect.any(String), amount: 100000, createdAt: expect.any(String) });
    const outsideId = new Types.ObjectId();
    await deps.fees.Structure.create({
      _id: outsideId, instituteId: otherInstituteId, ...proposal, createdAt: new Date(),
    });
    await admin.patch(`${url}/${outsideId}`).send({ title: 'Outside update' }).expect(404);
    await admin.post(root + '/admin/demands').send({ ...demand, structureId: outsideId.toString() }).expect(404);
    const { body: page } = await admin.get(url).query({ limit: 1 }).expect(200);
    expect(page).toEqual({ items: [structure], total: 1, page: 1, limit: 1 });
    const submitted = { ...demand, structureId: structure.id, installments: [{ dueOn: '2025-03-01', amount: 30000 }] };
    const { body: issued } = await admin.post(root + '/admin/demands').send(submitted).expect(201);
    expect(issued).toMatchObject({ ...submitted, amount: 30000, pending: 30000 });
    const update = { title: 'Updated proposal', installments: [{ dueOn: '2025-04-01', amount: 50000 }] };
    await admin.patch(`${url}/${structure.id}`).send({}).expect(400);
    const { body: updated } = await admin.patch(`${url}/${structure.id}`).send(update).expect(200);
    expect(updated).toEqual({ ...structure, ...update, amount: 50000 });
    const { body: detail } = await admin.get(`${root}/admin/demands/${issued.id}`).expect(200);
    expect(detail.demand).toEqual(issued);
    const audits = await deps.models.AuditLog.find({ instituteId, entityId: structure.id }).distinct('event');
    expect(audits.sort()).toEqual(['fee_structure_created', 'fee_structure_updated']);
  });

  it('records an idempotent payment, limits receipt access, and reverses without changing the receipt', async () => {
    const [admin, student, peer, teacher] = await Promise.all([
      signIn('fee.admin'), signIn('fee.student'), signIn('fee.peer'), signIn('fee.teacher'),
    ]);
    const { body: created } = await admin.post(root + '/admin/demands').send(demand).expect(201);
    const { body: edited } = await admin.patch(`${root}/admin/demands/${created.id}`).send({ title: 'Updated tuition' }).expect(200);
    const payment = { installmentId: edited.installments[0].id, amount: 40000, paidOn: '2025-02-02',
      method: 'bank_transfer', reference: '=HYPERLINK("example")', idempotencyKey: 'payment-1' };
    const { body: paid } = await recordPayment(admin, created.id, payment).expect(201);
    expect(paid.receipt.number).toBe(1);
    expect((await recordPayment(admin, created.id, payment).expect(200)).body).toEqual(paid);
    await recordPayment(admin, created.id, { ...payment, amount: 39999 }).expect(409);
    await recordPayment(admin, created.id, { ...payment, amount: 40001, idempotencyKey: 'payment-2' }).expect(409);

    const pdf = `${root}/receipts/${paid.receipt.id}/pdf`;
    await request(app).get(pdf).expect(401);
    await peer.get(pdf).expect(404);
    await teacher.get(pdf).expect(403);
    const issued = await student.get(pdf).buffer(true).expect(200).expect('Content-Type', /application\/pdf/);
    expect((issued.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect(issued.headers['content-disposition']).toContain('attachment');

    const reverse = `${root}/admin/payments/${paid.id}/reverse`;
    const { body: reversal } = await admin.post(reverse).send({ reason: 'Duplicate entry' }).expect(201);
    expect(reversal).toMatchObject({ reversalOf: paid.id, amount: payment.amount, receipt: { number: 2 } });
    expect((await admin.post(reverse).send({ reason: 'Duplicate entry' }).expect(200)).body).toEqual(reversal);
    await admin.post(reverse).send({ reason: 'Other explanation' }).expect(409);
    await admin.post(`${root}/admin/payments/${reversal.id}/reverse`).send({ reason: 'Undo reversal' }).expect(409);
    await admin.patch(`${root}/admin/demands/${created.id}`).send({ title: 'Another title' }).expect(409);
    const retrieved = await admin.get(pdf).buffer(true).expect(200);
    expect(retrieved.body).toEqual(issued.body);
    const { body: ledger } = await admin.get(`${root}/admin/demands/${created.id}`).query({ page: 2, limit: 1 }).expect(200);
    expect(ledger).toMatchObject({ demand: { amount: 100000, paid: 0, pending: 100000 },
      payments: { total: 2, items: [{ id: paid.id, reversedAt: reversal.receivedAt }] } });
    expect(await deps.models.AuditLog.countDocuments({ instituteId, event: 'fee_payment_recorded' })).toBe(1);
    expect(await deps.models.AuditLog.countDocuments({ instituteId, event: 'fee_payment_reversed' })).toBe(1);
    const csv = await admin.get(root + '/admin/reports/payments.csv').expect(200).expect('Content-Type', /text\/csv/);
    expect(csv.text).toContain(`'=HYPERLINK(""example"")`);
  });

  it('serializes competing payments and concurrent retries without consuming extra receipt numbers', async () => {
    const admin = await signIn('fee.admin');
    const { body: created } = await admin.post(root + '/admin/demands').send(demand).expect(201);
    const { body: second } = await admin.post(root + '/admin/demands').send(demand).expect(201);
    const payload = { installmentId: created.installments[0].id, amount: 60000, paidOn: '2025-02-02', method: 'cash' };
    const results = await Promise.all([
      recordPayment(admin, created.id, { ...payload, idempotencyKey: 'a' }),
      recordPayment(admin, created.id, { ...payload, idempotencyKey: 'b' }),
      recordPayment(admin, second.id, { ...payload, installmentId: second.installments[0].id, idempotencyKey: 'c' }),
      recordPayment(admin, second.id, { ...payload, installmentId: second.installments[0].id, idempotencyKey: 'c' }),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 201, 201, 409]);
    expect(results.filter(({ status }) => status === 201).map(({ body }) => body.receipt.number).sort()).toEqual([1, 2]);
    expect(results[2].body).toEqual(results[3].body);
    const { body: detail } = await admin.get(`${root}/admin/demands/${created.id}`).expect(200);
    expect(detail.demand).toMatchObject({ paid: 60000, pending: 40000 });
    expect(detail.demand.installments[0]).toMatchObject({ paid: 60000, pending: 20000 });
  });

  it('combines measured regular attendance and fee balances and returns due installments in stable pages', async () => {
    const admin = await signIn('fee.admin');
    const student = await signIn('fee.student');
    expect((await admin.get(root + '/admin/instructions').expect(200)).body).toEqual({ text: '' });
    await admin.put(root + '/admin/instructions').send({ text: 'Pay at the office.' }).expect(200);
    expect((await student.get(root + '/student').expect(200)).body.instructions).toEqual({ text: 'Pay at the office.' });
    expect((await deps.models.Institute.findById(instituteId).orFail().lean()).paymentInstructions).toBe('Pay at the office.');
    expect(await deps.models.AuditLog.countDocuments({ instituteId, event: 'fee_instructions_updated', entityId: instituteId })).toBe(1);
    await admin.post(root + '/admin/demands').send(demand).expect(201);
    await admin.post(root + '/admin/demands').send({ ...demand, studentId: peerId.toString() }).expect(201);
    const attendance = { instituteId, termId, batchId: new Types.ObjectId(), subjectId: new Types.ObjectId(), date: '2025-01-15' };
    await deps.academics.AttendanceRecord.create([
      { ...attendance, studentId, slotId: new Types.ObjectId(), status: 'Absent', isExtra: false },
      { ...attendance, studentId, slotId: new Types.ObjectId(), status: 'Present', isExtra: true },
      { ...attendance, studentId: peerId, slotId: new Types.ObjectId(), status: 'Absent', isExtra: true },
    ]);
    const { body } = await admin.get(root + '/admin/dashboard').query({ termId: termId.toString() }).expect(200);
    expect(body).toMatchObject({ termId: termId.toString(), totals: { amount: 200000, paid: 0, pending: 200000 },
      atRisk: { total: 1, items: [{ studentId: studentId.toString(), percentage: 0, pending: 100000 }] } });
    await deps.models.User.updateOne({ _id: peerId }, { active: false });
    const query = { from: '2025-01-01', through: '2025-03-31', limit: 1 };
    const page = await listDueFeeInstallments(deps, query);
    expect(page.items).toMatchObject([{ studentId: studentId.toString(), dueOn: '2025-02-15', title: 'Tuition fee' }]);
    expect(page.nextCursor).toBeTruthy();
    const second = await listDueFeeInstallments(deps, { ...query, cursor: page.nextCursor });
    expect(second.items).toMatchObject([{ studentId: studentId.toString(), dueOn: '2025-03-15', title: 'Tuition fee' }]);
    expect(second.nextCursor).toBeUndefined();
  });
});
