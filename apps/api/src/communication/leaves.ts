import {
  campusLeaveChoicesSchema, campusLeaveReviewSchema, campusLeavesQuerySchema, campusLeaveWriteSchema,
  type CampusLeaveChoice, type CampusLeaveRequest,
} from '@instiora/shared';
import { Router } from 'express';
import type { ClientSession } from 'mongoose';
import { byId, lockTerm, pageOffset, parse, recordId, requireRecord, requireRole, weekdayOf } from '../academics/access.js';
import type { Enrollment, Term, TimetableSlot } from '../academics/models.js';
import { writeAudit } from '../auth/context.js';
import { AppError } from '../errors.js';
import type { Leave } from './models.js';
import type { CommunicationDependencies } from './router.js';

type DateRange = { startsOn: string; endsOn: string };
type Assignment = Pick<TimetableSlot, 'termId' | 'batchId' | 'subjectId'>;
const assignment = ({ termId, batchId, subjectId }: Assignment) => ({ termId, batchId, subjectId });
const assignmentKey = ({ termId, batchId, subjectId }: Assignment) => `${termId}/${batchId}/${subjectId}`;

function hasScheduledClass(dates: DateRange, term: Term, slot: TimetableSlot, enrollment: Enrollment) {
  const start = [term.startsOn, slot.activeFrom ?? '', enrollment.activeFrom ?? '']
    .reduce((latest, date) => date > latest ? date : latest, dates.startsOn);
  const end = dates.endsOn < term.endsOn ? dates.endsOn : term.endsOn;
  const classDate = new Date(`${start}T00:00:00Z`);
  classDate.setUTCDate(classDate.getUTCDate() + (slot.weekday - weekdayOf(start) + 7) % 7);
  const day = slot.extraDate ?? classDate.toISOString().slice(0, 10);
  return day >= start && day <= end && (!slot.inactiveFrom || day < slot.inactiveFrom)
    && (!enrollment.inactiveFrom || day < enrollment.inactiveFrom);
}

function response(row: Leave, includePrivateDetails: boolean): CampusLeaveRequest {
  const { _id, slotId, teacherName, subjectName, termName, studentId, studentName, startsOn, endsOn, reason, status, createdAt, reviewedAt, reviewNote } = row;
  return {
    id: _id.toString(), slotId: slotId.toString(), teacherName, subjectName, termName,
    studentId: studentId.toString(), studentName, startsOn, endsOn, status,
    submittedAt: createdAt.toISOString(), reviewedAt: reviewedAt?.toISOString(),
    ...(includePrivateDetails && { reason, reviewNote }),
  };
}

