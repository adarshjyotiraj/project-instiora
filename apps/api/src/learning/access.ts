import type { AuthUser, LearningClass, LearningScope, LearningUploadTarget } from '@instiora/shared';
import type { Response } from 'express';
import type { ClientSession } from 'mongoose';
import {
  activeOn, batchName, byId, findTerm, lockTerm, recordId, requireRecord, requireRole, todayInTimeZone, type AcademicDependencies,
} from '../academics/access.js';
import type { Term } from '../academics/models.js';
import { AppError } from '../errors.js';
import type { LearningClassIds, LearningModels } from './models.js';

export interface LearningAccessDependencies extends AcademicDependencies {
  learning: LearningModels;
}

export function learningScopeIds({ termId, batchId, subjectId }: LearningScope): LearningClassIds {
  return { termId: recordId(termId), batchId: recordId(batchId), subjectId: recordId(subjectId) };
}

export function learningScopeStrings({ termId, batchId, subjectId }: LearningClassIds): LearningScope {
  return { termId: termId.toHexString(), batchId: batchId.toHexString(), subjectId: subjectId.toHexString() };
}

export function learningScopeFilter({ termId, batchId, subjectId }: Partial<LearningScope>) {
  return {
    ...(termId && { termId: recordId(termId) }),
    ...(batchId && { batchId: recordId(batchId) }),
    ...(subjectId && { subjectId: recordId(subjectId) }),
  };
}

export function learningScopeKey(ids: LearningClassIds) {
  return `${ids.termId}:${ids.batchId}:${ids.subjectId}`;
}

function classMembershipOn(term: Term, today: string, teacher: boolean) {
  // The first and last term days keep the class roster meaningful before and after the term.
  const date = today < term.startsOn ? term.startsOn : today > term.endsOn ? term.endsOn : today;
  return {
    ...activeOn(date),
    ...(teacher && { $or: [{ extraDate: { $exists: false } }, { extraDate: date }] }),
  };
}

export async function listLearningScopeIds(
  { academics, instituteId, timeZone }: LearningAccessDependencies,
  actor: AuthUser,
  filter: Partial<LearningScope>,
) {
  const ids = learningScopeFilter(filter);
  const actorId = recordId(actor.id);
  const teacher = actor.role === 'teacher';
  const admin = actor.role === 'admin';
  const today = todayInTimeZone(timeZone);
  const terms = admin ? [] : await academics.Term.find({ instituteId, ...(ids.termId && { _id: ids.termId }) }).lean();
  if (!admin && !terms.length) return [];
  const match = {
    instituteId, ...ids,
    ...(!admin && { $or: terms.map((term) => ({ termId: term._id, ...classMembershipOn(term, today, teacher) })) }),
  };
  const group = { $group: { _id: { termId: '$termId', batchId: '$batchId', subjectId: '$subjectId' } } };
  const teacherClasses = actor.role === 'student' ? [] : await academics.TimetableSlot.aggregate<{ _id: LearningClassIds }>([
    { $match: { ...match, ...(teacher && { teacherId: actorId }) } }, group,
  ]);
  const studentClasses = teacher ? [] : await academics.Enrollment.aggregate<{ _id: LearningClassIds }>([
    { $match: { ...match, ...(!admin && { studentId: actorId }) } }, group,
  ]);
  const uniqueClasses = new Map<string, LearningClassIds>();
  for (const { _id } of [...teacherClasses, ...studentClasses]) uniqueClasses.set(learningScopeKey(_id), _id);
  return [...uniqueClasses.values()];
}

export async function learningReadFilter(deps: LearningAccessDependencies, actor: AuthUser, filter: Partial<LearningScope>) {
  const ids = { instituteId: deps.instituteId, ...learningScopeFilter(filter) };
  if (actor.role === 'admin') return ids;
  const scopes = await listLearningScopeIds(deps, actor, filter);
  return { ...ids, ...(scopes.length ? { $or: scopes } : { _id: { $in: [] } }) };
}

export async function requireLearningScope(
  deps: LearningAccessDependencies,
  actor: AuthUser,
  scope: LearningClassIds,
  session?: ClientSession,
  checkCatalog = false,
) {
  const { academics, instituteId } = deps;
  const term = session ? await lockTerm(deps, scope.termId, session) : await findTerm(deps, scope.termId);
  const exactScope = { instituteId, termId: scope.termId, batchId: scope.batchId, subjectId: scope.subjectId };
  if (actor.role === 'admin') {
    if (checkCatalog) {
      const slot = await academics.TimetableSlot.exists(exactScope).session(session ?? null);
      const enrollment = slot ?? await academics.Enrollment.exists(exactScope).session(session ?? null);
      requireRecord(enrollment, 'Class');
    }
    return;
  }
  const actorId = recordId(actor.id);
  const teacher = actor.role === 'teacher';
  const membership = { ...exactScope, ...classMembershipOn(term, todayInTimeZone(deps.timeZone), teacher) };
  const record = teacher
    ? await academics.TimetableSlot.exists({ ...membership, teacherId: actorId }).session(session ?? null)
    : await academics.Enrollment.exists({ ...membership, studentId: actorId }).session(session ?? null);
  requireRecord(record, 'Class');
}

export async function learningClassViews(
  { academics, instituteId }: LearningAccessDependencies,
  ids: LearningClassIds[],
) {
  const classes = new Map<string, LearningClass>();
  if (!ids.length) return classes;
  const [terms, batches, subjects] = await Promise.all([
    academics.Term.find({ instituteId, _id: { $in: ids.map(({ termId }) => termId) } }).select('name').lean(),
    academics.Batch.find({ instituteId, _id: { $in: ids.map(({ batchId }) => batchId) } }).lean(),
    academics.Subject.find({ instituteId, _id: { $in: ids.map(({ subjectId }) => subjectId) } }).select('name code').lean(),
  ]);
  const termsById = byId(terms);
  const batchesById = byId(batches);
  const subjectsById = byId(subjects);
  for (const scope of ids) {
    const strings = learningScopeStrings(scope);
    const term = termsById.get(strings.termId);
    const batch = batchesById.get(strings.batchId);
    const subject = subjectsById.get(strings.subjectId);
    if (term && batch && subject) classes.set(learningScopeKey(scope), {
      ...strings, termName: term.name, batchName: batchName(batch), subjectName: subject.name, subjectCode: subject.code,
    });
  }
  return classes;
}

export function requireEditableSubmission(grade: unknown) {
  if (grade) throw new AppError(409, 'SUBMISSION_GRADED', 'This submission has been graded and can no longer be edited.');
}

export function createAuthorizeLearningUpload(deps: LearningAccessDependencies) {
  return async (res: Response, target: LearningUploadTarget): Promise<void> => {
    if (target.kind !== 'submission') {
      const actor = requireRole(res, 'admin', 'teacher');
      await requireLearningScope(deps, actor, learningScopeIds(target), undefined, true);
      return;
    }
    const actor = requireRole(res, 'student');
    const { instituteId, learning } = deps;
    const assignment = requireRecord(await learning.Assignment.findOne({
      instituteId, _id: recordId(target.assignmentId), ...learningScopeIds(target),
    }).lean(), 'Assignment');
    await requireLearningScope(deps, actor, assignment);
    const submission = await learning.Submission.findOne({
      instituteId, assignmentId: assignment._id, studentId: recordId(actor.id),
    }).select('grade').lean();
    requireEditableSubmission(submission?.grade);
  };
}
