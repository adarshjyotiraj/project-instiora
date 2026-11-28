import { academicEndSchema, enrollmentPageQuerySchema, enrollmentSchema, type AcademicEnrollment, type AcademicPage } from '@instiora/shared';
import { Router } from 'express';
import type { ClientSession } from 'mongoose';
import { AppError } from '../errors.js';
import {
  batchName, byId, lockTerm, overlappingPeriod, pageOffset, parse, recordId, requireActivePeriod, requireRecord, requireRole, uniqueWrite,
  type AcademicDependencies,
} from './access.js';
import type { Enrollment, Term } from './models.js';

export function createAcademicEnrollmentsRouter(deps: AcademicDependencies) {
  const router = Router();
  const { academics, models, instituteId } = deps;

  async function requireNoOverlap(
    term: Term, studentId: Enrollment['studentId'], subjectId: Enrollment['subjectId'],
    period: Pick<Enrollment, 'activeFrom' | 'inactiveFrom'>, session: ClientSession,
  ) {
    const conflict = await academics.Enrollment.exists({
      instituteId, studentId, subjectId, termId: term._id,
      ...overlappingPeriod(term, period),
    }).session(session);
    if (conflict) {
      throw new AppError(409, 'CONFLICT', 'This student already has an overlapping enrollment for this subject.');
    }
  }

  async function responses(enrollments: Enrollment[]): Promise<AcademicEnrollment[]> {
    if (enrollments.length === 0) return [];
    const [students, terms, batches, subjects] = await Promise.all([
      models.User.find({ instituteId, _id: { $in: enrollments.map(({ studentId }) => studentId) } })
        .select({ displayName: 1 }).lean(),
      academics.Term.find({ instituteId, _id: { $in: enrollments.map(({ termId }) => termId) } }).lean(),
      academics.Batch.find({ instituteId, _id: { $in: enrollments.map(({ batchId }) => batchId) } }).lean(),
      academics.Subject.find({ instituteId, _id: { $in: enrollments.map(({ subjectId }) => subjectId) } }).lean(),
    ]);
    const studentById = byId(students);
    const termById = byId(terms);
    const batchById = byId(batches);
    const subjectById = byId(subjects);
    return enrollments.map((row) => {
      const { studentId, termId, batchId, subjectId } = {
        studentId: row.studentId.toString(), termId: row.termId.toString(),
        batchId: row.batchId.toString(), subjectId: row.subjectId.toString(),
      };
      const batch = batchById.get(batchId);
      const subject = subjectById.get(subjectId);
      return {
        id: row._id.toString(), studentId, termId, batchId, subjectId, activeFrom: row.activeFrom, inactiveFrom: row.inactiveFrom,
        studentName: studentById.get(studentId)?.displayName ?? 'Unknown student',
        termName: termById.get(termId)?.name ?? 'Unknown term',
        batchName: batch ? batchName(batch) : 'Unknown batch',
        subjectName: subject?.name ?? 'Unknown subject',
        subjectCode: subject?.code ?? '',
      };
    });
  }

  router.get('/enrollments', async (req, res) => {
    requireRole(res, 'admin');
    const { page, limit, ...fields } = parse(enrollmentPageQuerySchema, req.query);
    const filter = { instituteId, ...fields };
    const [rows, total] = await Promise.all([
      academics.Enrollment.find(filter).sort({ _id: 1 }).skip(pageOffset({ page, limit })).limit(limit).lean(),
      academics.Enrollment.countDocuments(filter),
    ]);
    const response: AcademicPage<AcademicEnrollment> = { items: await responses(rows), page, limit, total };
    res.json(response);
  });

  router.post('/enrollments', async (req, res) => {
    requireRole(res, 'admin');
    const input = parse(enrollmentSchema, req.body);
    const studentId = recordId(input.studentId);
    const batchId = recordId(input.batchId);
    const subjectId = recordId(input.subjectId);
    const row = await uniqueWrite(() => academics.connection.transaction(async (session) => {
      const term = await lockTerm(deps, input.termId, session);
      requireActivePeriod(term, input);
      requireRecord(await models.User.exists({ _id: studentId, instituteId, role: 'student', active: true }).session(session), 'Student');
      requireRecord(await academics.Batch.exists({ _id: batchId, instituteId }).session(session), 'Batch');
      requireRecord(await academics.Subject.exists({ _id: subjectId, instituteId }).session(session), 'Subject');
      await requireNoOverlap(term, studentId, subjectId, input, session);
      const [enrollment] = await academics.Enrollment.create([{ instituteId, ...input }], { session });
      return enrollment!;
    }), 'This student already has this assignment.');
    const [enrollment] = await responses([row]);
    res.status(201).json(enrollment);
  });

  router.patch('/enrollments/:id/end', async (req, res) => {
    requireRole(res, 'admin');
    const { inactiveFrom } = parse(academicEndSchema, req.body);
    const filter = { _id: recordId(req.params.id), instituteId };
    const row = await academics.connection.transaction(async (session) => {
      const current = requireRecord(await academics.Enrollment.findOne(filter).session(session).lean(), 'Enrollment');
      const { termId, batchId, subjectId, studentId, activeFrom } = current;
      const term = await lockTerm(deps, termId, session);
      requireActivePeriod(term, { activeFrom, inactiveFrom: inactiveFrom ?? undefined });
      if (inactiveFrom && (!current.inactiveFrom || inactiveFrom < current.inactiveFrom)) {
        const scope = { instituteId, termId, batchId, subjectId, studentId };
        const newlyInactive = { $gte: inactiveFrom, ...(current.inactiveFrom && { $lt: current.inactiveFrom }) };
        if (await academics.AttendanceRecord.exists({ ...scope, date: newlyInactive }).session(session) ||
            await academics.Mark.exists({ ...scope, assessedOn: newlyInactive }).session(session)) {
          throw new AppError(409, 'CONFLICT', 'Choose a date after the saved attendance and marks for this enrollment.');
        }
      }
      if (current.inactiveFrom && (!inactiveFrom || inactiveFrom > current.inactiveFrom)) {
        // Start at the old cutoff so the enrollment's existing dates are excluded from the check.
        await requireNoOverlap(term, studentId, subjectId, {
          activeFrom: current.inactiveFrom, inactiveFrom: inactiveFrom ?? undefined,
        }, session);
      }
      return requireRecord(await academics.Enrollment.findOneAndUpdate(filter,
        inactiveFrom ? { $set: { inactiveFrom } } : { $unset: { inactiveFrom: '' } },
        { session, new: true, runValidators: true },
      ).lean(), 'Enrollment');
    });
    const [enrollment] = await responses([row]);
    res.json(enrollment);
  });

  return router;
}
