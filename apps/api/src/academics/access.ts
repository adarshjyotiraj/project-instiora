import {
  objectIdSchema, type AcademicBatch, type AcademicSlot, type AcademicSubject, type AcademicTerm,
  type AuthUser, type Role,
} from '@instiora/shared';
import type { Response } from 'express';
import { Types, type ClientSession } from 'mongoose';
import { lockIdentityPolicy, unauthenticated, type SessionDependencies } from '../auth/context.js';
import { AppError } from '../errors.js';
import type { NotificationModels } from '../notifications/models.js';
import type { AcademicModels, Batch, Subject, Term, TimetableSlot } from './models.js';

export interface AcademicDependencies extends SessionDependencies {
  academics: AcademicModels;
  notifications?: NotificationModels;
  timeZone: string;
}

export function parse<T>(schema: {
  safeParse(input: unknown): { success: true; data: T } | { success: false; error: { issues: { message: string }[] } };
}, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(400, 'VALIDATION_ERROR', result.error.issues[0]?.message ?? 'Enter valid values and try again.');
  }
  return result.data;
}

export function recordId(input: unknown) {
  return new Types.ObjectId(parse(objectIdSchema, input));
}

export function requireRole(res: Response, ...roles: Role[]): AuthUser {
  const user = res.locals.user as AuthUser;
  if (!roles.includes(user.role)) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have access to this resource.');
  }
  return user;
}

export function requireRecord<T>(record: T | null, label: string): T {
  if (!record) throw new AppError(404, 'NOT_FOUND', `${label} was not found.`);
  return record;
}

export async function uniqueWrite<T>(write: () => Promise<T>, message: string): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
      throw new AppError(409, 'CONFLICT', message);
    }
    throw error;
  }
}

export async function findTerm(
  { academics, instituteId }: AcademicDependencies, termId: string | Types.ObjectId, session?: ClientSession,
) {
  const query = academics.Term.findOne({ _id: termId, instituteId }).lean();
  if (session) query.session(session);
  return requireRecord(await query, 'Term');
}

export async function lockTerm(
  { academics, instituteId }: AcademicDependencies, termId: string | Types.ObjectId, session: ClientSession,
) {
  // Make term edits and dated writes conflict so a retry checks the committed date bounds.
  return requireRecord(await academics.Term.findOneAndUpdate(
    { _id: termId, instituteId }, { $inc: { revision: 1 } }, { session, new: true, timestamps: false },
  ).lean(), 'Term');
}

export async function lockScheduleWrite(deps: AcademicDependencies, actor: AuthUser, session: ClientSession) {
  // Timetable writes and role changes must both take this lock before inspecting their assignments.
  await lockIdentityPolicy(deps, session);
  const valid = await deps.models.User.exists({
    instituteId: deps.instituteId, _id: actor.id, role: actor.role, active: true,
  }).session(session);
  if (!valid) throw unauthenticated();
}

export async function requireActiveTeachers(deps: AcademicDependencies, teacherIds: readonly Types.ObjectId[], session: ClientSession) {
  if (!teacherIds.length) return;
  const count = await deps.models.User.countDocuments({
    instituteId: deps.instituteId, _id: { $in: teacherIds }, role: 'teacher', active: true,
  }).session(session);
  if (count !== teacherIds.length) {
    throw new AppError(409, 'ACTIVE_TEACHER_REQUIRED', 'Assign an active teacher before scheduling upcoming classes.');
  }
}

export function todayInTimeZone(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone, calendar: 'iso8601', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}

export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay() || 7;
}

export function upcomingSlotFilter(today: string) {
  return { $or: [
    { extraDate: { $gte: today } },
    { extraDate: { $exists: false }, $or: [{ inactiveFrom: { $exists: false } }, { inactiveFrom: { $gt: today } }] },
  ] };
}

export function hasUpcomingClass(
  slot: Pick<TimetableSlot, 'activeFrom' | 'inactiveFrom' | 'extraDate' | 'weekday'>,
  term: Pick<Term, 'startsOn' | 'endsOn'>,
  today: string,
) {
  const { activeFrom = term.startsOn, inactiveFrom, extraDate, weekday } = slot;
  const firstDay = [today, term.startsOn, activeFrom].sort().at(-1)!;
  const occurrence = extraDate ?? new Date(Date.parse(`${firstDay}T00:00:00Z`) +
    ((weekday - weekdayOf(firstDay) + 7) % 7) * 86_400_000).toISOString().slice(0, 10);
  return occurrence >= firstDay && occurrence <= term.endsOn && (!inactiveFrom || occurrence < inactiveFrom);
}

export function activeOn(date: string) {
  return { $and: [
    { $or: [{ activeFrom: { $exists: false } }, { activeFrom: { $lte: date } }] },
    { $or: [{ inactiveFrom: { $exists: false } }, { inactiveFrom: { $gt: date } }] },
  ] };
}

