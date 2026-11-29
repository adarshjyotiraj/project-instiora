import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { Student, AttendanceRecord } from './models.js';

const base = `http://127.0.0.1:${config.port}/api`;
const protectedReads = ['/auth/me', '/dashboard', '/attendance', '/marks', '/timetable', '/syllabus', '/calendar', '/circulars', '/institute'];
async function request(path, { token, method = 'GET', body } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, data: await response.json() };
}

try {
  await mongoose.connect(config.mongoUri);
  assert.equal((await request('/auth/login', { method: 'POST', body: { admissionNo: 'S001', password: 'wrong' } })).status, 401);
  assert.equal((await request('/auth/login', { method: 'POST', body: { admissionNo: { $ne: null }, password: 'demo123' } })).status, 400);
  const one = await request('/auth/login', { method: 'POST', body: { admissionNo: 'S001', password: 'demo123' } });
  const two = await request('/auth/login', { method: 'POST', body: { admissionNo: 'S002', password: 'demo123' } });
  assert.equal(one.status, 200);
  assert.equal(two.status, 200);
  assert.ok(!JSON.stringify(one.data).includes('passwordHash'));
  const { token, student } = one.data;
  assert.equal(student.admissionNo, 'S001');
  assert.notEqual(student._id, two.data.student._id);
  const expired = jwt.sign({ sub: student._id, role: 'student' }, config.jwtSecret, { expiresIn: -1 });
  const forged = jwt.sign({ sub: student._id, role: 'student' }, 'verification-secret-that-is-not-the-server-secret', { expiresIn: '1h' });
  for (const [label, rejectedToken] of [['missing', undefined], ['invalid', 'not-a-jwt'], ['expired', expired], ['forged', forged]]) {
    for (const endpoint of protectedReads) {
      assert.equal((await request(endpoint, { token: rejectedToken })).status, 401, `${label} token: ${endpoint}`);
    }
    assert.equal((await request('/auth/change-password', { token: rejectedToken, method: 'POST', body: { currentPassword: 'demo123', newPassword: 'verify789' } })).status, 401, `${label} token: change-password`);
  }
  const wrongRole = jwt.sign({ sub: student._id, role: 'admin' }, config.jwtSecret, { expiresIn: '1h' });
  assert.equal((await request('/auth/me', { token: wrongRole })).status, 403);
  assert.equal((await request('/auth/me', { token })).data._id, student._id);
  const dashboard = await request('/dashboard', { token });
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.data.attendance.subjects.length, 6);
  assert.equal(dashboard.data.circulars.length, 3);
  const attendance = await request('/attendance', { token });
  assert.ok(attendance.data.history.length > 0);
  assert.ok(attendance.data.history.every(row => row.student === student._id));
  const directRecords = await AttendanceRecord.find({ student: student._id, status: { $in: ['Present', 'Absent'] } }).lean();
  const present = directRecords.filter(row => row.status === 'Present').length;
  assert.equal(attendance.data.total, directRecords.length);
  assert.equal(attendance.data.overall, Math.round(present / directRecords.length * 1000) / 10);
  const hostileQuery = new URLSearchParams({ student: two.data.student._id, studentId: two.data.student._id, id: two.data.student._id, admissionNo: 'S002', batch: two.data.student.batch, section: two.data.student.section });
  const hostileMe = await request(`/auth/me?${hostileQuery}`, { token });
  assert.equal(hostileMe.status, 200);
  assert.equal(hostileMe.data._id, student._id);
  const hostileDashboard = await request(`/dashboard?${hostileQuery}`, { token });
  assert.equal(hostileDashboard.status, 200);
  assert.equal(hostileDashboard.data.student._id, student._id);
  assert.deepEqual(hostileDashboard.data.attendance, dashboard.data.attendance);
  const hostileAttendance = await request(`/attendance?${hostileQuery}`, { token });
  assert.equal(hostileAttendance.status, 200);
  assert.deepEqual(hostileAttendance.data, attendance.data);
  const hostileMarks = await request(`/marks?${hostileQuery}`, { token });
  assert.equal(hostileMarks.status, 200);
  assert.equal(hostileMarks.data.length, 18);
  assert.ok(hostileMarks.data.every(row => row.student === student._id));
  for (const endpoint of ['/timetable', '/syllabus', '/calendar', '/circulars', '/institute']) {
    const result = await request(endpoint, { token });
    assert.equal(result.status, 200, endpoint);
    assert.ok(Array.isArray(result.data) ? result.data.length > 0 : result.data.name, endpoint);
  }
  const slots = (await request('/timetable', { token })).data;
  assert.equal(slots.length, 24);
  assert.ok(slots.every(row => row.batch === student.batch && row.section === student.section));
  const hostileTimetable = await request(`/timetable?${hostileQuery}`, { token });
  assert.equal(hostileTimetable.status, 200);
  assert.deepEqual(hostileTimetable.data, slots);
  assert.equal((await request(`/students/${two.data.student._id}`, { token })).status, 404);
  const change = (body) => request('/auth/change-password', { token, method: 'POST', body });
  assert.equal((await change({ currentPassword: 'wrong', newPassword: 'verify789' })).status, 400);
  assert.equal((await change({ currentPassword: 'demo123', newPassword: 'a' })).status, 400);
  // Preserve the exact original hashes and timestamps, including on a failed assertion.
  const originalStudents = await Student.find({ _id: { $in: [student._id, two.data.student._id] } }).select('+passwordHash').lean();
  try {
    assert.equal((await change({ student: two.data.student._id, studentId: two.data.student._id, admissionNo: 'S002', currentPassword: 'demo123', newPassword: 'verify789' })).status, 200);
    assert.equal((await request('/auth/login', { method: 'POST', body: { admissionNo: 'S001', password: 'verify789' } })).status, 200);
    assert.equal((await request('/auth/login', { method: 'POST', body: { admissionNo: 'S001', password: 'demo123' } })).status, 401);
    assert.equal((await request('/auth/login', { method: 'POST', body: { admissionNo: 'S002', password: 'demo123' } })).status, 200);
    assert.equal((await request('/auth/login', { method: 'POST', body: { admissionNo: 'S002', password: 'verify789' } })).status, 401);
    const otherStudent = await Student.findById(two.data.student._id).select('+passwordHash').lean();
    assert.equal(otherStudent.passwordHash, originalStudents.find(row => String(row._id) === two.data.student._id).passwordHash);
  } finally {
    for (const original of originalStudents) {
      await Student.collection.updateOne({ _id: original._id }, { $set: { passwordHash: original.passwordHash, updatedAt: original.updatedAt } });
    }
  }
  const restored = await Student.findById(student._id).select('+passwordHash').lean();
  assert.ok(await bcrypt.compare('demo123', restored.passwordHash));
  assert.equal(restored.passwordHash, originalStudents.find(row => String(row._id) === student._id).passwordHash);
  assert.equal((await request('/auth/login', { method: 'POST', body: { admissionNo: 'S001', password: 'demo123' } })).status, 200);
  assert.equal(await Student.countDocuments(), 30);
  console.log('API verified: 40 missing/invalid/expired/forged-token rejections across all 10 protected endpoints; role rejection; JWT ownership under hostile query/body; timetable scope; attendance formula; password validation/change/exact restoration.');
} finally { await mongoose.disconnect(); }