export function createCampusLeaveRouter(deps: CommunicationDependencies) {
  const router = Router();
  const { academics, communication: { Leave, connection }, models, instituteId } = deps;

  async function classNames(slot: TimetableSlot, term: Term, session: ClientSession): Promise<CampusLeaveChoice> {
    const teacher = requireRecord(await models.User.findOne({
      instituteId, _id: slot.teacherId, role: 'teacher', active: true,
    }).select('displayName').session(session).lean(), 'Teacher');
    const subject = requireRecord(await academics.Subject.findOne({ instituteId, _id: slot.subjectId })
      .select('name').session(session).lean(), 'Subject');
    return { slotId: slot._id.toString(), teacherName: teacher.displayName, subjectName: subject.name, termName: term.name };
  }

  router.get('/leaves/choices', async (req, res) => {
    const student = requireRole(res, 'student');
    const { startsOn, endsOn, ...query } = parse(campusLeaveChoicesSchema, req.query);
    const terms = byId(await academics.Term.find({ instituteId, startsOn: { $lte: endsOn }, endsOn: { $gte: startsOn } }).lean());
    const enrollments = await academics.Enrollment.find({
      instituteId, studentId: recordId(student.id), termId: { $in: [...terms.values()].map(({ _id }) => _id) },
      $and: [
        { $or: [{ activeFrom: { $exists: false } }, { activeFrom: { $lte: endsOn } }] },
        { $or: [{ inactiveFrom: { $exists: false } }, { inactiveFrom: { $gt: startsOn } }] },
      ],
    }).lean();
    if (enrollments.length === 0) { res.json({ ...query, items: [], total: 0 }); return; }

    const enrollmentsByAssignment = new Map<string, [Enrollment, ...Enrollment[]]>();
    for (const enrollment of enrollments) {
      const key = assignmentKey(enrollment);
      const rows = enrollmentsByAssignment.get(key);
      if (rows) rows.push(enrollment);
      else enrollmentsByAssignment.set(key, [enrollment]);
    }
    const slots = await academics.TimetableSlot.find({
      instituteId, $or: [...enrollmentsByAssignment.values()].map(([first]) => assignment(first)),
    }).sort({ weekday: 1, startTime: 1, _id: 1 }).lean();
    const [teachers, subjects] = await Promise.all([
      models.User.find({ instituteId, role: 'teacher', active: true, _id: { $in: slots.map(({ teacherId }) => teacherId) } }).select('displayName').lean(),
      academics.Subject.find({ instituteId, _id: { $in: slots.map(({ subjectId }) => subjectId) } }).select('name').lean(),
    ]);
    const teacherById = byId(teachers);
    const subjectById = byId(subjects);
    const choices = new Map<string, CampusLeaveChoice>();
    for (const slot of slots) {
      const key = `${assignmentKey(slot)}/${slot.teacherId}`;
      const term = terms.get(slot.termId.toString());
      const teacher = teacherById.get(slot.teacherId.toString());
      const subject = subjectById.get(slot.subjectId.toString());
      if (!term || !teacher || !subject || choices.has(key)) continue;
      const enrolled = enrollmentsByAssignment.get(assignmentKey(slot))?.some((enrollment) =>
        hasScheduledClass({ startsOn, endsOn }, term, slot, enrollment));
      if (enrolled) choices.set(key, { slotId: slot._id.toString(), teacherName: teacher.displayName, subjectName: subject.name, termName: term.name });
    }
    const start = pageOffset(query);
    res.json({ ...query, items: [...choices.values()].slice(start, start + query.limit), total: choices.size });
  });

  router.get('/leaves', async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher', 'student');
    const { status, ...query } = parse(campusLeavesQuerySchema, req.query);
    const actorId = recordId(actor.id);
    const ownership = actor.role === 'teacher' ? { teacherId: actorId } : actor.role === 'student' ? { studentId: actorId } : {};
    const filter = { instituteId, ...ownership, ...(status && { status }) };
    const results = Leave.find(filter).sort({ createdAt: -1, _id: -1 }).skip(pageOffset(query)).limit(query.limit);
    if (actor.role === 'admin') results.select('-reason -reviewNote');
    const [rows, total] = await Promise.all([results.lean(), Leave.countDocuments(filter)]);
    res.json({ ...query, items: rows.map((row) => response(row, actor.role !== 'admin')), total });
  });

  router.post('/leaves', async (req, res) => {
    const student = requireRole(res, 'student');
    const { slotId, ...datesAndReason } = parse(campusLeaveWriteSchema, req.body);
    const studentId = recordId(student.id);
    const slotObjectId = recordId(slotId);
    const row = await connection.transaction(async (session) => {
      const slot = requireRecord(await academics.TimetableSlot.findOneAndUpdate(
        { instituteId, _id: slotObjectId }, { $inc: { revision: 1 } }, { session, new: true, timestamps: false },
      ).lean(), 'Class');
      const term = await lockTerm(deps, slot.termId, session);
      const enrollments = await academics.Enrollment.find({ instituteId, studentId, ...assignment(slot) }).session(session).lean();
      if (!enrollments.some((enrollment) => hasScheduledClass(datesAndReason, term, slot, enrollment))) {
        throw new AppError(404, 'NOT_FOUND', 'No enrolled class with this teacher falls within the requested dates.');
      }
      const { teacherName, subjectName, termName } = await classNames(slot, term, session);
      const leave = new Leave({
        instituteId, studentId, studentName: student.displayName, teacherId: slot.teacherId, slotId: slotObjectId,
        teacherName, subjectName, termName, ...datesAndReason, status: 'pending',
      });
      await leave.save({ session });
      await writeAudit(deps, res, 'campus_leave_submitted', studentId, session, { entityId: leave._id, studentId });
      return leave;
    });
    res.status(201).json(response(row, true));
  });

  router.post('/leaves/:id/review', async (req, res) => {
    const teacher = requireRole(res, 'teacher');
    const { status, note } = parse(campusLeaveReviewSchema, req.body);
    const id = recordId(req.params.id);
    const teacherId = recordId(teacher.id);
    const filter = { instituteId, _id: id, teacherId };
    const row = await connection.transaction(async (session) => {
      const updated = await Leave.findOneAndUpdate(
        { ...filter, status: 'pending' }, { $set: { status, reviewedAt: new Date(), reviewNote: note } }, { session, new: true },
      ).lean();
      if (!updated) {
        requireRecord(await Leave.exists(filter).session(session), 'Leave request');
        throw new AppError(409, 'CONFLICT', 'This leave request has already been reviewed.');
      }
      await writeAudit(deps, res, 'campus_leave_reviewed', teacherId, session, { entityId: id, studentId: updated.studentId });
      return updated;
    });
    res.json(response(row, true));
  });

  return router;
}