export function requireTermDate(term: Term, date: string) {
  if (date < term.startsOn || date > term.endsOn) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Choose a date within the term.');
  }
}

type ActivePeriod = { activeFrom?: string; inactiveFrom?: string };

export function requireActivePeriod(term: Term, { activeFrom, inactiveFrom }: ActivePeriod) {
  if (activeFrom) requireTermDate(term, activeFrom);
  if (inactiveFrom) {
    requireTermDate(term, inactiveFrom);
    if (inactiveFrom < (activeFrom ?? term.startsOn)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'The first inactive date must be on or after the first active date.');
    }
  }
}

// Compare half-open intervals in the same term, where an absent end includes the last day.
export function overlappingPeriod(term: Term, { activeFrom, inactiveFrom }: ActivePeriod) {
  const firstDay = activeFrom ?? term.startsOn;
  const otherStart = { $ifNull: ['$activeFrom', term.startsOn] };
  return { $expr: { $and: [
    ...(inactiveFrom ? [{ $lt: [firstDay, inactiveFrom] }, { $lt: [otherStart, inactiveFrom] }] : []),
    { $or: [
      { $eq: [{ $ifNull: ['$inactiveFrom', null] }, null] },
      { $and: [{ $gt: ['$inactiveFrom', firstDay] }, { $gt: ['$inactiveFrom', otherStart] }] },
    ] },
  ] } };
}

export function termResponse({ _id, name, startsOn, endsOn }: Term): AcademicTerm {
  return { id: _id.toString(), name, startsOn, endsOn };
}

export function batchName({ course, year, semester, section }: Pick<Batch, 'course' | 'year' | 'semester' | 'section'>) {
  return `${course} · Year ${year} · Sem ${semester} · ${section}`;
}

export function batchResponse({ _id, course, year, semester, section }: Batch): AcademicBatch {
  return { id: _id.toString(), course, year, semester, section, name: batchName({ course, year, semester, section }) };
}

export function subjectResponse({ _id, name, code, type }: Subject): AcademicSubject {
  return { id: _id.toString(), name, code, type };
}

export const slotSort = { startTime: 1, endTime: 1, _id: 1 } as const;

type SlotLabels = Pick<AcademicSlot,
  'teacherName' | 'subjectName' | 'subjectCode' | 'batchName' | 'termName' | 'termStartsOn' | 'termEndsOn'>;

export function slotResponse(slot: TimetableSlot, labels: SlotLabels): AcademicSlot {
  const { _id, teacherId, termId, batchId, subjectId, weekday, startTime, endTime, room, extraDate, activeFrom, inactiveFrom } = slot;
  return {
    id: _id.toString(), teacherId: teacherId.toString(), termId: termId.toString(),
    batchId: batchId.toString(), subjectId: subjectId.toString(), weekday, startTime, endTime, room, extraDate, activeFrom, inactiveFrom,
    ...labels,
  };
}

export function byId<T extends { _id: Types.ObjectId }>(items: readonly T[]) {
  return new Map(items.map((item) => [item._id.toString(), item]));
}

export async function slotResponses({ academics, models, instituteId }: AcademicDependencies, slots: TimetableSlot[]) {
  if (slots.length === 0) return [];
  const [teachers, subjects, batches, terms] = await Promise.all([
    models.User.find({ instituteId, _id: { $in: slots.map(({ teacherId }) => teacherId) } })
      .select({ displayName: 1 }).lean(),
    academics.Subject.find({ instituteId, _id: { $in: slots.map(({ subjectId }) => subjectId) } }).lean(),
    academics.Batch.find({ instituteId, _id: { $in: slots.map(({ batchId }) => batchId) } }).lean(),
    academics.Term.find({ instituteId, _id: { $in: slots.map(({ termId }) => termId) } })
      .select({ name: 1, startsOn: 1, endsOn: 1 }).lean(),
  ]);
  const teacherById = byId(teachers);
  const subjectById = byId(subjects);
  const batchById = byId(batches);
  const termById = byId(terms);
  return slots.map((slot) => {
    const subject = subjectById.get(slot.subjectId.toString());
    const batch = batchById.get(slot.batchId.toString());
    const term = termById.get(slot.termId.toString());
    return slotResponse(slot, {
      teacherName: teacherById.get(slot.teacherId.toString())?.displayName ?? 'Unknown teacher',
      subjectName: subject?.name ?? 'Unknown subject',
      subjectCode: subject?.code ?? '',
      batchName: batch ? batchName(batch) : 'Unknown batch',
      ...(term && { termName: term.name, termStartsOn: term.startsOn, termEndsOn: term.endsOn }),
    });
  });
}

export function pageOffset({ page, limit }: { page: number; limit: number }) {
  return (page - 1) * limit;
}
