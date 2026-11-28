import { learningClassQuerySchema } from '@instiora/shared';
import { Router } from 'express';
import { pageOffset, parse, requireRole } from '../academics/access.js';
import { createRequireAuth, requireExpectedActor } from '../auth/router.js';
import { learningClassViews, listLearningScopeIds, type LearningAccessDependencies } from './access.js';
import { createLearningAssignmentsRouter } from './assignments.js';
import { createLearningResourceRouter } from './resources.js';
import type { LearningAttachments } from './uploads.js';

export interface LearningDependencies extends LearningAccessDependencies {
  attachments?: LearningAttachments;
}

export function createLearningRouter(deps: LearningDependencies) {
  const router = Router();
  router.use(createRequireAuth(deps));
  router.use(requireExpectedActor);
  router.get('/classes', async (req, res) => {
    const actor = requireRole(res, 'admin', 'teacher', 'student');
    const { page, limit, termId } = parse(learningClassQuerySchema, req.query);
    const scopes = await listLearningScopeIds(deps, actor, { termId });
    const classes = [...(await learningClassViews(deps, scopes)).values()].sort((a, b) =>
      a.termName.localeCompare(b.termName) || a.batchName.localeCompare(b.batchName) ||
      a.subjectName.localeCompare(b.subjectName) || a.subjectId.localeCompare(b.subjectId));
    const offset = pageOffset({ page, limit });
    res.json({ page, limit, total: classes.length, items: classes.slice(offset, offset + limit) });
  });
  router.use(createLearningAssignmentsRouter(deps));
  router.use(createLearningResourceRouter(deps));
  return router;
}
