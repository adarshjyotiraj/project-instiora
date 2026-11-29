import { Router } from 'express';
import { MemoryStore } from 'express-rate-limit';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createConnection, Types, type Connection } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { hashPassword } from '../auth/crypto.js';
import { createAuthRouter, createRequireAuth, requireExpectedActor } from '../auth/router.js';
import { parseEnv } from '../env.js';
import { createAuthModels } from '../models/auth.js';
import { createLogger } from '../observability.js';
import { createTransportModels } from './models.js';
import { createTransportRouter } from './router.js';

const instituteId = new Types.ObjectId();
const foreignInstituteId = new Types.ObjectId();
const studentId = new Types.ObjectId();
const otherStudentId = new Types.ObjectId();
const foreignStudentId = new Types.ObjectId();
const foreignVehicleId = new Types.ObjectId();
const foreignRouteId = new Types.ObjectId();
const foreignStopId = new Types.ObjectId();
const base = '/api/v1/campus/transport';
const password = 'transport-test-account-password';
const origin = 'http://localhost:5173';
const config = parseEnv({
  NODE_ENV: 'test', MONGODB_URI: 'mongodb://localhost/erp', REDIS_URL: 'redis://localhost:6379',
  TENANT_INSTITUTE_ID: instituteId.toString(), JWT_SECRET: 'd6'.repeat(32), COOKIE_SECURE: 'false',
  WEB_ORIGINS: origin, STUDENT_WEB_URL: origin, STAFF_WEB_URL: `${origin}/staff/`, LOG_LEVEL: 'silent',
});

let replica: MongoMemoryReplSet;
let connection: Connection;
let app: ReturnType<typeof createApp>;
let moduleEnabled = true;

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  connection = await createConnection(replica.getUri(), { serverSelectionTimeoutMS: 10_000 }).asPromise();
  const models = createAuthModels(connection);
  const transport = createTransportModels(connection);
  await Promise.all([models.initialize(), transport.initialize()]);
  await models.Institute.create([
    { _id: instituteId, instituteId, name: 'Main Institute' },
    { _id: foreignInstituteId, instituteId: foreignInstituteId, name: 'Other Institute' },
  ]);
  const passwordHash = await hashPassword(password);
  await models.User.create([
    { username: 'transport.admin', displayName: 'Administrator', role: 'admin' },
    { username: 'transport.staff', displayName: 'Transport Coordinator', role: 'staff' },
    { username: 'transport.teacher', displayName: 'Teacher', role: 'teacher' },
    { _id: studentId, username: 'transport.student', displayName: 'Active Student', role: 'student' },
    { _id: otherStudentId, username: 'transport.student2', displayName: 'Inactive Student', role: 'student' },
    { _id: foreignStudentId, username: 'transport.foreign', displayName: 'Foreign Student', role: 'student', instituteId: foreignInstituteId },
  ].map((account) => ({ instituteId, passwordHash, mustChangePassword: false, ...account })));
  await transport.Vehicle.create({ _id: foreignVehicleId, instituteId: foreignInstituteId, label: 'Foreign Bus', registrationNo: 'MH-04 AA 2402' });
  await transport.Route.create({ _id: foreignRouteId, instituteId: foreignInstituteId, name: 'Foreign Route', code: 'NORTH', vehicleId: foreignVehicleId });
  await transport.RouteStop.create({ _id: foreignStopId, instituteId: foreignInstituteId, routeId: foreignRouteId, name: 'Foreign Stop', position: 1, pickupTime: '07:45' });
  const deps = { instituteId, jwtSecret: config.JWT_SECRET, models };
  const campus = Router();
  campus.use(createRequireAuth(deps), requireExpectedActor);
  campus.use('/transport', createTransportRouter({
    ...deps, transport,
    moduleEnabled: async () => moduleEnabled,
    studentServiceActive: async (id) => id.equals(studentId),
  }));
  app = createApp({
    config, campus, logger: createLogger(config), checkReadiness: async () => true,
    createRateLimitStore: () => new MemoryStore(),
    auth: await createAuthRouter({ ...deps, secureCookies: false, sendPasswordReset: async () => {} }),
  });
}, 180_000);

afterAll(async () => {
  await connection?.close();
  await replica?.stop();
});

async function signIn(identifier: string) {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ identifier: `transport.${identifier}`, password }).expect(200);
  return agent;
}

