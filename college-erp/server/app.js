import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config, todayIST } from './config.js';
import { Student, Subject, AttendanceRecord, Mark, TimetableSlot, CalendarEntry, Syllabus, Circular, Institute } from './models.js';
import { summarizeAttendance } from './attendance.js';
import { marksPercentage } from '../shared/marks.mjs';

export function createApp() {
  if (!config.jwtSecret || config.jwtSecret === 'replace-with-a-long-random-demo-secret') throw new Error('Set JWT_SECRET in server/.env before starting the API.');
  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: config.clientUrl }));
  app.use(express.json({ limit: '32kb' }));
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

  app.post('/api/auth/login', async (req, res) => {
    const { admissionNo, password } = req.body || {};
    if (typeof admissionNo !== 'string' || typeof password !== 'string') return res.status(400).json({ message: 'Enter your admission number and password.' });
    const student = await Student.findOne({ admissionNo: admissionNo.trim().toUpperCase() }).select('+passwordHash');
    if (!student || Buffer.byteLength(password, 'utf8') > 72 || !(await bcrypt.compare(password, student.passwordHash))) return res.status(401).json({ message: 'Admission number or password is incorrect.' });
    const token = jwt.sign({ sub: String(student._id), role: 'student' }, config.jwtSecret, { expiresIn: '8h' });
    res.json({ token, student: student.toJSON() });
  });

  app.use('/api', async (req, res, next) => {
    const token = req.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1];
    if (!token) return res.status(401).json({ message: 'Please sign in to continue.' });
    let payload;
    try { payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }); }
    catch { return res.status(401).json({ message: 'Your session has expired. Please sign in again.' }); }
    if (payload.role !== 'student') return res.status(403).json({ message: 'This portal is for students.' });
    if (typeof payload.sub !== 'string' || !/^[a-f\d]{24}$/i.test(payload.sub)) return res.status(401).json({ message: 'Your session is invalid. Please sign in again.' });
    const student = await Student.findById(payload.sub);
    if (!student) return res.status(401).json({ message: 'This student account is unavailable.' });
    req.student = student;
    next();
  });
  app.get('/api/auth/me', (req, res) => res.json(req.student));
  app.post('/api/auth/change-password', async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || newPassword.length < 6 || Buffer.byteLength(newPassword, 'utf8') > 72) return res.status(400).json({ message: 'Use a new password with at least 6 characters and at most 72 UTF-8 bytes.' });
    const student = await Student.findById(req.student._id).select('+passwordHash');
    if (Buffer.byteLength(currentPassword, 'utf8') > 72 || !(await bcrypt.compare(currentPassword, student.passwordHash))) return res.status(400).json({ message: 'Current password is incorrect.' });
    student.passwordHash = await bcrypt.hash(newPassword, 10);
    await student.save();
    res.json({ message: 'Your password has been updated.' });
  });

  async function attendanceFor(student, endOfToday = new Date(`${todayIST()}T23:59:59.999Z`)) {
    const [records, subjects] = await Promise.all([
      AttendanceRecord.find({ student: student._id, date: { $lte: endOfToday } }).populate('subject', 'name code').sort({ date: -1 }).lean(),
      Subject.find().sort({ name: 1 }).lean(),
    ]);
    return { ...summarizeAttendance(records, subjects), history: records };
  }
  const timetableFor = (student, extra = {}) => TimetableSlot.find({ batch: student.batch, section: student.section, ...extra }).populate('subject', 'name code').populate('teacher', 'name').sort({ period: 1, startTime: 1 }).lean();
  app.get('/api/attendance', async (req, res) => res.json(await attendanceFor(req.student)));
  app.get('/api/dashboard', async (req, res) => {
    const now = new Date();
    const today = todayIST(now);
    const endOfToday = new Date(`${today}T23:59:59.999Z`);
    const day = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short' }).format(now);
    const [attendance, slots, circulars] = await Promise.all([
      attendanceFor(req.student, endOfToday),
      timetableFor(req.student, { day }),
      Circular.find({ date: { $lte: endOfToday } }).sort({ date: -1 }).limit(3).lean(),
    ]);
    const todayRecords = attendance.history.filter(row => row.date.toISOString().slice(0, 10) === today);
    const todaySchedule = slots.map(slot => ({ ...slot, status: todayRecords.find(row => String(row.subject?._id) === String(slot.subject?._id))?.status || 'NotMarked' }));
    const { history, ...summary } = attendance;
    res.json({ student: req.student, attendance: summary, todaySchedule, circulars });
  });
  app.get('/api/marks', async (req, res) => {
    const marks = await Mark.find({ student: req.student._id }).populate('subject', 'name code').sort({ exam: 1 }).lean();
    res.json(marks.map(row => ({ ...row, percentage: marksPercentage([row]) })));
  });
  app.get('/api/timetable', async (req, res) => res.json(await timetableFor(req.student)));
  app.get('/api/syllabus', async (_req, res) => res.json(await Syllabus.find().populate('subject', 'name code').lean()));
  app.get('/api/calendar', async (_req, res) => res.json(await CalendarEntry.find().sort({ date: 1 }).lean()));
  app.get('/api/circulars', async (_req, res) => res.json(await Circular.find().sort({ date: -1 }).lean()));
  app.get('/api/institute', async (_req, res) => res.json(await Institute.findOne().lean()));
  app.use((_req, res) => res.status(404).json({ message: 'This page or endpoint could not be found.' }));
  app.use((error, _req, res, _next) => {
    if (error.type === 'entity.too.large') return res.status(413).json({ message: 'The request is too large. Keep it under 32 KB.' });
    if (error instanceof SyntaxError && error.status === 400) return res.status(400).json({ message: 'The request contains invalid JSON.' });
    console.error(error.message);
    res.status(500).json({ message: 'Something went wrong. Please try again.' });
  });
  return app;
}
