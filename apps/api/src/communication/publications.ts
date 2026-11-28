import {
  campusCalendarKinds, campusCalendarQuerySchema, campusNoticeKinds, campusNoticesQuerySchema,
  campusPublicationsQuerySchema, campusPublicationWriteSchema, type AuthUser, type CampusPublication,
} from '@instiora/shared';
import { Router } from 'express';
import type { FilterQuery } from 'mongoose';
import { pageOffset, parse, recordId, requireRecord, requireRole, todayInTimeZone } from '../academics/access.js';
import { writeAudit } from '../auth/context.js';
import { AppError } from '../errors.js';
import type { Publication } from './models.js';
import type { CommunicationDependencies } from './router.js';

const newest = { publishedAt: -1, _id: -1 } as const;
const byDate = { startsOn: 1, endsOn: 1, _id: 1 } as const;
const recentlyEdited = { updatedAt: -1, _id: -1 } as const;

function response(row: Publication): CampusPublication {
  return {
    ...parse(campusPublicationWriteSchema, {
      kind: row.kind, title: row.title, body: row.body, audience: row.audience,
      ...(row.startsOn && { startsOn: row.startsOn, endsOn: row.endsOn }),
    }),
    id: row._id.toString(), updatedAt: row.updatedAt.toISOString(), publishedAt: row.publishedAt?.toISOString(),
  };
}

function audienceFilter(role: AuthUser['role']) {
  return role === 'student' ? {} : { audience: 'all' };
}

export function createCampusPublicationsRouter(deps: CommunicationDependencies) {
  const router = Router();
  const { communication: { Publication, connection }, instituteId } = deps;

  async function list(
    filter: FilterQuery<Publication>, query: { page: number; limit: number }, sort: typeof newest | typeof byDate | typeof recentlyEdited,
  ) {
    const [rows, total] = await Promise.all([
      Publication.find(filter).sort(sort).skip(pageOffset(query)).limit(query.limit).lean(),
      Publication.countDocuments(filter),
    ]);
    return { ...query, items: rows.map(response), total };
  }

  router.get('/notices', async (req, res) => {
    const actor = requireRole(res, 'student', 'teacher', 'admin', 'staff');
    const { kind, ...query } = parse(campusNoticesQuerySchema, req.query);
    res.json(await list({
      instituteId, ...audienceFilter(actor.role), kind: kind ?? { $in: campusNoticeKinds }, publishedAt: { $exists: true },
    }, query, newest));
  });

  router.get('/calendar', async (req, res) => {
    const actor = requireRole(res, 'student', 'teacher', 'admin', 'staff');
    const { kind, from, to, ...query } = parse(campusCalendarQuerySchema, req.query);
    const start = from ?? (to ? undefined : todayInTimeZone(deps.timeZone));
    res.json(await list({
      instituteId, ...audienceFilter(actor.role), kind: kind ?? { $in: campusCalendarKinds }, publishedAt: { $exists: true },
      ...(start && { endsOn: { $gte: start } }), ...(to && { startsOn: { $lte: to } }),
    }, query, byDate));
  });

  router.get('/publications', async (req, res) => {
    requireRole(res, 'admin');
    const { state, kind, section, ...query } = parse(campusPublicationsQuerySchema, req.query);
    const sectionKinds = section === 'calendar' ? campusCalendarKinds : campusNoticeKinds;
    res.json(await list({
      instituteId, ...(kind ? { kind } : section ? { kind: { $in: sectionKinds } } : {}),
      ...(state && { publishedAt: { $exists: state === 'published' } }),
    }, query, recentlyEdited));
  });

  router.get('/publications/:id', async (req, res) => {
    const actor = requireRole(res, 'student', 'teacher', 'admin', 'staff');
    const row = await Publication.findOne({
      instituteId, _id: recordId(req.params.id), ...audienceFilter(actor.role), publishedAt: { $exists: true },
    }).lean();
    res.json(response(requireRecord(row, 'Publication')));
  });

  router.post('/publications', async (req, res) => {
    requireRole(res, 'admin');
    const input = parse(campusPublicationWriteSchema, req.body);
    res.status(201).json(response(await Publication.create({ instituteId, ...input })));
  });

  router.patch('/publications/:id', async (req, res) => {
    requireRole(res, 'admin');
    const filter = { instituteId, _id: recordId(req.params.id) };
    const input = parse(campusPublicationWriteSchema, req.body);
    const row = await Publication.findOneAndUpdate(
      { ...filter, publishedAt: { $exists: false } },
      { $set: input, ...(!('startsOn' in input) && { $unset: { startsOn: 1, endsOn: 1 } }) },
      { new: true, runValidators: true },
    ).lean();
    if (!row) {
      requireRecord(await Publication.exists(filter), 'Publication');
      throw new AppError(409, 'CONFLICT', 'This item has already been published.');
    }
    res.json(response(row));
  });

  router.post('/publications/:id/publish', async (req, res) => {
    const actor = requireRole(res, 'admin');
    const id = recordId(req.params.id);
    const filter = { instituteId, _id: id };
    const row = await connection.transaction(async (session) => {
      const publishedAt = new Date();
      const updated = await Publication.findOneAndUpdate(
        { ...filter, publishedAt: { $exists: false } }, { $set: { publishedAt } }, { new: true, session },
      ).lean();
      if (!updated) return requireRecord(await Publication.findOne(filter).session(session).lean(), 'Publication');
      const page = updated.kind === 'holiday' || updated.kind === 'exam' ? 'calendar' : 'notices';
      await deps.notifyPublication({
        instituteId, kind: 'campus_publication', sourceId: id.toString(), title: updated.title,
        audience: updated.audience, href: `/${page}?publication=${id.toString()}`, publishedAt,
      }, session);
      await writeAudit(deps, res, 'campus_publication_published', recordId(actor.id), session, { entityId: id });
      return updated;
    });
    res.json(response(row));
  });

  return router;
}
