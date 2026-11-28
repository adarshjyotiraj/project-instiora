import type { AuthUser } from '@instiora/shared';
import { Router } from 'express';
import { createRequireAuth } from '../auth/router.js';
import { AppError } from '../errors.js';
import type { AcademicDependencies } from './access.js';
import { createAcademicEnrollmentsRouter } from './enrollments-router.js';
import { createAcademicPeopleRouter } from './people-router.js';
import { createAcademicReadRouter } from './read-router.js';
import { createAcademicRecordsRouter } from './records-router.js';
import { createAcademicScheduleRouter } from './schedule-router.js';
import { createAcademicSettingsRouter } from './settings-router.js';

export function createAcademicRouter(deps: AcademicDependencies) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(createRequireAuth(deps));
  router.use((req, res, next) => {
    const expectedActor = req.get('X-Instiora-Actor');
    const { id, role } = res.locals.user as AuthUser;
    if (expectedActor !== undefined && expectedActor !== `${id}:${role}`) {
      throw new AppError(409, 'SESSION_CHANGED', 'Your account changed. Review the current account before continuing.');
    }
    next();
  });
  router.use(createAcademicPeopleRouter(deps));
  router.use(createAcademicSettingsRouter(deps));
  router.use(createAcademicEnrollmentsRouter(deps));
  router.use(createAcademicScheduleRouter(deps));
  router.use(createAcademicRecordsRouter(deps));
  router.use(createAcademicReadRouter(deps));
  return router;
}
