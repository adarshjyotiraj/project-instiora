// Runs against a disposable copy of the configured database. Never reseeds or writes demo data.
// Requires MongoDB, the configured JWT secret, and curl.exe (Windows) or curl (other platforms).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { createApp } from './app.js';
import { config, todayIST } from './config.js';
import { models, Student, Subject, AttendanceRecord, Mark, TimetableSlot, CalendarEntry, Syllabus, Circular, Institute } from './models.js';

const execute = promisify(execFile);
const client = new mongoose.mongo.MongoClient(config.mongoUri);
const databaseName = `instiora_api_qa_${process.pid}_${Date.now()}`;
const temporary = await mkdtemp(join(tmpdir(), 'instiora-curl-'));
const failures = [];
let server;
let requestCount = 0;
let base;

async function request(path, { token, method = 'GET', body, raw, headers = {} } = {}) {
  const number = ++requestCount;
  const output = join(temporary, `${number}.json`);
  const headerFile = join(temporary, `${number}.headers`);
  const args = ['--silent', '--show-error', '--max-time', '20', '--request', method,
    '--output', output, '--dump-header', headerFile, '--write-out', '%{http_code}'];
  if (token) args.push('--header', `Authorization: Bearer ${token}`);
  if (body !== undefined || raw !== undefined) {
    const input = join(temporary, `${number}.request.json`);
    await writeFile(input, raw ?? JSON.stringify(body));
    args.push('--header', 'Content-Type: application/json', '--data-binary', `@${input}`);
  }
  for (const [name, value] of Object.entries(headers)) args.push('--header', `${name}: ${value}`);
  args.push(`${base}${path}`);
  const { stdout } = await execute(process.platform === 'win32' ? 'curl.exe' : 'curl', args);
  const text = await readFile(output, 'utf8');
  assert.ok(!text.includes('passwordHash'), `Password hash leaked at ${path}`);
  return { status: Number(stdout), data: text ? JSON.parse(text) : null, headers: await readFile(headerFile, 'utf8') };
}