it('lists and validates tenant-scoped vehicles, routes and stops for staff and admins', async () => {
  const staff = await signIn('staff');
  const admin = await signIn('admin');
  const { body: vehicle } = await staff.post(`${base}/vehicles`).send({ label: 'Blue Bus', registrationNo: 'mh-04 aa 2402' }).expect(201);
  expect(vehicle).toMatchObject({ label: 'Blue Bus', registrationNo: 'MH-04 AA 2402', active: true });
  await admin.post(`${base}/vehicles`).send({ label: 'Duplicate', registrationNo: 'MH-04 AA 2402' }).expect(409);
  await staff.patch(`${base}/vehicles/${foreignVehicleId}`).send({ label: 'Cross-tenant edit' }).expect(404);
  expect((await admin.patch(`${base}/vehicles/${vehicle.id}`).send({ label: 'Blue Shuttle' }).expect(200)).body)
    .toMatchObject({ id: vehicle.id, label: 'Blue Shuttle' });
  await staff.post(`${base}/routes`).send({ code: 'north', name: 'North Route', vehicleId: foreignVehicleId }).expect(404);
  const { body: route } = await staff.post(`${base}/routes`).send({ code: 'north', name: 'North Route', vehicleId: vehicle.id }).expect(201);
  expect((await staff.patch(`${base}/routes/${route.id}`).send({ name: 'North Campus Route' }).expect(200)).body)
    .toMatchObject({ id: route.id, name: 'North Campus Route' });
  await staff.post(`${base}/routes/${route.id}/stops`).send({ name: 'Invalid', position: 1, pickupTime: '25:10' }).expect(400);
  await staff.post(`${base}/routes/${foreignRouteId}/stops`).send({ name: 'Cross-tenant', position: 1, pickupTime: '07:10' }).expect(404);
  await staff.post(`${base}/routes/${route.id}/stops`).send({ name: 'Second', position: 2, pickupTime: '07:30' }).expect(201);
  const { body: stop } = await staff.post(`${base}/routes/${route.id}/stops`)
    .send({ name: 'First', position: 1, pickupTime: '07:10', location: 'South gate' }).expect(201);
  const { body: updatedStop } = await staff.patch(`${base}/routes/${route.id}/stops/${stop.id}`)
    .send({ pickupTime: '07:12', location: null }).expect(200);
  expect(updatedStop).toMatchObject({ id: stop.id, pickupTime: '07:12' });
  expect(updatedStop).not.toHaveProperty('location');
  await staff.post(`${base}/routes/${route.id}/stops`).send({ name: 'Duplicate', position: 1, pickupTime: '08:05' }).expect(409);
  await staff.patch(`${base}/routes/${route.id}/stops/${foreignStopId}`).send({ name: 'Cross-tenant edit' }).expect(404);
  const { body: stops } = await admin.get(`${base}/routes/${route.id}/stops?limit=1`).expect(200);
  expect(stops).toMatchObject({ page: 1, limit: 1, total: 2, items: [{ id: stop.id, name: 'First' }] });
  const { body: vehicles } = await admin.get(`${base}/vehicles?limit=1`).expect(200);
  expect(vehicles).toMatchObject({ page: 1, limit: 1, total: 1, items: [{ id: vehicle.id }] });
});

it('returns only the active student’s own assigned stop and guards staff writes', async () => {
  const staff = await signIn('staff');
  const teacher = await signIn('teacher');
  const student = await signIn('student');
  const inactive = await signIn('student2');
  const { body: initial } = await student.get(`${base}/me`).expect(200);
  expect(initial).toEqual({ status: 'unassigned' });
  await request(app).get(`${base}/me`).expect(401);
  await teacher.get(`${base}/vehicles`).expect(403);
  await student.get(`${base}/students`).expect(403);
  await staff.get(`${base}/me`).expect(403);

  const { body: vehicle } = await staff.post(`${base}/vehicles`).send({ label: 'Cedar Vehicle', registrationNo: 'MH-10 ZZ 2333' }).expect(201);
  const { body: route } = await staff.post(`${base}/routes`).send({ code: 'cedar', name: 'Cedar Route', vehicleId: vehicle.id }).expect(201);
  const { body: stop } = await staff.post(`${base}/routes/${route.id}/stops`).send({ name: 'Cedar Park', position: 1, pickupTime: '07:20' }).expect(201);
  await staff.put(`${base}/students/${foreignStudentId}/assignment`).send({ stopId: stop.id }).expect(404);
  await staff.put(`${base}/students/${studentId}/assignment`).send({ stopId: foreignStopId.toString() }).expect(404);
  await student.put(`${base}/students/${studentId}/assignment`).send({ stopId: stop.id }).expect(403);
  await staff.put(`${base}/students/${studentId}/assignment`).send({ stopId: stop.id }).expect(200);
  await staff.put(`${base}/students/${otherStudentId}/assignment`).send({ stopId: stop.id }).expect(200);
  expect((await staff.get(`${base}/students?q=Foreign%20Student`).expect(200)).body.total).toBe(0);
  expect((await staff.get(`${base}/students?q=Active%20Student&limit=1`).expect(200)).body).toMatchObject({
    total: 2, items: [{ id: studentId.toString(), assignment: { stopId: stop.id, stopName: 'Cedar Park', routeId: route.id } }],
  });
  expect((await student.get(`${base}/me`).expect(200)).body).toMatchObject({
    status: 'active', route: { id: route.id, name: 'Cedar Route' }, stop: { id: stop.id, pickupTime: '07:20' },
    vehicle: { id: vehicle.id, registrationNo: 'MH-10 ZZ 2333' },
  });
  expect((await inactive.get(`${base}/me`).expect(200)).body).toEqual({ status: 'inactive' });
  await staff.patch(`${base}/routes/${route.id}/stops/${stop.id}`).send({ active: false }).expect(200);
  expect((await student.get(`${base}/me`).expect(200)).body).toEqual({ status: 'unassigned' });
  await staff.put(`${base}/students/${studentId}/assignment`).send({ stopId: null }).expect(200);
  expect((await staff.get(`${base}/students?q=Active%20Student&limit=1`).expect(200)).body.items[0].assignment).toBeNull();
});

it('hides transport reads and rejects changes when the institute disables the module', async () => {
  const staff = await signIn('staff');
  const student = await signIn('student');
  moduleEnabled = false;
  try {
    for (const response of await Promise.all([
      student.get(`${base}/me`).expect(404),
      staff.get(`${base}/vehicles`).expect(404),
      staff.post(`${base}/vehicles`).send({ label: 'Disabled', registrationNo: 'TEST 4000' }).expect(404),
    ])) expect(response.body.error.code).toBe('CAMPUS_MODULE_DISABLED');
  } finally {
    moduleEnabled = true;
  }
});
