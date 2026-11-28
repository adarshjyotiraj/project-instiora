import { paginationSchema, type AuthUser } from '@instiora/shared';
import { Router } from 'express';
import { pageOffset, parse, recordId, requireRecord, type AcademicDependencies } from '../academics/access.js';
import { createRequireAuth, requireExpectedActor } from '../auth/router.js';
import { newestFirst, publicInbox } from './access.js';
import { createGrievanceRouter } from './grievances.js';
import { createMessagesRouter } from './messages.js';
import type { SupportModels } from './models.js';

export interface SupportDependencies extends AcademicDependencies { support: SupportModels }

export function createSupportRouter(deps: SupportDependencies) {
  const router = Router();
  const { instituteId, support: { Inbox } } = deps;
  const inboxFilter = ({ id, role }: AuthUser) => ({
    instituteId, recipientId: recordId(id), $or: [{ kind: 'message' }, { kind: 'grievance', recipientRole: role }],
  });
  router.use(createRequireAuth(deps), requireExpectedActor);

  router.get('/inbox', async (req, res) => {
    const query = parse(paginationSchema, req.query);
    const filter = inboxFilter(res.locals.user as AuthUser);
    const [rows, total] = await Promise.all([
      Inbox.find(filter).sort(newestFirst).skip(pageOffset(query)).limit(query.limit).lean(), Inbox.countDocuments(filter),
    ]);
    res.json({ ...query, total, items: rows.map(publicInbox) });
  });

  router.get('/inbox/unread-count', async (_req, res) => {
    const unreadCount = await Inbox.countDocuments({ ...inboxFilter(res.locals.user as AuthUser), readAt: null });
    res.json({ unreadCount });
  });

  router.patch('/inbox/:id/read', async (req, res) => {
    const filter = { ...inboxFilter(res.locals.user as AuthUser), _id: recordId(req.params.id) };
    const { matchedCount } = await Inbox.updateOne({ ...filter, readAt: null }, { $currentDate: { readAt: true } });
    if (matchedCount === 0) requireRecord(await Inbox.exists(filter), 'Inbox item');
    res.sendStatus(204);
  });

  router.use(createGrievanceRouter(deps), createMessagesRouter(deps));
  return router;
}
