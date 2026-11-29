import type { AttendanceStatus } from '@instiora/shared';
import type { Response } from 'express';
import { Types, type ClientSession } from 'mongoose';
import { writeAudit } from '../auth/context.js';
import { AppError } from '../errors.js';
import { enqueueLowAttendanceNotifications } from '../notifications/attendance.js';
import { activeOn, recordId, type AcademicDependencies } from './access.js';
import type { TimetableSlot } from './models.js';

export function slotScope({ termId, batchId, subjectId }: TimetableSlot) {
  return { termId, batchId, subjectId };
}

export async function requireRosterStudents(
  { academics, models, instituteId }: AcademicDependencies,
  slot: TimetableSlot, ids: Types.ObjectId[], date: string, session: ClientSession,
) {
  const enrollments = await academics.Enrollment.countDocuments({
    instituteId, ...slotScope(slot), studentId: { $in: ids }, ...activeOn(date),
  }).session(session);
  const students = await models.User.countDocuments({
    instituteId, role: 'student', active: true, _id: { $in: ids },
  }).session(session);
  if (enrollments !== ids.length || students !== ids.length) {
    throw new AppError(404, 'NOT_FOUND', 'One or more students are not enrolled in this class.');
  }
}

export async function writeSlotAttendance(
  deps: AcademicDependencies,
  res: Response,
  actorId: Types.ObjectId,
  slot: TimetableSlot,
  date: string,
  records: { studentId: string; status: AttendanceStatus }[],
  session: ClientSession,
  source: 'manual' | 'qr' = 'manual',
) {
  const { academics, instituteId } = deps;
  const studentIds = records.map(({ studentId }) => recordId(studentId));
  const filter = { instituteId, slotId: slot._id, date };
  const existing = await academics.AttendanceRecord.find({
    ...filter, studentId: { $in: studentIds },
  }).session(session).lean();
  if (source === 'qr' && existing.some(({ status }) => status === 'NoLecture')) {
    throw new AppError(409, 'QR_NO_LECTURE', 'Attendance is closed for this lecture.');
  }
  const byStudent = new Map(existing.map((record) => [record.studentId.toString(), record]));
  const changes = records.flatMap(({ studentId, status }) => {
    const previous = byStudent.get(studentId);
    if (previous?.status === status) return [];
    return [{ previous, status, studentId: recordId(studentId), entityId: previous?._id ?? new Types.ObjectId() }];
  });
  if (!changes.length) return;
  const isExtra = Boolean(slot.extraDate);
  await academics.AttendanceRecord.bulkWrite(changes.map(({ entityId, studentId, status, previous }) => previous ? {
    updateOne: { filter: { _id: entityId, instituteId }, update: { $set: { status } } },
  } : {
    insertOne: { document: { ...filter, ...slotScope(slot), _id: entityId, studentId, status, isExtra } },
  }), { session });
  for (const { entityId, studentId } of changes) {
    await writeAudit(deps, res, 'attendance_updated', actorId, session, { entityId, studentId });
  }
  await enqueueLowAttendanceNotifications(deps, {
    termId: slot.termId, subjectId: slot.subjectId, isExtra,
    changes: changes.map(({ studentId, previous, status }) => ({ studentId, previousStatus: previous?.status, status })),
  }, session);
}
