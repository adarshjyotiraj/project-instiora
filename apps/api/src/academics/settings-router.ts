import {
  batchSchema, paginationSchema, subjectSchema, termSchema, type AcademicPage, type AuthUser,
} from '@instiora/shared';
import { Router } from 'express';
import type { Model, PipelineStage, SortOrder, Types } from 'mongoose';
import type { z, ZodType } from 'zod';
import { AppError } from '../errors.js';
import {
  batchResponse, hasUpcomingClass, lockScheduleWrite, lockTerm, pageOffset, parse, recordId, requireActiveTeachers,
  requireRecord, requireRole, subjectResponse, termResponse, todayInTimeZone, uniqueWrite, upcomingSlotFilter,
  type AcademicDependencies,
} from './access.js';

export function createAcademicSettingsRouter(deps: AcademicDependencies) {
  const router = Router();
  const { academics, instituteId } = deps;

  async function updateTerm(id: Types.ObjectId, input: z.infer<typeof termSchema>, actor: AuthUser) {
    return academics.connection.transaction(async (session) => {
      await lockScheduleWrite(deps, actor, session);
      const current = await lockTerm(deps, id, session);
      const { startsOn, endsOn } = input;
      const today = todayInTimeZone(deps.timeZone);
      if (endsOn >= today && (startsOn < current.startsOn || endsOn > current.endsOn)) {
        const slots = await academics.TimetableSlot.find({ instituteId, termId: id, ...upcomingSlotFilter(today) })
          .select('teacherId weekday activeFrom inactiveFrom extraDate').session(session).lean();
        const teachers = new Map<string, Types.ObjectId>();
        for (const slot of slots) {
          if (hasUpcomingClass(slot, input, today)) teachers.set(slot.teacherId.toString(), slot.teacherId);
        }
        await requireActiveTeachers(deps, [...teachers.values()], session);
      }
      if (startsOn > current.startsOn || endsOn < current.endsOn) {
        const outsideTerm = (...fields: string[]) => ({
          instituteId, termId: id, $or: fields.flatMap((field) => [
            { [field]: { $lt: startsOn } }, { [field]: { $gt: endsOn } },
          ]),
        });
        if (await academics.TimetableSlot.exists(outsideTerm('extraDate')).session(session) ||
            await academics.AttendanceRecord.exists(outsideTerm('date')).session(session) ||
            await academics.Mark.exists(outsideTerm('assessedOn')).session(session)) {
          throw new AppError(409, 'CONFLICT', 'The new term dates would exclude existing extra lectures, attendance, or marks.');
        }
        const outsidePeriod = outsideTerm('activeFrom', 'inactiveFrom');
        if (await academics.Enrollment.exists(outsidePeriod).session(session) ||
            await academics.TimetableSlot.exists(outsidePeriod).session(session)) {
          throw new AppError(409, 'CONFLICT', 'The new term dates would exclude an enrollment or class eligibility date.');
        }
      }
      if (startsOn < current.startsOn) {
        // Rows without an explicit start all become eligible on the newly added first day.
        const implicitStart = { instituteId, termId: id, activeFrom: { $exists: false } };
        const findDuplicate = (...fields: string[]): PipelineStage[] => [
          { $group: { _id: fields.map((field) => `$${field}`), count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } },
          { $limit: 1 },
        ];
        const [slotConflict] = await academics.TimetableSlot.aggregate([
          { $match: { ...implicitStart, extraDate: { $exists: false } } },
          ...findDuplicate('batchId', 'subjectId', 'weekday', 'startTime'),
        ]).session(session);
        const [enrollmentConflict] = await academics.Enrollment.aggregate([
          { $match: implicitStart }, ...findDuplicate('studentId', 'subjectId'),
        ]).session(session);
        if (slotConflict || enrollmentConflict) {
          throw new AppError(409, 'CONFLICT', 'The earlier term start would cause classes or enrollments to overlap.');
        }
      }
      return academics.Term.findOneAndUpdate(
        { _id: id, instituteId }, { $set: input }, { session, new: true, runValidators: true },
      ).lean().exec();
    });
  }

  function catalog<T extends { instituteId: Types.ObjectId }, Input extends object, Output>(
    path: string, model: Model<T>, schema: ZodType<Input>,
    serialize: (record: T) => Output, sort: Record<string, SortOrder>, label: string, conflict: string,
    update: (id: Types.ObjectId, input: Input, actor: AuthUser) => Promise<T | null> = (id, input) => model.findOneAndUpdate(
      { _id: id, instituteId }, { $set: input }, { new: true, runValidators: true },
    ).exec(),
  ) {
    router.get(path, async (req, res) => {
      requireRole(res, 'admin');
      const query = parse(paginationSchema, req.query);
      const filter = { instituteId };
      const [rows, total] = await Promise.all([
        model.find(filter).sort(sort).skip(pageOffset(query)).limit(query.limit),
        model.countDocuments(filter),
      ]);
      const response: AcademicPage<Output> = { items: rows.map(serialize), ...query, total };
      res.json(response);
    });

    router.post(path, async (req, res) => {
      requireRole(res, 'admin');
      const input = parse(schema, req.body);
      const row = await uniqueWrite(() => model.create({ ...input, instituteId }), conflict);
      res.status(201).json(serialize(row));
    });

    router.patch(`${path}/:id`, async (req, res) => {
      const actor = requireRole(res, 'admin');
      const input = parse(schema, req.body);
      const id = recordId(req.params.id);
      const row = await uniqueWrite(() => update(id, input, actor), conflict);
      res.json(serialize(requireRecord(row, label)));
    });
  }

  catalog('/terms', academics.Term, termSchema, termResponse,
    { startsOn: -1, name: 1, _id: 1 }, 'Term', 'A term with this name already exists.', updateTerm);
  catalog('/batches', academics.Batch, batchSchema, batchResponse,
    { course: 1, year: 1, semester: 1, section: 1, _id: 1 }, 'Batch', 'This batch already exists.');
  catalog('/subjects', academics.Subject, subjectSchema, subjectResponse,
    { code: 1, _id: 1 }, 'Subject', 'A subject with this code already exists.');

  return router;
}
