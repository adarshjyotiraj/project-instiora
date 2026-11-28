import {
  attendanceWriteSchema, dayPageQuerySchema, markWriteSchema, paginationSchema, rosterPageQuerySchema,
  type AcademicMark, type AcademicPage, type AcademicRosterStudent,
} from '@instiora/shared';
import { Router } from 'express';
import { Types, type ClientSession } from 'mongoose';
import { writeAudit } from '../auth/context.js';
import { AppError } from '../errors.js';
import { enqueueLowAttendanceNotifications } from '../notifications/attendance.js';
import { activeOn, byId, findTerm, lockTerm, pageOffset, parse, recordId, requireRole, type AcademicDependencies } from './access.js';
import type { Mark, TimetableSlot } from './models.js';
import { managedSlot, requireActiveSlotDate, requireSlotDate } from './schedule-router.js';

function scope({ termId, batchId, subjectId }: TimetableSlot) {
  return { termId, batchId, subjectId };
}

export async function markResponses(
  { academics, models, instituteId }: AcademicDependencies, marks: Mark[],
): Promise<AcademicMark[]> {
  if (marks.length === 0) return [];
  const [students, subjects] = await Promise.all([
    models.User.find({ instituteId, _id: { $in: marks.map(({ studentId }) => studentId) } })
      .select({ displayName: 1 }).lean(),
    academics.Subject.find({ instituteId, _id: { $in: marks.map(({ subjectId }) => subjectId) } }).lean(),
  ]);
  const studentById = byId(students);
  const subjectById = byId(subjects);
  return marks.map((mark) => {
    const subjectId = mark.subjectId.toString();
    const studentId = mark.studentId.toString();
    const subject = subjectById.get(subjectId);
    return {
      id: mark._id.toString(), termId: mark.termId.toString(), slotId: mark.slotId.toString(),
      batchId: mark.batchId.toString(), subjectId, studentId, assessedOn: mark.assessedOn,
      title: mark.title, score: mark.score, maxScore: mark.maxScore,
      subjectName: subject?.name ?? 'Unknown subject', subjectCode: subject?.code ?? '',
      studentName: studentById.get(studentId)?.displayName ?? 'Unknown student',
    };
  });
}

