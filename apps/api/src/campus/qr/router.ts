import { qrScanSchema, type QrAttendanceReceipt, type QrAttendanceState } from '@instiora/shared';
import { Router } from 'express';
import { Types } from 'mongoose';
import { findTerm, lockTerm, parse, recordId, requireRole, todayInTimeZone, type AcademicDependencies } from '../../academics/access.js';
import { requireRosterStudents, slotScope, writeSlotAttendance } from '../../academics/attendance-writes.js';
import type { TimetableSlot } from '../../academics/models.js';
import { findSlot, managedSlot, requireSlotDate } from '../../academics/schedule-router.js';
import { AppError } from '../../errors.js';
import type { QrAttendanceModels, QrSession } from './models.js';
import { createQrTokens } from './tokens.js';

const windowDurationMs = 10 * 60_000;

interface QrDependencies extends AcademicDependencies {
  qr: QrAttendanceModels;
  requireModule(module: 'qr'): Promise<void>;
  now?: () => Date;
}

function validWindow(window: QrSession, slot: TimetableSlot, now: Date) {
  return !window.closedAt && now < window.expiresAt &&
    window.teacherId.equals(slot.teacherId) && window.termId.equals(slot.termId) &&
    window.batchId.equals(slot.batchId) && window.subjectId.equals(slot.subjectId);
}

function closedWindow() {
  return new AppError(409, 'QR_SESSION_CLOSED', 'This QR attendance session has closed. Scan the current code on your teacher’s screen.');
}

export function createQrAttendanceRouter(deps: QrDependencies) {
  const { academics, models, instituteId, timeZone, qr, now = () => new Date() } = deps;
  const router = Router();
  const tokens = createQrTokens(deps.jwtSecret, instituteId.toHexString());
  router.use(async (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    await deps.requireModule('qr');
    next();
  });

  async function respondWithState(date: string, window: QrSession | null, instant: Date): Promise<QrAttendanceState> {
    if (!window) return { date, session: null };
    const { token, codeExpiresAt } = await tokens.issue(window, instant);
    return {
      date,
      session: {
        token,
        expiresAt: window.expiresAt.toISOString(),
        codeExpiresAt: codeExpiresAt.toISOString(),
        codeExpiresInMs: codeExpiresAt.getTime() - instant.getTime(),
      },
    };
  }

  router.get('/slots/:slotId/session', async (req, res) => {
    const teacher = requireRole(res, 'teacher');
    const slot = await managedSlot(deps, teacher, recordId(req.params.slotId));
    const term = await findTerm(deps, slot.termId);
    const instant = now();
    const date = todayInTimeZone(timeZone, instant);
    requireSlotDate(slot, term, date);
    const window = await qr.QrSession.findOne({ instituteId, slotId: slot._id, date }).lean();
    const currentTime = now();
    res.json(await respondWithState(date, window && validWindow(window, slot, currentTime) ? window : null, currentTime));
  });

  router.post('/slots/:slotId/session', async (req, res) => {
    const teacher = requireRole(res, 'teacher');
    const id = recordId(req.params.slotId);
    const { date, window } = await academics.connection.transaction(async (session) => {
      const slot = await managedSlot(deps, teacher, id, session);
      const term = await lockTerm(deps, slot.termId, session);
      const instant = now();
      const date = todayInTimeZone(timeZone, instant);
      requireSlotDate(slot, term, date);
      const filter = { instituteId, slotId: id, date };
      const current = await qr.QrSession.findOne(filter).session(session).lean();
      if (current && validWindow(current, slot, instant)) return { date, window: current };
      const openedAt = new Date(Math.floor(instant.getTime() / 1000) * 1000);
      const next = {
        ...slotScope(slot),
        teacherId: slot.teacherId,
        generation: new Types.ObjectId(),
        openedAt,
        expiresAt: new Date(openedAt.getTime() + windowDurationMs),
      };
      const window = current
        ? await qr.QrSession.findOneAndUpdate(
          filter, { $set: next, $unset: { closedAt: '' } }, { session, new: true, runValidators: true },
        ).lean().orFail()
        : (await qr.QrSession.create([{ ...filter, ...next }], { session }))[0]!;
      return { date, window };
    });
    const instant = now();
    res.json(await respondWithState(date, window.expiresAt > instant ? window : null, instant));
  });

  router.delete('/slots/:slotId/session', async (req, res) => {
    const teacher = requireRole(res, 'teacher');
    const slotId = recordId(req.params.slotId);
    await academics.connection.transaction(async (session) => {
      await managedSlot(deps, teacher, slotId, session);
      const instant = now();
      const date = todayInTimeZone(timeZone, instant);
      await qr.QrSession.updateOne({
        instituteId, slotId, date, teacherId: teacher.id, closedAt: { $exists: false }, expiresAt: { $gt: instant },
      }, { $set: { closedAt: instant } }, { session });
    });
    res.sendStatus(204);
  });

  router.post('/scans', async (req, res) => {
    const student = requireRole(res, 'student');
    const { token } = parse(qrScanSchema, req.body);
    const claims = await tokens.verify(token, now());
    if (!claims) {
      throw new AppError(400, 'QR_CODE_INVALID', 'This QR code is invalid or expired. Scan the current code on your teacher’s screen.');
    }

    const studentId = recordId(student.id);
    const receipt = await academics.connection.transaction(async (session): Promise<QrAttendanceReceipt> => {
      const window = await qr.QrSession.findOne({ instituteId, _id: claims.sessionId }).session(session).lean();
      if (!window || !window.generation.equals(claims.generation)) throw closedWindow();
      const slot = await findSlot(deps, window.slotId, { session });
      const term = await lockTerm(deps, slot.termId, session);
      const instant = now();
      const date = todayInTimeZone(timeZone, instant);
      if (window.date !== date || !validWindow(window, slot, instant)) throw closedWindow();
      requireSlotDate(slot, term, date);
      const teacher = await models.User.exists({ instituteId, _id: slot.teacherId, role: 'teacher', active: true }).session(session);
      if (!teacher) throw closedWindow();

      await requireRosterStudents(deps, slot, [studentId], date, session);
      const scan = { instituteId, sessionId: window._id, studentId };
      if (await qr.QrScan.exists(scan).session(session)) {
        throw new AppError(409, 'QR_ALREADY_SCANNED', 'You already scanned in for this class.');
      }
      await writeSlotAttendance(deps, res, studentId, slot, date, [{ studentId: student.id, status: 'Present' }], session, 'qr');
      await qr.QrScan.create([{ ...scan, scannedAt: instant }], { session });
      const subject = await academics.Subject.findOne({ instituteId, _id: slot.subjectId }).select({ name: 1 }).session(session).lean();
      return { slotId: slot._id.toHexString(), date, subjectName: subject?.name ?? 'Class', status: 'Present' };
    });
    res.status(201).json(receipt);
  });

  return router;
}
