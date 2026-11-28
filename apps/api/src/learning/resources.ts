import {
  learningContentUpdateSchema, learningContentWriteSchema, learningLessonPlanUpdateSchema, learningLessonPlanWriteSchema,
  learningListQuerySchema, learningMaterialUpdateSchema, learningMaterialWriteSchema,
  type LearningAttachmentKind, type LearningClass, type LearningScope,
} from '@instiora/shared';
import { Router } from 'express';
import type { Model } from 'mongoose';
import type { ZodType } from 'zod';
import { pageOffset, parse, recordId, requireRecord, requireRole } from '../academics/access.js';
import { writeAudit } from '../auth/context.js';
import type { AuditEvent } from '../models/auth.js';
import { learningClassViews, learningReadFilter, learningScopeIds, requireLearningScope } from './access.js';
import { downloadLearningAttachment, replaceLearningAttachments } from './attachment-access.js';
import type { LearningResource } from './models.js';
import type { LearningDependencies } from './router.js';
import { learningMonthFilter, learningResourceView, searchLearningText } from './views.js';

type ResourceEdit = { title?: string; body?: string; attachmentIds?: string[] };

function makeResourceRouter<T extends LearningResource, Create extends LearningScope & ResourceEdit, Update extends ResourceEdit>(
  deps: LearningDependencies,
  options: {
    collection: string;
    model: Model<T>;
    kind: Exclude<LearningAttachmentKind, 'submission' | 'assignment'>;
    createSchema: ZodType<Create>;
    updateSchema: ZodType<Update>;
    createdEvent: AuditEvent;
    updatedEvent: AuditEvent;
    view: (row: T, classes: Map<string, LearningClass>) => object;
    dateField?: 'plannedOn';
    searchFields?: string[];
  },
) {
  const router = Router();
  const { instituteId, learning: { connection }, attachments } = deps;
  const { collection, model, kind, createSchema, updateSchema, createdEvent, updatedEvent, view, dateField } = options;

  router.get(collection, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher', 'student');
    const { page, limit, month, search, ...scopes } = parse(learningListQuerySchema, req.query);
    const filter = {
      ...await learningReadFilter(deps, actor, scopes),
      ...(dateField && month && { [dateField]: learningMonthFilter(month) }),
      ...searchLearningText(search, 'title', 'body', ...options.searchFields ?? []),
    };
    const [rows, total] = await Promise.all([
      model.find(filter).sort({ [dateField ?? 'updatedAt']: -1, _id: 1 }).skip(pageOffset({ page, limit })).limit(limit).lean<T[]>(),
      model.countDocuments(filter),
    ]);
    const classes = await learningClassViews(deps, rows);
    res.json({ page, limit, total, items: rows.map((row) => view(row, classes)) });
  });

  router.get(`${collection}/:id`, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher', 'student');
    const row = requireRecord(await model.findOne({ instituteId, _id: recordId(req.params.id) }).lean<T>(), 'Learning item');
    await requireLearningScope(deps, actor, row);
    res.json(view(row, await learningClassViews(deps, [row])));
  });

  router.post(collection, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher');
    const { termId, batchId, subjectId, attachmentIds, ...fields } = parse(createSchema, req.body);
    const scope = learningScopeIds({ termId, batchId, subjectId });
    const row = await connection.transaction(async (session) => {
      await requireLearningScope(deps, actor, scope, session, true);
      const item = new model({ instituteId, ...scope, ...fields });
      item.set('attachments', await replaceLearningAttachments(attachments, actor, kind, item, attachmentIds, session));
      await item.save({ session });
      await writeAudit(deps, res, createdEvent, recordId(actor.id), session, { entityId: item._id });
      return item;
    });
    res.status(201).json(view(row, await learningClassViews(deps, [row])));
  });

  router.patch(`${collection}/:id`, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher');
    const { attachmentIds, ...fields } = parse(updateSchema, req.body);
    const filter = { instituteId, _id: recordId(req.params.id) };
    const row = await connection.transaction(async (session) => {
      const item = requireRecord(await model.findOne(filter).session(session), 'Learning item');
      await requireLearningScope(deps, actor, item, session);
      item.set(fields);
      if (attachmentIds !== undefined) {
        item.set('attachments', await replaceLearningAttachments(attachments, actor, kind, item, attachmentIds, session));
      }
      if (item.isModified()) {
        await item.save({ session });
        await writeAudit(deps, res, updatedEvent, recordId(actor.id), session, { entityId: item._id });
      }
      return item;
    });
    res.json(view(row, await learningClassViews(deps, [row])));
  });

  router.get(`${collection}/:id/attachments/:attachmentId/download`, async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher', 'student');
    const row = requireRecord(await model.findOne({ instituteId, _id: recordId(req.params.id) }).lean<T>(), 'Learning item');
    await requireLearningScope(deps, actor, row);
    res.json(await downloadLearningAttachment(attachments, kind, row, req.params.attachmentId));
  });

  return router;
}

export function createLearningResourceRouter(deps: LearningDependencies) {
  const router = Router();
  router.use(makeResourceRouter(deps, {
    collection: '/materials', model: deps.learning.Material, kind: 'material',
    createSchema: learningMaterialWriteSchema, updateSchema: learningMaterialUpdateSchema,
    createdEvent: 'learning_material_created', updatedEvent: 'learning_material_updated', view: learningResourceView,
  }));
  router.use(makeResourceRouter(deps, {
    collection: '/lesson-plans', model: deps.learning.LessonPlan, kind: 'lesson_plan',
    createSchema: learningLessonPlanWriteSchema, updateSchema: learningLessonPlanUpdateSchema,
    createdEvent: 'learning_lesson_plan_created', updatedEvent: 'learning_lesson_plan_updated', dateField: 'plannedOn',
    view: (row, classes) => ({ ...learningResourceView(row, classes), plannedOn: row.plannedOn }),
  }));
  router.use(makeResourceRouter(deps, {
    collection: '/content', model: deps.learning.Content, kind: 'lms_content',
    createSchema: learningContentWriteSchema, updateSchema: learningContentUpdateSchema,
    createdEvent: 'learning_content_created', updatedEvent: 'learning_content_updated', searchFields: ['module'],
    view: (row, classes) => ({ ...learningResourceView(row, classes), module: row.module }),
  }));
  return router;
}
