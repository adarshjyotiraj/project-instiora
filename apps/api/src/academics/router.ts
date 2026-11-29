import { Router } from 'express';
import { createRequireAuth, requireExpectedActor } from '../auth/router.js';
import type { DashboardCache } from '../dashboards/cache.js';
import type { AcademicDependencies } from './access.js';
import { createAcademicEnrollmentsRouter } from './enrollments-router.js';
import { createAcademicPeopleRouter } from './people-router.js';
import { createAcademicReadRouter } from './read-router.js';
import { createAcademicRecordsRouter } from './records-router.js';
import { createAcademicScheduleRouter } from './schedule-router.js';
import { createAcademicSettingsRouter } from './settings-router.js';

export function createAcademicRouter(deps: AcademicDependencies, cache?: DashboardCache) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(createRequireAuth(deps));
  router.use(requireExpectedActor);
  router.use(createAcademicPeopleRouter(deps));
  router.use(createAcademicSettingsRouter(deps));
  router.use(createAcademicEnrollmentsRouter(deps));
  router.use(createAcademicScheduleRouter(deps));
  router.use(createAcademicRecordsRouter(deps));
  router.use(createAcademicReadRouter(deps, cache));
  return router;
}
