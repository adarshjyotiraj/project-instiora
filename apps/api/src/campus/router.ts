import {
  campusModuleSchema, campusModuleUpdateSchema, campusServiceSchema, campusServices, campusServiceUpdateSchema,
  emptyInstituteDirectory, instituteDirectorySchema, paginationSchema, type StudentServiceRow,
} from '@instiora/shared';
import { Router } from 'express';
import { z } from 'zod';
import { pageOffset, parse, recordId, requireRecord, requireRole, type AcademicDependencies } from '../academics/access.js';
import { getInstitute, writeAudit } from '../auth/context.js';
import { createRequireAuth, requireExpectedActor } from '../auth/router.js';
import { createTransportRouter } from '../campus-transport/router.js';
import type { TransportModels } from '../campus-transport/models.js';
import { AppError } from '../errors.js';
import type { S3Storage } from '../storage/s3.js';
import { createCampusAccess } from './access.js';
import { createGalleryRouter } from './gallery/router.js';
import { createLibraryRouter } from './library/router.js';
import type { LibraryModels } from './library/models.js';
import type { CampusModels } from './models.js';
import { createQrAttendanceRouter } from './qr/router.js';
import type { QrAttendanceModels } from './qr/models.js';

interface CampusDependencies extends AcademicDependencies {
  campus: CampusModels;
  transport: TransportModels;
  library: LibraryModels;
  qr: QrAttendanceModels;
  storage?: S3Storage;
}

const serviceQuery = paginationSchema.extend({ q: z.string().trim().max(80).optional() });

export function createCampusRouter(deps: CampusDependencies) {
  const router = Router();
  const { instituteId, models, campus } = deps;
  const access = createCampusAccess(deps);
  router.use(createRequireAuth(deps), requireExpectedActor);

  router.get('/modules', async (_req, res) => {
    res.json(await access.availability());
  });

  router.put('/modules/:module', async (req, res) => {
    const admin = requireRole(res, 'admin');
    const module = parse(campusModuleSchema, req.params.module);
    const { enabled } = parse(campusModuleUpdateSchema, req.body);
    await campus.InstituteModule.db.transaction(async (session) => {
      const entry = await campus.InstituteModule.findOneAndUpdate(
        { instituteId, module }, { $set: { enabled } }, { upsert: true, new: true, session, runValidators: true },
      ).orFail();
      await writeAudit(deps, res, 'campus_module_updated', recordId(admin.id), session, { entityId: entry._id });
    });
    res.json(await access.availability());
  });

  router.get('/services', async (req, res) => {
    requireRole(res, 'admin');
    const { q, page, limit } = parse(serviceQuery, req.query);
    const search = q && new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const filter = { instituteId, role: 'student', active: true, ...(search && {
      $or: [{ displayName: search }, { username: search }],
    }) };
    const [students, total] = await Promise.all([
      models.User.find(filter).select('displayName username').sort({ displayName: 1, _id: 1 })
        .skip(pageOffset({ page, limit })).limit(limit).lean(),
      models.User.countDocuments(filter),
    ]);
    const services = await campus.StudentService.find({
      instituteId, studentId: { $in: students.map(({ _id }) => _id) }, active: true,
    }).lean();
    const active = new Set(services.map(({ studentId, service }) => `${studentId}:${service}`));
    const items: StudentServiceRow[] = students.map(({ _id, displayName, username }) => ({
      id: _id.toHexString(), displayName, username,
      services: Object.fromEntries(campusServices.map((service) => [service, active.has(`${_id}:${service}`)])) as StudentServiceRow['services'],
    }));
    res.json({ page, limit, total, items });
  });

  router.put('/services/:studentId/:service', async (req, res) => {
    const admin = requireRole(res, 'admin');
    const studentId = recordId(req.params.studentId);
    const service = parse(campusServiceSchema, req.params.service);
    const { active } = parse(campusServiceUpdateSchema, req.body);
    await campus.StudentService.db.transaction(async (session) => {
      requireRecord(await models.User.exists({ _id: studentId, instituteId, role: 'student', active: true }).session(session), 'Student');
      const entry = await campus.StudentService.findOneAndUpdate(
        { instituteId, studentId, service }, { $set: { active } }, { upsert: true, new: true, session, runValidators: true },
      ).orFail();
      await writeAudit(deps, res, 'campus_service_updated', recordId(admin.id), session, { entityId: entry._id, studentId });
    });
    res.json({ active });
  });

  router.get('/directory', async (_req, res) => {
    const { name, directory } = await getInstitute(deps);
    res.json({ name, directory: directory ?? emptyInstituteDirectory });
  });

  router.put('/directory', async (req, res) => {
    const admin = requireRole(res, 'admin');
    const directory = parse(instituteDirectorySchema, req.body);
    const updated = await models.Institute.db.transaction(async (session) => {
      const institute = requireRecord(await models.Institute.findOneAndUpdate(
        { _id: instituteId, instituteId }, { $set: { directory } }, { session, new: true, runValidators: true },
      ).lean(), 'Institute');
      await writeAudit(deps, res, 'institute_directory_updated', recordId(admin.id), session, { entityId: institute._id });
      return institute;
    });
    res.json({ name: updated.name, directory });
  });

  router.use('/transport', createTransportRouter({
    ...deps, moduleEnabled: () => access.moduleEnabled('transport'),
    studentServiceActive: (studentId) => access.studentServiceActive(studentId, 'transport'),
  }));
  router.use('/library', createLibraryRouter({ ...deps, gate: access.gate }));
  router.use('/gallery', createGalleryRouter({ ...deps, gate: access.gate }));
  router.use('/qr', createQrAttendanceRouter({
    ...deps,
    async requireModule(module) {
      if (!await access.moduleEnabled(module)) {
        throw new AppError(404, 'CAMPUS_MODULE_DISABLED', 'QR attendance is disabled.');
      }
    },
  }));
  return router;
}
