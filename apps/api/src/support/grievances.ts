import {
  grievanceCreateSchema, grievanceListSchema, grievanceTriageSchema, paginationSchema, supportDirectorySchema, supportReplySchema,
  type AuthUser, type GrievanceSummary,
} from '@instiora/shared';
import { Router } from 'express';
import { pageOffset, parse, recordId, requireRecord, requireRole } from '../academics/access.js';
import { writeAudit } from '../auth/context.js';
import { AppError } from '../errors.js';
import { addInboxEntry, currentPerson, mostRecent, publicPerson, publicReply, replyPage, threadSummary } from './access.js';
import { directoryPage } from './directory.js';
import type { Grievance } from './models.js';
import type { SupportDependencies } from './router.js';

function ownership(actor: AuthUser) {
  switch (actor.role) {
    case 'student': return { 'student.userId': recordId(actor.id) };
    case 'teacher': return { 'assignedTeacher.userId': recordId(actor.id) };
    default: return {};
  }
}

function summary(row: Grievance): GrievanceSummary {
  return {
    ...threadSummary(row), student: publicPerson(row.student),
    assignedTeacher: row.assignedTeacher ? publicPerson(row.assignedTeacher) : null,
    status: row.status, revision: row.revision,
  };
}

export function createGrievanceRouter(deps: SupportDependencies) {
  const router = Router();
  const { instituteId, models, support, support: { Grievance, Reply, Inbox, connection } } = deps;

  router.get('/grievances', async (req, res) => {
    const actor = requireRole(res, 'student', 'teacher', 'admin');
    const { status, ...query } = parse(grievanceListSchema, req.query);
    const filter = { instituteId, ...ownership(actor), ...(status && { status }) };
    const [rows, total] = await Promise.all([
      Grievance.find(filter).select('-body').sort(mostRecent).skip(pageOffset(query)).limit(query.limit).lean(),
      Grievance.countDocuments(filter),
    ]);
    res.json({ ...query, total, items: rows.map(summary) });
  });

  router.post('/grievances', async (req, res) => {
    const student = currentPerson(requireRole(res, 'student'));
    const input = parse(grievanceCreateSchema, req.body);
    const row = await connection.transaction(async (session) => {
      const created = new Grievance({ instituteId, student, ...input, status: 'open' });
      await created.save({ session });
      await writeAudit(deps, res, 'campus_grievance_submitted', student.userId, session, {
        entityId: created._id, studentId: student.userId,
      });
      return created;
    });
    res.status(201).json(summary(row));
  });

  router.get('/grievances/assignees', async (req, res) => {
    requireRole(res, 'admin');
    const query = parse(supportDirectorySchema, req.query);
    res.json(await directoryPage(deps, { instituteId, role: 'teacher', active: true }, query));
  });

  router.get('/grievances/:id', async (req, res) => {
    const actor = requireRole(res, 'student', 'teacher', 'admin');
    const query = parse(paginationSchema, req.query);
    const id = recordId(req.params.id);
    const filter = { instituteId, _id: id, ...ownership(actor) };
    const detail = await connection.transaction(async (session) => {
      const row = requireRecord(await Grievance.findOne(filter).session(session).lean(), 'Grievance');
      const replies = await replyPage(support, instituteId, 'grievance', id, query, session);
      return { grievance: { ...summary(row), body: row.body }, replies };
    }, { readConcern: { level: 'snapshot' } });
    res.json(detail);
  });

  router.patch('/grievances/:id', async (req, res) => {
    const actor = requireRole(res, 'admin');
    const { revision, status, assignedTeacherId } = parse(grievanceTriageSchema, req.body);
    const id = recordId(req.params.id);
    const filter = { instituteId, _id: id };
    const updated = await connection.transaction(async (session) => {
      const row = requireRecord(await Grievance.findOne(filter).session(session).lean(), 'Grievance');
      if (row.revision !== revision) throw new AppError(409, 'CONFLICT', 'This grievance changed. Review it and try again.');
      const assignmentChanged = assignedTeacherId !== undefined && assignedTeacherId !== (row.assignedTeacher?.userId.toString() ?? null);
      const statusChanged = status !== undefined && status !== row.status;
      if (!assignmentChanged && !statusChanged) return row;

      let assignedTeacher = row.assignedTeacher;
      if (assignmentChanged) {
        assignedTeacher = null;
        if (assignedTeacherId) {
          const teacher = requireRecord(await models.User.findOne({
            _id: recordId(assignedTeacherId), instituteId, role: 'teacher', active: true,
          }).select('displayName role').session(session).lean(), 'Teacher');
          assignedTeacher = { userId: teacher._id, displayName: teacher.displayName, role: teacher.role };
        }
      }
      const result = requireRecord(await Grievance.findOneAndUpdate(filter, {
        $set: { ...(statusChanged && { status }), ...(assignmentChanged && { assignedTeacher }) }, $inc: { revision: 1 },
      }, { session, new: true, runValidators: true }).lean(), 'Grievance');
      const event = { instituteId, kind: 'grievance', targetId: id, subject: row.subject } as const;
      if (assignmentChanged && row.assignedTeacher) {
        await Inbox.deleteMany({ instituteId, recipientId: row.assignedTeacher.userId, kind: event.kind, targetId: id }, { session });
      }
      if (statusChanged) await addInboxEntry(support, { ...event, event: 'updated' }, row.student, session);
      if (assignmentChanged && assignedTeacher) await addInboxEntry(support, { ...event, event: 'assigned' }, assignedTeacher, session);
      await writeAudit(deps, res, 'campus_grievance_triaged', recordId(actor.id), session, { entityId: id, studentId: row.student.userId });
      return result;
    });
    res.json(summary(updated));
  });

  router.post('/grievances/:id/replies', async (req, res) => {
    const actor = requireRole(res, 'student', 'teacher', 'admin');
    const author = currentPerson(actor);
    const { body } = parse(supportReplySchema, req.body);
    const id = recordId(req.params.id);
    const filter = { instituteId, _id: id, ...ownership(actor) };
    const reply = await connection.transaction(async (session) => {
      const row = await Grievance.findOneAndUpdate(
        { ...filter, status: { $ne: 'resolved' } }, { $currentDate: { updatedAt: true } }, { session, new: true, timestamps: false },
      ).lean();
      if (!row) {
        requireRecord(await Grievance.exists(filter).session(session), 'Grievance');
        throw new AppError(409, 'CONFLICT', 'This grievance is resolved. An administrator can reopen it.');
      }
      const entry = { instituteId, kind: 'grievance', targetId: id } as const;
      const created = new Reply({ ...entry, author, body });
      await created.save({ session });
      const recipient = actor.role === 'student' ? row.assignedTeacher : row.student;
      if (recipient) await addInboxEntry(support, { ...entry, event: 'reply', subject: row.subject }, recipient, session);
      await writeAudit(deps, res, 'campus_grievance_replied', author.userId, session, { entityId: id, studentId: row.student.userId });
      return created;
    });
    res.status(201).json(publicReply(reply));
  });

  return router;
}
