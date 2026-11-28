import type { LearningAssignment, LearningAttachment, LearningClass, LearningMaterial, LearningSubmission } from '@instiora/shared';
import { requireRecord } from '../academics/access.js';
import { learningScopeKey } from './access.js';
import type { Assignment, LearningResource, Submission } from './models.js';

export function searchLearningText(search: string | undefined, ...fields: string[]) {
  if (!search) return {};
  const literal = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
  return { $and: [{ $or: fields.map((field) => ({ [field]: literal })) }] };
}

export function learningMonthFilter(month: string) {
  return { $gte: `${month}-01`, $lte: `${month}-31` };
}

export function attachmentView({ id, filename, contentType, bytes }: LearningAttachment): LearningAttachment {
  return { id, filename, contentType, bytes };
}

export function learningResourceView(row: LearningResource, classes: Map<string, LearningClass>): LearningMaterial {
  return {
    ...requireRecord(classes.get(learningScopeKey(row)) ?? null, 'Class'),
    id: row._id.toHexString(), title: row.title, body: row.body, attachments: row.attachments.map(attachmentView),
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
  };
}

export function learningAssignmentView(row: Assignment, classes: Map<string, LearningClass>): LearningAssignment {
  return { ...learningResourceView(row, classes), dueOn: row.dueOn, maxScore: row.maxScore };
}

export function learningSubmissionView(row: Submission, assignment: Assignment): LearningSubmission {
  return {
    id: row._id.toHexString(), assignmentId: row.assignmentId.toHexString(), studentId: row.studentId.toHexString(),
    studentName: row.studentName, body: row.body, attachments: row.attachments.map(attachmentView),
    submittedAt: row.submittedAt.toISOString(), late: row.submittedOn > assignment.dueOn,
    ...(row.grade && { grade: { score: row.grade.score, feedback: row.grade.feedback, gradedAt: row.grade.gradedAt.toISOString() } }),
  };
}
