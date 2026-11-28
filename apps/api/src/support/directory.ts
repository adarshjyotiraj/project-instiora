import type { AuthUser } from '@instiora/shared';
import type { ClientSession, FilterQuery, Types } from 'mongoose';
import { activeOn, pageOffset, recordId, todayInTimeZone } from '../academics/access.js';
import type { User } from '../models/auth.js';
import { publicPerson, type PageQuery } from './access.js';
import type { SupportDependencies } from './router.js';

const staffRoles = ['teacher', 'admin', 'staff'] as const;

async function activeClassFilter({ academics, instituteId, timeZone }: SupportDependencies, session: ClientSession | null) {
  const date = todayInTimeZone(timeZone);
  const terms = await academics.Term.find({ instituteId, startsOn: { $lte: date }, endsOn: { $gte: date } })
    .select('_id').session(session).lean();
  return {
    current: { instituteId, termId: { $in: terms.map(({ _id }) => _id) }, ...activeOn(date) },
    lectureDate: { $or: [{ extraDate: { $exists: false } }, { extraDate: date }] },
  };
}

type ClassScope = { termId: Types.ObjectId; batchId: Types.ObjectId; subjectId: Types.ObjectId };

function uniqueClassScopes(rows: ClassScope[]) {
  return [...new Map(rows.map(({ termId, batchId, subjectId }) => [
    `${termId}/${batchId}/${subjectId}`, { termId, batchId, subjectId },
  ])).values()];
}

async function assignedStudentIds(
  deps: SupportDependencies, teacherId: Types.ObjectId,
  recipientId?: Types.ObjectId, session: ClientSession | null = null,
) {
  const { academics } = deps;
  const { current, lectureDate } = await activeClassFilter(deps, session);
  const slots = await academics.TimetableSlot.find({ ...current, ...lectureDate, teacherId })
    .select('termId batchId subjectId').session(session).lean();
  const scopes = uniqueClassScopes(slots);
  if (scopes.length === 0) return [];
  return academics.Enrollment.distinct('studentId', {
    ...current, $or: scopes, ...(recipientId && { studentId: recipientId }),
  }).session(session);
}

async function assignedTeacherIds(
  deps: SupportDependencies, studentId: Types.ObjectId,
  recipientId?: Types.ObjectId, session: ClientSession | null = null,
) {
  const { academics } = deps;
  const { current, lectureDate } = await activeClassFilter(deps, session);
  const enrollments = await academics.Enrollment.find({ ...current, studentId })
    .select('termId batchId subjectId').session(session).lean();
  const scopes = uniqueClassScopes(enrollments);
  if (scopes.length === 0) return [];
  return academics.TimetableSlot.distinct('teacherId', {
    ...current, $and: [...current.$and, lectureDate], $or: scopes, ...(recipientId && { teacherId: recipientId }),
  }).session(session);
}

export async function recipientFilter(
  deps: SupportDependencies, actor: AuthUser, recipientId?: Types.ObjectId, session?: ClientSession,
): Promise<FilterQuery<User>> {
  const actorId = recordId(actor.id);
  const base = { instituteId: deps.instituteId, active: true, _id: { $ne: actorId, ...(recipientId && { $eq: recipientId }) } };
  if (actor.role === 'admin') return base;
  if (actor.role === 'student') {
    const teachers = await assignedTeacherIds(deps, actorId, recipientId, session);
    return { ...base, $or: [{ role: { $in: ['admin', 'staff'] } }, { role: 'teacher', _id: { $in: teachers } }] };
  }
  if (actor.role !== 'teacher') return { ...base, role: { $in: staffRoles } };
  const students = await assignedStudentIds(deps, actorId, recipientId, session);
  return { ...base, $or: [{ role: { $in: staffRoles } }, { role: 'student', _id: { $in: students } }] };
}

export async function directoryPage(
  { models }: SupportDependencies, filter: FilterQuery<User>, { q, ...query }: PageQuery & { q?: string },
) {
  const match = q ? { ...filter, displayName: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') } : filter;
  const [rows, total] = await Promise.all([
    models.User.find(match).select('displayName role').sort({ displayName: 1, _id: 1 })
      .skip(pageOffset(query)).limit(query.limit).lean(),
    models.User.countDocuments(match),
  ]);
  return { ...query, total, items: rows.map(({ _id, displayName, role }) => publicPerson({ userId: _id, displayName, role })) };
}
