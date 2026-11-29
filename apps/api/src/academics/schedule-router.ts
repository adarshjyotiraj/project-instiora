import {
  academicEndSchema, extraSlotSchema, slotPageQuerySchema, slotSchema, slotUpdateSchema,
  type AcademicPage, type AcademicSlot, type AuthUser,
} from '@instiora/shared';
import { Router } from 'express';
import type { ClientSession, FilterQuery, Types } from 'mongoose';
import { z } from 'zod';
import { AppError } from '../errors.js';
import {
  activeOn, findTerm, hasUpcomingClass, lockScheduleWrite, lockTerm, overlappingPeriod, pageOffset, parse, recordId,
  requireActivePeriod, requireActiveTeachers, requireRecord,
  requireRole, requireTermDate, slotResponses, slotSort,
  todayInTimeZone, uniqueWrite, weekdayOf,
  type AcademicDependencies,
} from './access.js';
import type { Term, TimetableSlot } from './models.js';

type SlotInput = z.infer<typeof slotSchema>;

export async function managedSlot(
  deps: AcademicDependencies, user: AuthUser, id: Types.ObjectId, session?: ClientSession,
) {
  return findSlot(deps, id, { session, teacherId: user.role === 'teacher' ? user.id : undefined });
}

export async function findSlot(
  { academics, instituteId }: AcademicDependencies,
  id: Types.ObjectId,
  { session, teacherId }: { session?: ClientSession; teacherId?: string } = {},
) {
  const filter = { instituteId, _id: id, ...(teacherId && { teacherId }) };
  // Touch the slot before a transactional write so edits cannot race a change of teacher or scope.
  const query = session
    ? academics.TimetableSlot.findOneAndUpdate(filter, { $inc: { revision: 1 } }, { session, new: true, timestamps: false })
    : academics.TimetableSlot.findOne(filter);
  return requireRecord(await query.lean(), 'Timetable slot');
}

export function requireActiveSlotDate(slot: TimetableSlot, term: Term, date: string) {
  requireTermDate(term, date);
  if ((slot.activeFrom && date < slot.activeFrom) || (slot.inactiveFrom && date >= slot.inactiveFrom)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'This class is inactive on that date.');
  }
}

export function requireSlotDate(slot: TimetableSlot, term: Term, date: string) {
  requireActiveSlotDate(slot, term, date);
  const scheduled = slot.extraDate ? slot.extraDate === date : slot.weekday === weekdayOf(date);
  if (!scheduled) {
    throw new AppError(400, 'VALIDATION_ERROR', 'This class is not scheduled for that date.');
  }
}

