import {
  learningAssignmentUpdateSchema, learningAssignmentWriteSchema, learningGradeWriteSchema, learningListQuerySchema,
  learningSubmissionsQuerySchema, learningSubmissionWriteSchema, paginationSchema, type AuthUser,
} from '@instiora/shared';
import { Router } from 'express';
import type { ClientSession } from 'mongoose';
import { byId, pageOffset, parse, recordId, requireRecord, requireRole, todayInTimeZone } from '../academics/access.js';
import { writeAudit } from '../auth/context.js';
import { AppError } from '../errors.js';
import {
  learningClassViews, learningReadFilter, learningScopeIds, requireEditableSubmission, requireLearningScope,
} from './access.js';
import { downloadLearningAttachment, replaceLearningAttachments } from './attachment-access.js';
import type { Assignment as StoredAssignment } from './models.js';
import type { LearningDependencies } from './router.js';
import { learningAssignmentView, learningMonthFilter, learningSubmissionView, searchLearningText } from './views.js';

const assignmentsPath = '/assignments';
const assignmentPath = `${assignmentsPath}/:id` as const;
const submissionsPath = `${assignmentPath}/submissions` as const;
const submissionPath = `${submissionsPath}/:submissionId` as const;

export function createLearningAssignmentsRouter(deps: LearningDependencies) {
  const router = Router();
  const { instituteId, learning: { Assignment, Submission, connection }, attachments } = deps;

  async function authorizedAssignment(id: string, actor: AuthUser, session?: ClientSession) {
    const assignment = requireRecord(await Assignment.findOne({ instituteId, _id: recordId(id) })
      .session(session ?? null).lean(), 'Assignment');
    await requireLearningScope(deps, actor, assignment, session);
    return assignment;
  }

  async function assignmentViews(rows: StoredAssignment[], actor: AuthUser) {
    const classes = await learningClassViews(deps, rows);
    const student = actor.role === 'student';
    const submissions = student ? await Submission.find({
      instituteId, assignmentId: { $in: rows.map(({ _id }) => _id) }, studentId: recordId(actor.id),
    }).lean() : [];
    const ownSubmissions = new Map(submissions.map((submission) => [submission.assignmentId.toHexString(), submission]));
    return rows.map((assignment) => {
      const submission = ownSubmissions.get(assignment._id.toHexString());
      return {
        ...learningAssignmentView(assignment, classes),
        ...(student && { submission: submission ? learningSubmissionView(submission, assignment) : null }),
      };
    });
  }

  router.get(`${assignmentsPath}/pending-submissions`, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher');
    const { page, limit } = parse(paginationSchema, req.query);
    const filter = { ...await learningReadFilter(deps, actor, {}), grade: { $exists: false } };
    const [rows, total] = await Promise.all([
      Submission.find(filter).sort({ submittedAt: 1, _id: 1 }).skip(pageOffset({ page, limit })).limit(limit).lean(),
      Submission.countDocuments(filter),
    ]);
    const assignments = await Assignment.find({ instituteId, _id: { $in: rows.map(({ assignmentId }) => assignmentId) } }).lean();
    const assignmentsById = byId(assignments);
    const classes = await learningClassViews(deps, assignments);
    const items = rows.map((row) => {
      const assignment = requireRecord(assignmentsById.get(row.assignmentId.toHexString()) ?? null, 'Assignment');
      return { assignment: learningAssignmentView(assignment, classes), submission: learningSubmissionView(row, assignment) };
    });
    res.json({ page, limit, total, items });
  });

  router.get(assignmentsPath, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher', 'student');
    const { page, limit, month, search, ...scopes } = parse(learningListQuerySchema, req.query);
    const filter = {
      ...await learningReadFilter(deps, actor, scopes),
      ...(month && { dueOn: learningMonthFilter(month) }),
      ...searchLearningText(search, 'title', 'body'),
    };
    const [rows, total] = await Promise.all([
      Assignment.find(filter).sort({ dueOn: -1, _id: 1 }).skip(pageOffset({ page, limit })).limit(limit).lean(),
      Assignment.countDocuments(filter),
    ]);
    res.json({ page, limit, total, items: await assignmentViews(rows, actor) });
  });

  router.get(assignmentPath, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher', 'student');
    const row = await authorizedAssignment(req.params.id, actor);
    const [view] = await assignmentViews([row], actor);
    res.json(view);
  });

  router.post(assignmentsPath, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher');
    const { termId, batchId, subjectId, attachmentIds, ...fields } = parse(learningAssignmentWriteSchema, req.body);
    const scope = learningScopeIds({ termId, batchId, subjectId });
    const row = await connection.transaction(async (session) => {
      await requireLearningScope(deps, actor, scope, session, true);
      const assignment = new Assignment({ instituteId, ...scope, ...fields });
      assignment.attachments = await replaceLearningAttachments(attachments, actor, 'assignment', assignment, attachmentIds, session);
      await assignment.save({ session });
      await writeAudit(deps, res, 'learning_assignment_created', recordId(actor.id), session, { entityId: assignment._id });
      return assignment;
    });
    res.status(201).json(learningAssignmentView(row, await learningClassViews(deps, [row])));
  });

  router.patch(assignmentPath, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher');
    const { attachmentIds, ...fields } = parse(learningAssignmentUpdateSchema, req.body);
    const filter = { instituteId, _id: recordId(req.params.id) };
    const row = await connection.transaction(async (session) => {
      const assignment = requireRecord(await Assignment.findOne(filter).session(session), 'Assignment');
      await requireLearningScope(deps, actor, assignment, session);
      if (fields.maxScore !== undefined && fields.maxScore < assignment.maxScore &&
        await Submission.exists({ instituteId, assignmentId: assignment._id, 'grade.score': { $gt: fields.maxScore } }).session(session)) {
        throw new AppError(409, 'MAX_SCORE_BELOW_GRADE', 'Maximum marks must cover all previously assigned grades.');
      }
      assignment.set(fields);
      if (attachmentIds !== undefined) {
        assignment.attachments = await replaceLearningAttachments(attachments, actor, 'assignment', assignment, attachmentIds, session);
      }
      if (assignment.isModified()) {
        await assignment.save({ session });
        await writeAudit(deps, res, 'learning_assignment_updated', recordId(actor.id), session, { entityId: assignment._id });
      }
      return assignment;
    });
    res.json(learningAssignmentView(row, await learningClassViews(deps, [row])));
  });

  router.put(`${assignmentPath}/submission`, async (req, res) => {
    const actor = requireRole(res, 'student');
    const { body, attachmentIds = [] } = parse(learningSubmissionWriteSchema, req.body);
    const studentId = recordId(actor.id);
    const view = await connection.transaction(async (session) => {
      const assignment = await authorizedAssignment(req.params.id, actor, session);
      const filter = { instituteId, assignmentId: assignment._id, studentId };
      const existing = await Submission.findOne(filter).session(session);
      requireEditableSubmission(existing?.grade);
      const submission = existing ?? new Submission({
        ...filter, termId: assignment.termId, batchId: assignment.batchId, subjectId: assignment.subjectId,
        studentName: actor.displayName,
      });
      if (existing && body === existing.body && attachmentIds.length === existing.attachments.length &&
        existing.attachments.every(({ id }, index) => id === attachmentIds[index])) {
        return learningSubmissionView(existing, assignment);
      }
      submission.body = body;
      submission.attachments = await replaceLearningAttachments(attachments, actor, 'submission', submission, attachmentIds, session, assignment._id);
      submission.submittedAt = new Date();
      submission.submittedOn = todayInTimeZone(deps.timeZone, submission.submittedAt);
      await submission.save({ session });
      await writeAudit(deps, res, 'learning_submission_saved', studentId, session, { entityId: submission._id, studentId });
      return learningSubmissionView(submission, assignment);
    });
    res.json(view);
  });

  router.get(submissionsPath, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher');
    const { page, limit, month, search } = parse(learningSubmissionsQuerySchema, req.query);
    const assignment = await authorizedAssignment(req.params.id, actor);
    const filter = {
      instituteId, assignmentId: assignment._id,
      ...(month && { submittedOn: learningMonthFilter(month) }),
      ...searchLearningText(search, 'studentName'),
    };
    const [rows, total] = await Promise.all([
      Submission.find(filter).sort({ submittedAt: -1, _id: 1 }).skip(pageOffset({ page, limit })).limit(limit).lean(),
      Submission.countDocuments(filter),
    ]);
    res.json({ page, limit, total, items: rows.map((row) => learningSubmissionView(row, assignment)) });
  });

  router.get(submissionPath, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher');
    const assignment = await authorizedAssignment(req.params.id, actor);
    const submission = requireRecord(await Submission.findOne({
      instituteId, assignmentId: assignment._id, _id: recordId(req.params.submissionId),
    }).lean(), 'Submission');
    res.json(learningSubmissionView(submission, assignment));
  });

  router.put(`${submissionPath}/grade`, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher');
    const grade = parse(learningGradeWriteSchema, req.body);
    const view = await connection.transaction(async (session) => {
      const assignment = await authorizedAssignment(req.params.id, actor, session);
      if (grade.score > assignment.maxScore) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Score cannot exceed the assignment’s maximum marks.');
      }
      const submission = requireRecord(await Submission.findOne({
        instituteId, assignmentId: assignment._id, _id: recordId(req.params.submissionId),
      }).session(session), 'Submission');
      if (submission.grade?.score !== grade.score || submission.grade.feedback !== grade.feedback) {
        submission.grade = { ...grade, gradedAt: new Date() };
        await submission.save({ session });
        await writeAudit(deps, res, 'learning_submission_graded', recordId(actor.id), session, {
          entityId: submission._id, studentId: submission.studentId,
        });
      }
      return learningSubmissionView(submission, assignment);
    });
    res.json(view);
  });

  router.get(`${assignmentPath}/attachments/:attachmentId/download`, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher', 'student');
    const assignment = await authorizedAssignment(req.params.id, actor);
    res.json(await downloadLearningAttachment(attachments, 'assignment', assignment, req.params.attachmentId));
  });

  router.get(`${submissionPath}/attachments/:attachmentId/download`, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher', 'student');
    const assignment = await authorizedAssignment(req.params.id, actor);
    const row = requireRecord(await Submission.findOne({
      instituteId, assignmentId: assignment._id, _id: recordId(req.params.submissionId),
      ...(actor.role === 'student' && { studentId: recordId(actor.id) }),
    }).lean(), 'Submission');
    res.json(await downloadLearningAttachment(attachments, 'submission', row, req.params.attachmentId));
  });
  return router;
}
