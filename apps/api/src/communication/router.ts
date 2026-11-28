import { Router } from 'express';
import type { ClientSession, Types } from 'mongoose';
import type { AcademicDependencies } from '../academics/access.js';
import { createRequireAuth, requireExpectedActor } from '../auth/router.js';
import { createCampusLeaveRouter } from './leaves.js';
import type { CommunicationModels, Publication } from './models.js';
import { createCampusPublicationsRouter } from './publications.js';
import { createCampusSyllabusRouter } from './syllabus.js';

export interface CampusPublicationAlert {
  instituteId: Types.ObjectId;
  kind: 'campus_publication';
  sourceId: string;
  title: string;
  href: string;
  audience: Publication['audience'];
  publishedAt: Date;
}

export interface CommunicationDependencies extends AcademicDependencies {
  communication: CommunicationModels;
  notifyPublication: (alert: CampusPublicationAlert, session: ClientSession) => Promise<void>;
}

export function createCommunicationRouter(deps: CommunicationDependencies) {
  const router = Router();
  router.use(createRequireAuth(deps));
  router.use(requireExpectedActor);
  router.use(createCampusPublicationsRouter(deps));
  router.use(createCampusLeaveRouter(deps));
  router.use(createCampusSyllabusRouter(deps));
  return router;
}
