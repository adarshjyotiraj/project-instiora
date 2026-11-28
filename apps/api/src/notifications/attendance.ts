import {
  ATTENDANCE_THRESHOLD, attendanceSummaryFromCounts, isBelowAttendanceThreshold, type AttendanceStatus,
} from '@instiora/shared';
import { Types, type ClientSession } from 'mongoose';
import { todayInTimeZone, type AcademicDependencies } from '../academics/access.js';
import { enqueueNotification } from './service.js';

interface AttendanceChange {
  studentId: Types.ObjectId;
  previousStatus?: AttendanceStatus;
  status: AttendanceStatus;
}

type Counts = { attended: number; missed: number };
const emptyCounts = { attended: 0, missed: 0 };
const percentage = (counts: Counts) => attendanceSummaryFromCounts(counts, emptyCounts).percentage;
const difference = (before: AttendanceStatus | undefined, after: AttendanceStatus, status: AttendanceStatus) =>
  Number(after === status) - Number(before === status);

// Call after saving the changes in the same transaction. Include the previous status of each record.
export async function enqueueLowAttendanceNotifications(
  deps: AcademicDependencies,
  input: { termId: Types.ObjectId; subjectId: Types.ObjectId; isExtra: boolean; changes: readonly AttendanceChange[] },
  session: ClientSession,
) {
  const { academics, instituteId, notifications, timeZone } = deps;
  if (!notifications || input.isExtra) return;
  const { termId, subjectId } = input;
  const changes = input.changes.filter(({ previousStatus, status }) =>
    difference(previousStatus, status, 'Present') || difference(previousStatus, status, 'Absent'));
  if (!changes.length) return;

  const today = todayInTimeZone(timeZone);
  if (!await academics.Term.exists({ _id: termId, instituteId, startsOn: { $lte: today }, endsOn: { $gte: today } }).session(session)) return;
  const groups = await academics.AttendanceRecord.aggregate<Counts & { _id: Types.ObjectId }>([
    { $match: { instituteId, termId, subjectId, studentId: { $in: changes.map(({ studentId }) => studentId) },
      isExtra: { $ne: true }, status: { $in: ['Present', 'Absent'] } } },
    { $group: {
      _id: '$studentId',
      attended: { $sum: { $cond: [{ $eq: ['$status', 'Present'] }, 1, 0] } },
      missed: { $sum: { $cond: [{ $eq: ['$status', 'Absent'] }, 1, 0] } },
    } },
  ]).session(session);
  const byStudent = new Map(groups.map((row) => [row._id.toHexString(), row]));
  const crossed = changes.filter(({ studentId, previousStatus, status }) => {
    const after = byStudent.get(studentId.toHexString());
    if (!after || !isBelowAttendanceThreshold(percentage(after))) return false;
    return !isBelowAttendanceThreshold(percentage({
      attended: after.attended - difference(previousStatus, status, 'Present'),
      missed: after.missed - difference(previousStatus, status, 'Absent'),
    }));
  });
  if (!crossed.length) return;
  const subject = await academics.Subject.findOne({ instituteId, _id: subjectId }).select('name').session(session).lean();
  const createdAt = new Date();
  for (const { studentId } of crossed) {
    await enqueueNotification({ notifications }, {
      instituteId, kind: 'low_attendance', sourceId: new Types.ObjectId().toHexString(), audience: 'individual',
      recipientId: studentId, title: 'Low attendance',
      body: `Regular attendance for ${subject?.name ?? 'a subject'} has fallen below ${ATTENDANCE_THRESHOLD}%.`,
      href: `/attendance?termId=${termId}`, createdAt,
    }, session);
  }
}
