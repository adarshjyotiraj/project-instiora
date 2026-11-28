import {
  campusSyllabusSubjectsQuerySchema, campusSyllabusUpdateSchema, campusSyllabusWriteSchema, paginationSchema,
  type AuthUser, type CampusSyllabus,
} from '@instiora/shared';
import { Router } from 'express';
import type { ClientSession, Types } from 'mongoose';
import { activeOn, batchResponse, byId, pageOffset, parse, recordId, requireRecord, requireRole, subjectResponse, todayInTimeZone } from '../academics/access.js';
import type { Subject } from '../academics/models.js';
import { writeAudit } from '../auth/context.js';
import type { Syllabus } from './models.js';
import type { CommunicationDependencies } from './router.js';

const courseKey = (course: string) => course.toLowerCase();
const courseCollation = { locale: 'en', strength: 2 } as const;

function response(row: Syllabus, subject: Pick<Subject, 'name' | 'code'>): CampusSyllabus {
  return {
    id: row._id.toString(), subjectId: row.subjectId.toString(), subjectName: subject.name, subjectCode: subject.code,
    course: row.course, title: row.title, body: row.body, updatedAt: row.updatedAt.toISOString(),
  };
}

export function createCampusSyllabusRouter(deps: CommunicationDependencies) {
  const router = Router();
  const { academics, communication: { Syllabus, connection }, instituteId } = deps;

  async function studentBatchIds(studentId: Types.ObjectId) {
    const profile = await academics.StudentProfile.findOne({ instituteId, userId: studentId }).select('batchId').lean();
    if (profile?.batchId) return [profile.batchId];
    const today = todayInTimeZone(deps.timeZone);
    const termIds = await academics.Term.distinct('_id', { instituteId, startsOn: { $lte: today }, endsOn: { $gte: today } });
    return academics.Enrollment.distinct('batchId', { instituteId, studentId, termId: { $in: termIds }, ...activeOn(today) });
  }

  function assignedBatchIds(actor: AuthUser) {
    const actorId = recordId(actor.id);
    return actor.role === 'student' ? studentBatchIds(actorId)
      : academics.TimetableSlot.distinct('batchId', { instituteId, teacherId: actorId });
  }

  async function lockTeacherAssignment(actor: AuthUser, batchIds: Types.ObjectId[], subjectId: Types.ObjectId, session: ClientSession) {
    if (actor.role !== 'teacher') return;
    requireRecord(await academics.TimetableSlot.findOneAndUpdate(
      { instituteId, teacherId: recordId(actor.id), batchId: { $in: batchIds }, subjectId },
      { $inc: { revision: 1 } }, { session, timestamps: false },
    ).select('_id').lean(), 'Teaching assignment');
  }

  router.get('/syllabus', async (req, res) => {
    const actor = requireRole(res, 'student', 'teacher', 'admin', 'staff');
    const query = parse(paginationSchema, req.query);
    const batches = actor.role === 'student' || actor.role === 'teacher'
      ? await academics.Batch.find({ instituteId, _id: { $in: await assignedBatchIds(actor) } }).select('course').lean()
      : [];
    const scope = actor.role === 'student' || actor.role === 'teacher'
      ? { courseKey: { $in: [...new Set(batches.map(({ course }) => courseKey(course)))] } } : {};
    const filter = { instituteId, ...scope };
    const [rows, total] = await Promise.all([
      Syllabus.find(filter).sort({ updatedAt: -1, _id: 1 }).skip(pageOffset(query)).limit(query.limit).lean(),
      Syllabus.countDocuments(filter),
    ]);
    const subjectIds = rows.map(({ subjectId }) => subjectId);
    const [subjects, assignments] = await Promise.all([
      academics.Subject.find({ instituteId, _id: { $in: subjectIds } }).select('name code').lean(),
      actor.role === 'teacher' ? academics.TimetableSlot.find({
        instituteId, teacherId: recordId(actor.id), batchId: { $in: batches.map(({ _id }) => _id) }, subjectId: { $in: subjectIds },
      }).select('batchId subjectId').lean() : [],
    ]);
    const subjectsById = byId(subjects);
    const batchesById = byId(batches);
    const taught = new Set(assignments.map(({ batchId, subjectId }) => {
      const batch = batchesById.get(batchId.toString());
      return batch && `${courseKey(batch.course)}/${subjectId}`;
    }));
    res.json({ ...query, total, items: rows.map((row) => ({
      ...response(row, subjectsById.get(row.subjectId.toString()) ?? { name: 'Unknown subject', code: '' }),
      ...(actor.role === 'teacher' && { editable: taught.has(`${row.courseKey}/${row.subjectId}`) }),
    })) });
  });

  router.get('/syllabus/batches', async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher');
    const query = parse(paginationSchema, req.query);
    const filter = { instituteId, ...(actor.role === 'teacher' && { _id: { $in: await assignedBatchIds(actor) } }) };
    const [rows, total] = await Promise.all([
      academics.Batch.find(filter).sort({ course: 1, year: 1, semester: 1, section: 1, _id: 1 })
        .skip(pageOffset(query)).limit(query.limit).lean(),
      academics.Batch.countDocuments(filter),
    ]);
    res.json({ ...query, items: rows.map(batchResponse), total });
  });

  router.get('/syllabus/subjects', async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher');
    const { batchId, ...query } = parse(campusSyllabusSubjectsQuerySchema, req.query);
    const id = recordId(batchId);
    requireRecord(await academics.Batch.exists({ instituteId, _id: id }), 'Batch');
    const scope = actor.role === 'teacher' ? { _id: { $in: await academics.TimetableSlot.distinct('subjectId', {
      instituteId, teacherId: recordId(actor.id), batchId: id,
    }) } } : {};
    const filter = { instituteId, ...scope };
    const [rows, total] = await Promise.all([
      academics.Subject.find(filter).sort({ code: 1, _id: 1 }).skip(pageOffset(query)).limit(query.limit).lean(),
      academics.Subject.countDocuments(filter),
    ]);
    res.json({ ...query, items: rows.map(subjectResponse), total });
  });

  router.post('/syllabus', async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher');
    const { batchId, subjectId, ...text } = parse(campusSyllabusWriteSchema, req.body);
    const batchObjectId = recordId(batchId);
    const subjectObjectId = recordId(subjectId);
    const item = await connection.transaction(async (session) => {
      await lockTeacherAssignment(actor, [batchObjectId], subjectObjectId, session);
      const batch = requireRecord(await academics.Batch.findOne({ instituteId, _id: batchObjectId })
        .select('course').session(session).lean(), 'Batch');
      const subject = requireRecord(await academics.Subject.findOne({ instituteId, _id: subjectObjectId })
        .select('name code').session(session).lean(), 'Subject');
      const syllabus = new Syllabus({
        instituteId, course: batch.course, courseKey: courseKey(batch.course), subjectId: subjectObjectId, ...text,
      });
      await syllabus.save({ session });
      await writeAudit(deps, res, 'campus_syllabus_updated', recordId(actor.id), session, { entityId: syllabus._id });
      return response(syllabus, subject);
    });
    res.status(201).json(item);
  });

  router.patch('/syllabus/:id', async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher');
    const filter = { instituteId, _id: recordId(req.params.id) };
    const text = parse(campusSyllabusUpdateSchema, req.body);
    const item = await connection.transaction(async (session) => {
      const row = requireRecord(await Syllabus.findOne(filter).session(session), 'Syllabus');
      if (actor.role === 'teacher') {
        const batchIds = await academics.Batch.distinct('_id', { instituteId, course: row.course })
          .collation(courseCollation).session(session);
        await lockTeacherAssignment(actor, batchIds, row.subjectId, session);
      }
      const subject = requireRecord(await academics.Subject.findOne({ instituteId, _id: row.subjectId })
        .select('name code').session(session).lean(), 'Subject');
      row.set(text);
      if (row.isModified()) {
        await row.save({ session });
        await writeAudit(deps, res, 'campus_syllabus_updated', recordId(actor.id), session, { entityId: row._id });
      }
      return response(row, subject);
    });
    res.json(item);
  });

  return router;
}