async function check(name, run) {
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error.message}`); }
}

const login = (admissionNo, password = 'demo123') => request('/auth/login', { method: 'POST', body: { admissionNo, password } });

try {
  await client.connect();
  const source = client.db();
  assert.notEqual(source.databaseName, databaseName);
  const copy = client.db(databaseName);
  for (const model of models) {
    const collection = model.collection.collectionName;
    const documents = await source.collection(collection).find().toArray();
    if (documents.length) await copy.collection(collection).insertMany(documents);
    // Verify every unique key independently of the index declarations.
    for (const index of await source.collection(collection).indexes()) {
      if (!index.unique) continue;
      const key = Object.fromEntries(Object.keys(index.key).map(field => [field, `$${field}`]));
      const duplicate = await source.collection(collection).aggregate([
        { $group: { _id: key, count: { $sum: 1 } } }, { $match: { count: { $gt: 1 } } }, { $limit: 1 },
      ]).next();
      assert.equal(duplicate, null, `Duplicate unique key in ${collection}`);
    }
  }
  await mongoose.connect(config.mongoUri, { dbName: databaseName });
  server = createApp().listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  const one = await login('S001');
  const two = await login('S002');
  assert.equal(one.status, 200);
  assert.equal(two.status, 200);
  const { token, student } = one.data;
  const other = two.data.student;
  const protectedRoutes = ['/auth/me', '/dashboard', '/attendance', '/marks', '/timetable', '/syllabus', '/calendar', '/circulars', '/institute', '/auth/change-password'];

  await check('health and login validation', async () => {
    assert.equal((await request('/health')).status, 200);
    const wrongPassword = await login('S001', 'wrong');
    const unknown = await login('unknown');
    assert.equal(wrongPassword.status, 401);
    assert.equal(unknown.status, wrongPassword.status);
    assert.deepEqual(unknown.data, wrongPassword.data, 'Unknown accounts and bad passwords should have the same response shape');
    assert.equal((await login(' s001 ')).status, 200);
    assert.equal((await request('/auth/login', { method: 'POST', body: { admissionNo: { $ne: null }, password: 'demo123' } })).status, 400);
    assert.equal((await request('/auth/login', { method: 'POST', raw: '{' })).status, 400);
    for (const body of [null, [], {}, { admissionNo: null, password: null }, { admissionNo: 1, password: true }, { admissionNo: 'S001', password: {} }]) {
      const result = await request('/auth/login', { method: 'POST', body });
      assert.equal(result.status, 400);
      assert.equal(typeof result.data.message, 'string');
    }
    for (const raw of ['"text"', '42', 'true']) assert.equal((await request('/auth/login', { method: 'POST', raw })).status, 400);
  });
  await check('all endpoints reject missing, invalid, expired, and forged credentials', async () => {
    const rejected = [undefined, 'not-a-jwt',
      jwt.sign({ sub: student._id, role: 'student' }, config.jwtSecret, { expiresIn: -1 }),
      jwt.sign({ sub: student._id, role: 'student' }, 'different-secret', { expiresIn: '1h' })];
    for (const candidate of rejected) for (const path of protectedRoutes) {
      assert.equal((await request(path, { token: candidate, method: path.endsWith('change-password') ? 'POST' : 'GET',
        ...(path.endsWith('change-password') ? { body: { currentPassword: 'demo123', newPassword: 'verify789' } } : {}) })).status, 401, path);
    }
    assert.equal((await request('/auth/me', { token: jwt.sign({ sub: student._id, role: 'admin' }, config.jwtSecret) })).status, 403);
    assert.equal((await request('/auth/me', { token: jwt.sign({ sub: String(new mongoose.Types.ObjectId()), role: 'student' }, config.jwtSecret) })).status, 401);
  });
  await check('malformed signed student subjects are authentication failures', async () => {
    for (const sub of ['not-an-id', { $ne: null }, 123, null, undefined]) {
      const signed = jwt.sign({ ...(sub === undefined ? {} : { sub }), role: 'student' }, config.jwtSecret);
      assert.equal((await request('/auth/me', { token: signed })).status, 401, `subject type ${typeof sub}`);
    }
  });
  await check('every authenticated read and CORS preflight', async () => {
    for (const path of protectedRoutes.slice(0, -1)) assert.equal((await request(path, { token })).status, 200, path);
    const preflight = await request('/attendance', { method: 'OPTIONS', headers: { Origin: config.clientUrl, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization,content-type' } });
    assert.equal(preflight.status, 204);
    assert.ok(preflight.headers.toLowerCase().includes(`access-control-allow-origin: ${config.clientUrl}`.toLowerCase()));
    const foreign = await request('/auth/me', { token, headers: { Origin: 'https://untrusted.example' } });
    assert.ok(!foreign.headers.includes('Access-Control-Allow-Origin: https://untrusted.example'));
  });
  await check('query, body, and path values cannot choose another student', async () => {
    const hostile = { student: other._id, studentId: other._id, id: other._id, admissionNo: 'S002', batch: other.batch, section: other.section };
    const query = new URLSearchParams(hostile);
    for (const path of ['/auth/me', '/dashboard', '/attendance', '/marks', '/timetable']) {
      const baseline = await request(path, { token });
      assert.deepEqual((await request(`${path}?${query}`, { token, body: hostile })).data, baseline.data, path);
    }
    for (const path of [`/students/${other._id}`, `/attendance/${other._id}`, `/marks/${other._id}`, `/auth/me/${other._id}`]) assert.equal((await request(path, { token })).status, 404);
    const records = (await request('/attendance', { token })).data.history;
    assert.ok(records.every(row => row.student === student._id));
    assert.ok((await request('/marks', { token })).data.every(row => row.student === student._id));
    assert.ok((await request('/timetable', { token })).data.every(row => row.batch === student.batch && row.section === student.section));
  });
  await check('three students match independent database attendance and marks formulas', async () => {
    for (const admissionNo of ['S001', 'S008', 'S020']) {
      const signedIn = await login(admissionNo);
      const owner = signedIn.data.student;
      const result = (await request('/attendance', { token: signedIn.data.token })).data;
      const end = new Date(`${todayIST()}T23:59:59.999Z`);
      const rows = await AttendanceRecord.find({ student: owner._id, date: { $lte: end }, status: { $in: ['Present', 'Absent'] } }).lean();
      const present = rows.filter(row => row.status === 'Present').length;
      assert.equal(result.total, rows.length);
      assert.equal(result.present, present);
      assert.equal(result.overall, rows.length ? Math.round(present * 1000 / rows.length) / 10 : 0);
      for (const subject of result.subjects) {
        const group = rows.filter(row => String(row.subject) === subject.subject._id);
        const count = group.filter(row => row.status === 'Present').length;
        assert.equal(subject.total, group.length);
        assert.equal(subject.percentage, group.length ? Math.round(count * 1000 / group.length) / 10 : 0);
      }
      const marks = (await request('/marks', { token: signedIn.data.token })).data;
      assert.equal(marks.length, await Mark.countDocuments({ student: owner._id }));
      for (const row of marks) assert.equal(row.percentage, Math.round(row.obtained * 1000 / row.max) / 10);
    }
  });
  await check('marks round exact midpoints to tenths', async () => {
    const subject = await Subject.findOne().lean();
    const cases = [
      { exam: 'QA integer midpoint', obtained: 201, max: 400, percentage: 50.3 },
      { exam: 'QA decimal midpoint', obtained: 1.1, max: 17.6, percentage: 6.3 },
      { exam: 'QA second decimal midpoint', obtained: 7.7, max: 17.6, percentage: 43.8 },
      { exam: 'QA below decimal midpoint', obtained: 1.099999999999999, max: 17.6, percentage: 6.2 },
    ];
    const inserted = await Mark.insertMany(cases.map(({ exam, obtained, max }) => ({
      student: student._id, subject: subject._id, exam, obtained, max,
    })));
    try {
      const { status, data } = await request('/marks', { token });
      assert.equal(status, 200);
      for (const expected of cases) {
        const row = data.find(mark => mark.exam === expected.exam);
        assert.ok(row, expected.exam);
        assert.deepEqual([row.obtained, row.max, row.percentage], [expected.obtained, expected.max, expected.percentage], expected.exam);
      }
    } finally {
      await Mark.deleteMany({ _id: { $in: inserted.map(row => row._id) } });
    }
  });
  await check('password validates, changes only its JWT owner, and reverts', async () => {
    const originalOne = await Student.findById(student._id).select('+passwordHash').lean();
    const originalOther = await Student.findById(other._id).select('+passwordHash').lean();
    const change = body => request('/auth/change-password', { token, method: 'POST', body });
    try {
      const wrongPassword = await change({ currentPassword: 'wrong', newPassword: 'verify789' });
      assert.equal(wrongPassword.status, 400);
      assert.equal(typeof wrongPassword.data.message, 'string');
      assert.equal((await change({ currentPassword: 'demo123', newPassword: 'short' })).status, 400);
      for (const body of [null, [], {}, { currentPassword: null, newPassword: null }, { currentPassword: {}, newPassword: 'verify789' }, { currentPassword: 'demo123', newPassword: 123456 }]) {
        assert.equal((await change(body)).status, 400);
      }
      assert.equal((await change({ studentId: other._id, admissionNo: 'S002', currentPassword: 'demo123', newPassword: 'verify789' })).status, 200);
      assert.equal((await login('S001', 'demo123')).status, 401);
      assert.equal((await login('S001', 'verify789')).status, 200);
      assert.equal((await login('S002')).status, 200);
      assert.equal((await login('S002', 'verify789')).status, 401);
      assert.equal((await Student.findById(other._id).select('+passwordHash').lean()).passwordHash, originalOther.passwordHash);
      assert.equal((await change({ currentPassword: 'verify789', newPassword: 'demo123' })).status, 200);
      assert.equal((await login('S001')).status, 200);
    } finally {
      await Student.collection.replaceOne({ _id: originalOne._id }, originalOne);
      await Student.collection.replaceOne({ _id: originalOther._id }, originalOther);
    }
  });
  await check('bcrypt byte limits prevent silently truncated passwords', async () => {
    const original = await Student.findById(student._id).select('+passwordHash').lean();
    const change = (currentPassword, newPassword) => request('/auth/change-password', { token, method: 'POST', body: { currentPassword, newPassword } });
    try {
      assert.equal((await change('demo123', 'é'.repeat(37))).status, 400, '74 UTF-8 bytes must be rejected');
      assert.equal((await change('demo123', 'a'.repeat(73))).status, 400);
      assert.equal((await change('demo123', 'é'.repeat(36))).status, 200);
      assert.equal((await login('S001', 'é'.repeat(36))).status, 200);
      assert.equal((await login('S001', 'é'.repeat(36) + 'x')).status, 401);
      assert.equal((await change('é'.repeat(36), 'demo123')).status, 200);
      assert.equal((await change('demo123', 'a'.repeat(72))).status, 200);
      assert.equal((await login('S001', 'a'.repeat(72))).status, 200);
      assert.equal((await login('S001', 'a'.repeat(72) + 'extra')).status, 401, 'a longer password must not authenticate by its prefix');
      assert.equal((await change('a'.repeat(72) + 'extra', 'verify789')).status, 400);
    } finally { await Student.collection.replaceOne({ _id: original._id }, original); }
  });
  await check('oversized JSON is reported as a client error', async () => {
    assert.equal((await request('/auth/login', { method: 'POST', body: { admissionNo: 'S001', password: 'x'.repeat(33000) } })).status, 413);
  });
  await check('IST midnight within and between dashboard requests, date-only attendance, and notice boundaries', async () => {
    const subject = await Subject.findOne().lean();
    const teacher = (await TimetableSlot.findOne().lean()).teacher;
    await AttendanceRecord.deleteMany({ student: student._id });
    await AttendanceRecord.insertMany([
      { student: student._id, subject: subject._id, markedBy: teacher, date: new Date('2026-11-28T00:00:00Z'), status: 'Present' },
      { student: student._id, subject: subject._id, markedBy: teacher, date: new Date('2026-11-29T00:00:00Z'), status: 'Absent' },
      { student: student._id, subject: subject._id, markedBy: teacher, date: new Date('2026-11-30T00:00:00Z'), status: 'Absent' },
    ]);
    await Circular.deleteMany({});
    await Circular.insertMany([
      { type: 'news', title: 'Saturday', body: 'Boundary fixture', date: new Date('2026-11-28T00:00:00Z') },
      { type: 'news', title: 'Sunday', body: 'Boundary fixture', date: new Date('2026-11-29T00:00:00Z') },
    ]);
    // This fixture shifts the calendar beyond normal session expiry; auth expiry is tested above.
    const boundaryToken = jwt.sign({ sub: student._id, role: 'student' }, config.jwtSecret);
    const midnight = Date.parse('2026-11-28T18:30:00.000Z');
    const originalFormatter = Intl.DateTimeFormat;
    try {
      mock.timers.enable({ apis: ['Date'], now: midnight - 1000 });
      assert.equal(todayIST(), '2026-11-28');
      const saturday = (await request('/dashboard', { token: boundaryToken })).data;
      assert.equal(saturday.attendance.total, 1);
      assert.equal(saturday.attendance.overall, 100);
      assert.ok(saturday.todaySchedule.length > 0);
      assert.ok(saturday.todaySchedule.every(row => row.day === 'Sat'));
      assert.deepEqual(saturday.circulars.map(row => row.title), ['Saturday']);
      mock.timers.setTime(midnight);
      assert.equal(todayIST(), '2026-11-29');
      const sunday = (await request('/dashboard', { token: boundaryToken })).data;
      assert.equal(sunday.attendance.total, 2);
      assert.equal(sunday.attendance.overall, 50);
      assert.deepEqual(sunday.todaySchedule, []);
      assert.deepEqual(sunday.circulars.map(row => row.title), ['Sunday', 'Saturday']);

      mock.timers.setTime(midnight - 1000);
      let crossedMidnight = false;
      // Advance the clock when the request first reads the IST calendar date.
      Intl.DateTimeFormat = class extends originalFormatter {
        get format() {
          const format = super.format;
          return date => {
            const formatted = format(date);
            const { timeZone, year } = this.resolvedOptions();
            if (!crossedMidnight && year && ['Asia/Kolkata', 'Asia/Calcutta'].includes(timeZone)) {
              crossedMidnight = true;
              mock.timers.setTime(midnight);
            }
            return formatted;
          };
        }
      };
      const crossover = await request('/dashboard', { token: boundaryToken });
      assert.ok(crossedMidnight, 'The clock must advance during the request');
      assert.equal(crossover.status, 200);
      assert.deepEqual(crossover.data, saturday);
    } finally {
      Intl.DateTimeFormat = originalFormatter;
      mock.timers.reset();
    }
  });
  await check('empty collections return valid empty states', async () => {
    for (const model of [AttendanceRecord, Mark, TimetableSlot, CalendarEntry, Syllabus, Circular, Institute]) await model.deleteMany({});
    const attendance = (await request('/attendance', { token })).data;
    assert.equal(attendance.total, 0);
    assert.equal(attendance.overall, 0);
    assert.equal(attendance.belowThreshold, 0);
    assert.equal(attendance.subjects.length, 6);
    const dashboard = (await request('/dashboard', { token })).data;
    assert.deepEqual(dashboard.todaySchedule, []);
    assert.deepEqual(dashboard.circulars, []);
    for (const path of ['/marks', '/timetable', '/calendar', '/syllabus', '/circulars']) assert.deepEqual((await request(path, { token })).data, [], path);
    assert.equal((await request('/institute', { token })).data, null);
    await Subject.deleteMany({});
    assert.deepEqual((await request('/attendance', { token })).data.subjects, []);
  });
  assert.equal(failures.length, 0, `Failed checks: ${failures.join('; ')}`);
  console.log(`Verified ${requestCount} actual curl requests; disposable QA database removed; configured demo data was read only.`);
} finally {
  mock.timers.reset();
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  // Only the unique database created above can be dropped by this verifier.
  if (client.topology?.isConnected()) await client.db(databaseName).dropDatabase();
  await client.close();
  await rm(temporary, { recursive: true, force: true });
}