export function createAcademicScheduleRouter(deps: AcademicDependencies) {
  const router = Router();
  const { academics, instituteId, models } = deps;
  const slotConflict = 'A slot for this class already starts at this time.';

  async function validateSlot(input: Omit<SlotInput, 'activeFrom'>, session: ClientSession) {
    const term = await lockTerm(deps, input.termId, session);
    requireRecord(await academics.Batch.exists({ instituteId, _id: input.batchId }).session(session), 'Batch');
    requireRecord(await academics.Subject.exists({ instituteId, _id: input.subjectId }).session(session), 'Subject');
    requireRecord(await models.User.exists({
      instituteId, _id: input.teacherId, role: 'teacher', active: true,
    }).session(session), 'Teacher');
    return term;
  }

  async function requireNoRecurringOverlap(
    term: Term, slot: Pick<SlotInput | TimetableSlot, 'batchId' | 'subjectId' | 'weekday' | 'startTime' | 'activeFrom'> &
      Pick<TimetableSlot, 'inactiveFrom'>,
    session: ClientSession, id?: Types.ObjectId,
  ) {
    const { batchId, subjectId, weekday, startTime } = slot;
    const conflict = await academics.TimetableSlot.exists({
      instituteId, termId: term._id, batchId, subjectId, weekday, startTime, extraDate: { $exists: false },
      ...(id && { _id: { $ne: id } }), ...overlappingPeriod(term, slot),
    }).session(session);
    if (conflict) {
      throw new AppError(409, 'CONFLICT', slotConflict);
    }
  }

  router.get('/slots', async (req, res) => {
    const user = requireRole(res, 'student', 'teacher', 'admin');
    const { termId, batchId, subjectId, date, ...query } = parse(slotPageQuerySchema, req.query);
    const term = termId ? await findTerm(deps, termId) : undefined;
    const filter: FilterQuery<TimetableSlot> = { instituteId };
    if (term) filter.termId = term._id;
    if (batchId) filter.batchId = recordId(batchId);
    if (subjectId) filter.subjectId = recordId(subjectId);
    if (date) {
      const terms = await academics.Term.find({
        instituteId, ...(filter.termId ? { _id: filter.termId } : {}),
        startsOn: { $lte: date }, endsOn: { $gte: date },
      }).select({ _id: 1 }).lean();
      filter.termId = { $in: terms.map(({ _id }) => _id) };
      filter.$or = [{ extraDate: date }, { extraDate: { $exists: false }, weekday: weekdayOf(date) }];
      filter.$and = activeOn(date).$and;
    }
    if (user.role === 'teacher') filter.teacherId = recordId(user.id);
    const sort = date ? slotSort : { weekday: 1, ...slotSort } as const;
    let rows: TimetableSlot[];
    let total: number;
    if (user.role === 'student') {
      let referenceDate = date ?? todayInTimeZone(deps.timeZone);
      if (!date && term) {
        if (referenceDate < term.startsOn) referenceDate = term.startsOn;
        if (referenceDate > term.endsOn) referenceDate = term.endsOn;
      }
      if (!date) filter.$or = [{ extraDate: { $exists: true } }, activeOn(referenceDate)];
      const enrollmentEligibility = date ? activeOn(date) : {
        $and: [
          { $or: [{ activeFrom: { $exists: false } }, { $expr: { $lte: ['$activeFrom', '$$classDate'] } }] },
          { $or: [{ inactiveFrom: { $exists: false } }, { $expr: { $gt: ['$inactiveFrom', '$$classDate'] } }] },
        ],
      };
      const [result] = await academics.TimetableSlot.aggregate<{ slots: TimetableSlot[]; count: { total: number }[] }>([
        { $match: filter },
        { $lookup: {
          from: academics.Enrollment.collection.name,
          let: { term: '$termId', batch: '$batchId', subject: '$subjectId', classDate: { $ifNull: ['$extraDate', referenceDate] } },
          pipeline: [
            { $match: {
              instituteId, studentId: recordId(user.id),
              ...enrollmentEligibility,
              $expr: { $and: [
                { $eq: ['$termId', '$$term'] }, { $eq: ['$batchId', '$$batch'] }, { $eq: ['$subjectId', '$$subject'] },
              ] },
            } },
            { $project: { _id: 1 } },
            { $limit: 1 },
          ],
          as: 'enrolled',
        } },
        { $match: { 'enrolled.0': { $exists: true } } },
        { $facet: {
          slots: [{ $sort: sort }, { $skip: pageOffset(query) }, { $limit: query.limit }, { $unset: 'enrolled' }],
          count: [{ $count: 'total' }],
        } },
      ]);
      rows = result?.slots ?? [];
      total = result?.count[0]?.total ?? 0;
    } else {
      [rows, total] = await Promise.all([
        academics.TimetableSlot.find(filter).sort(sort).skip(pageOffset(query)).limit(query.limit).lean(),
        academics.TimetableSlot.countDocuments(filter),
      ]);
    }
    const response: AcademicPage<AcademicSlot> = { items: await slotResponses(deps, rows), ...query, total };
    res.json(response);
  });

  router.post('/slots', async (req, res) => {
    const user = requireRole(res, 'admin');
    const input = parse(slotSchema, req.body);
    const slot = await academics.connection.transaction(async (session) => {
      await lockScheduleWrite(deps, user, session);
      const term = await validateSlot(input, session);
      requireActivePeriod(term, input);
      await requireNoRecurringOverlap(term, input, session);
      const [row] = await academics.TimetableSlot.create([{ instituteId, ...input }], { session });
      return row!;
    });
    const [response] = await slotResponses(deps, [slot]);
    res.status(201).json(response);
  });

  router.patch('/slots/:id', async (req, res) => {
    const user = requireRole(res, 'admin');
    const { activeFrom, ...input } = parse(slotUpdateSchema, req.body);
    const id = recordId(req.params.id);
    const slot = await uniqueWrite(() => academics.connection.transaction(async (session) => {
      await lockScheduleWrite(deps, user, session);
      const current = await managedSlot(deps, user, id, session);
      const term = await validateSlot(input, session);
      const start = activeFrom === undefined ? current.activeFrom : activeFrom ?? undefined;
      if (current.extraDate) {
        if (start) throw new AppError(400, 'VALIDATION_ERROR', 'Extra lectures already have a scheduled date.');
        requireTermDate(term, current.extraDate);
        if (input.weekday !== weekdayOf(current.extraDate)) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Choose the weekday of the extra lecture.');
        }
      } else {
        const proposed = { ...input, activeFrom: start, inactiveFrom: current.inactiveFrom };
        requireActivePeriod(term, proposed);
        await requireNoRecurringOverlap(term, proposed, session, id);
      }
      const scheduleChanged = !current.termId.equals(input.termId) || !current.batchId.equals(input.batchId) ||
        !current.subjectId.equals(input.subjectId) || current.weekday !== input.weekday;
      if (scheduleChanged) {
        const attendance = await academics.AttendanceRecord.exists({ instituteId, slotId: id }).session(session);
        const mark = await academics.Mark.exists({ instituteId, slotId: id }).session(session);
        if (attendance || mark) {
          throw new AppError(409, 'CONFLICT', 'This slot has attendance or marks. Create a new slot to change its schedule.');
        }
      }
      if (start && start !== current.activeFrom) {
        const filter = { instituteId, slotId: id };
        if (await academics.AttendanceRecord.exists({ ...filter, date: { $lt: start } }).session(session) ||
            await academics.Mark.exists({ ...filter, assessedOn: { $lt: start } }).session(session)) {
          throw new AppError(409, 'CONFLICT', 'Choose a start date on or before this slot’s saved attendance and marks.');
        }
      }
      const unset = {
        ...(input.room === undefined && { room: '' }),
        ...(activeFrom === null && { activeFrom: '' }),
      };
      return requireRecord(await academics.TimetableSlot.findOneAndUpdate(
        { instituteId, _id: id },
        { $set: { ...input, ...(start && { activeFrom: start }) }, $unset: unset },
        { session, new: true, runValidators: true },
      ).lean(), 'Timetable slot');
    }), slotConflict);
    const [response] = await slotResponses(deps, [slot]);
    res.json(response);
  });

  router.patch('/slots/:id/retirement', async (req, res) => {
    const user = requireRole(res, 'admin');
    const { inactiveFrom } = parse(academicEndSchema, req.body);
    const id = recordId(req.params.id);
    const slot = await academics.connection.transaction(async (session) => {
      await lockScheduleWrite(deps, user, session);
      const current = await managedSlot(deps, user, id, session);
      if (current.extraDate) throw new AppError(400, 'VALIDATION_ERROR', 'Only recurring slots can be retired.');
      const term = await lockTerm(deps, current.termId, session);
      const proposed = { ...current, inactiveFrom: inactiveFrom ?? undefined };
      requireActivePeriod(term, proposed);
      if (hasUpcomingClass(proposed, term, todayInTimeZone(deps.timeZone))) {
        await requireActiveTeachers(deps, [current.teacherId], session);
      }
      await requireNoRecurringOverlap(term, proposed, session, id);
      if (inactiveFrom !== null) {
        const filter = { instituteId, slotId: id };
        if (await academics.AttendanceRecord.exists({ ...filter, date: { $gte: inactiveFrom } }).session(session) ||
            await academics.Mark.exists({ ...filter, assessedOn: { $gte: inactiveFrom } }).session(session)) {
          throw new AppError(409, 'CONFLICT', 'Choose a retirement date after this slot’s saved attendance and marks.');
        }
      }
      const update = inactiveFrom === null ? { $unset: { inactiveFrom: '' } } : { $set: { inactiveFrom } };
      return requireRecord(await academics.TimetableSlot.findOneAndUpdate(
        { instituteId, _id: id }, update, { session, new: true, runValidators: true },
      ).lean(), 'Timetable slot');
    });
    const [response] = await slotResponses(deps, [slot]);
    res.json(response);
  });

  router.post('/slots/:id/extra', async (req, res) => {
    const user = requireRole(res, 'admin', 'teacher');
    const { date, startTime, endTime } = parse(extraSlotSchema, req.body);
    const id = recordId(req.params.id);
    const row = await uniqueWrite(() => academics.connection.transaction(async (session) => {
      await lockScheduleWrite(deps, user, session);
      const parent = await managedSlot(deps, user, id, session);
      const { termId, batchId, subjectId, teacherId, room } = parent;
      const term = await lockTerm(deps, termId, session);
      requireActiveSlotDate(parent, term, date);
      if (date >= todayInTimeZone(deps.timeZone)) await requireActiveTeachers(deps, [teacherId], session);
      const [slot] = await academics.TimetableSlot.create([{
        instituteId, termId, batchId, subjectId, teacherId, room,
        weekday: weekdayOf(date), startTime, endTime, extraDate: date,
      }], { session });
      return slot!;
    }), slotConflict);
    const [response] = await slotResponses(deps, [row]);
    res.status(201).json(response);
  });

  return router;
}