export function createAcademicRecordsRouter(deps: AcademicDependencies) {
  const router = Router();
  const { academics, models, instituteId } = deps;

  async function requireRosterStudents(slot: TimetableSlot, ids: Types.ObjectId[], date: string, session: ClientSession) {
    const enrollments = await academics.Enrollment.countDocuments({
      instituteId, ...scope(slot), studentId: { $in: ids }, ...activeOn(date),
    }).session(session);
    const students = await models.User.countDocuments({
      instituteId, role: 'student', active: true, _id: { $in: ids },
    }).session(session);
    if (enrollments !== ids.length || students !== ids.length) {
      throw new AppError(404, 'NOT_FOUND', 'One or more students are not enrolled in this class.');
    }
  }

  async function roster(
    slot: TimetableSlot, query: { page: number; limit: number }, date?: string, includeAttendance = false,
  ) {
    const [result] = await academics.Enrollment.aggregate<{
      rows: { studentId: Types.ObjectId; account: { displayName: string } }[];
      count: { total: number }[];
    }>([
      { $match: { instituteId, ...scope(slot), ...(date ? activeOn(date) : {}) } },
      { $group: { _id: '$studentId', studentId: { $first: '$studentId' } } },
      { $lookup: {
        from: models.User.collection.name,
        let: { student: '$studentId' },
        pipeline: [
          { $match: { instituteId, role: 'student', active: true, $expr: { $eq: ['$_id', '$$student'] } } },
          { $project: { displayName: 1 } },
        ],
        as: 'account',
      } },
      { $unwind: '$account' },
      { $facet: {
        rows: [
          { $sort: { 'account.displayName': 1, studentId: 1 } }, { $skip: pageOffset(query) }, { $limit: query.limit },
          { $project: { studentId: 1, account: 1 } },
        ],
        count: [{ $count: 'total' }],
      } },
    ]);
    const rows = result?.rows ?? [];
    const total = result?.count[0]?.total ?? 0;
    const studentIds = rows.map(({ studentId }) => studentId);
    const [profiles, attendance] = await Promise.all([
      academics.StudentProfile.find({ instituteId, userId: { $in: studentIds } }).select({ userId: 1, rollNo: 1 }).lean(),
      includeAttendance && date ? academics.AttendanceRecord.find({
        instituteId, slotId: slot._id, date, studentId: { $in: studentIds },
      }).select({ studentId: 1, status: 1 }).lean() : [],
    ]);
    const profileByStudent = new Map(profiles.map(({ userId, rollNo }) => [userId.toString(), rollNo]));
    const attendanceByStudent = new Map(attendance.map(({ studentId, status }) => [studentId.toString(), status]));
    const response: AcademicPage<AcademicRosterStudent> = {
      items: rows.map(({ studentId, account }) => {
        const id = studentId.toString();
        return { studentId: id, displayName: account.displayName,
          rollNo: profileByStudent.get(id), status: attendanceByStudent.get(id) ?? 'NotMarked' };
      }),
      ...query,
      total,
    };
    return response;
  }

  router.get('/slots/:id/roster', async (req, res) => {
    const user = requireRole(res, 'admin', 'teacher');
    const { date, ...query } = parse(dayPageQuerySchema, req.query);
    const slot = await managedSlot(deps, user, recordId(req.params.id));
    if (date) requireActiveSlotDate(slot, await findTerm(deps, slot.termId), date);
    res.json(await roster(slot, query, date));
  });

  router.get('/slots/:id/attendance', async (req, res) => {
    const user = requireRole(res, 'admin', 'teacher');
    const { date, ...query } = parse(rosterPageQuerySchema, req.query);
    const slot = await managedSlot(deps, user, recordId(req.params.id));
    requireSlotDate(slot, await findTerm(deps, slot.termId), date);
    res.json(await roster(slot, query, date, true));
  });

  router.put('/slots/:id/attendance', async (req, res) => {
    const user = requireRole(res, 'admin', 'teacher');
    const { date, records } = parse(attendanceWriteSchema, req.body);
    const id = recordId(req.params.id);
    const actorId = recordId(user.id);
    const studentIds = records.map(({ studentId }) => recordId(studentId));
    await academics.connection.transaction(async (session) => {
      const slot = await managedSlot(deps, user, id, session);
      requireSlotDate(slot, await lockTerm(deps, slot.termId, session), date);
      await requireRosterStudents(slot, studentIds, date, session);
      const filter = { instituteId, slotId: id, date };
      const existing = await academics.AttendanceRecord.find({
        ...filter, studentId: { $in: studentIds },
      }).session(session).lean();
      const byStudent = new Map(existing.map((record) => [record.studentId.toString(), record]));
      const changes = records.flatMap(({ studentId, status }) => {
        const previous = byStudent.get(studentId);
        if (previous?.status === status) return [];
        return [{ previous, status, studentId: recordId(studentId), entityId: previous?._id ?? new Types.ObjectId() }];
      });
      if (!changes.length) return;
      await academics.AttendanceRecord.bulkWrite(changes.map(({ entityId, studentId, status, previous }) => previous ? {
        updateOne: { filter: { _id: entityId, instituteId }, update: { $set: { status } } },
      } : {
        insertOne: { document: { ...filter, ...scope(slot), _id: entityId, studentId, status, isExtra: !!slot.extraDate } },
      }), { session });
      for (const { entityId, studentId } of changes) {
        await writeAudit(deps, res, 'attendance_updated', actorId, session, { entityId, studentId });
      }
      await enqueueLowAttendanceNotifications(deps, {
        termId: slot.termId, subjectId: slot.subjectId, isExtra: !!slot.extraDate,
        changes: changes.map(({ studentId, previous, status }) => ({ studentId, previousStatus: previous?.status, status })),
      }, session);
    });
    res.sendStatus(204);
  });

  router.get('/slots/:id/marks', async (req, res) => {
    const user = requireRole(res, 'admin', 'teacher');
    const query = parse(paginationSchema, req.query);
    const slot = await managedSlot(deps, user, recordId(req.params.id));
    const filter = { instituteId, slotId: slot._id };
    const [rows, total] = await Promise.all([
      academics.Mark.find(filter).sort({ assessedOn: -1, title: 1, _id: 1 })
        .skip(pageOffset(query)).limit(query.limit).lean(),
      academics.Mark.countDocuments(filter),
    ]);
    const response: AcademicPage<AcademicMark> = { items: await markResponses(deps, rows), ...query, total };
    res.json(response);
  });

  router.put('/slots/:id/marks', async (req, res) => {
    const user = requireRole(res, 'admin', 'teacher');
    const { studentId: student, title, assessedOn, score, maxScore } = parse(markWriteSchema, req.body);
    const studentId = recordId(student);
    const id = recordId(req.params.id);
    const row = await academics.connection.transaction(async (session) => {
      const slot = await managedSlot(deps, user, id, session);
      requireActiveSlotDate(slot, await lockTerm(deps, slot.termId, session), assessedOn);
      await requireRosterStudents(slot, [studentId], assessedOn, session);
      const filter = { instituteId, slotId: id, studentId, title, assessedOn };
      const existing = await academics.Mark.findOne(filter).session(session);
      if (existing?.score === score && existing.maxScore === maxScore) return existing;
      const mark = existing ?? new academics.Mark({ ...filter, ...scope(slot) });
      mark.set({ score, maxScore });
      await mark.save({ session });
      await writeAudit(deps, res, 'mark_updated', recordId(user.id), session, { entityId: mark._id, studentId });
      return mark;
    });
    const [mark] = await markResponses(deps, [row]);
    res.json(mark);
  });

  return router;
}
