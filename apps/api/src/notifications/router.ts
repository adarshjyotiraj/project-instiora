import { paginationSchema, type AuthUser } from '@instiora/shared';
import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { pageOffset, parse, recordId, requireRecord, uniqueWrite } from '../academics/access.js';
import type { SessionDependencies } from '../auth/context.js';
import { createRequireAuth, requireExpectedActor } from '../auth/router.js';
import { AppError } from '../errors.js';
import type { Notification } from './models.js';
import type { NotificationDependencies } from './service.js';
import { activeSubscriptionAt, endpointHash, subscriptionEndpointSchema, subscriptionSchema } from './subscriptions.js';

interface NotificationRouterDependencies extends SessionDependencies, NotificationDependencies {
  vapidPublicKey?: string;
}

const settingsQuery = z.object({ endpointHash: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict();
const settingsWrite = z.object({ emailEnabled: z.boolean() }).strict();

function visibleNotifications(instituteId: Types.ObjectId, userId: Types.ObjectId, role: AuthUser['role']) {
  return { instituteId, $or: [
    { audience: 'all' },
    ...(role === 'student' ? [{ audience: 'students' }, { audience: 'individual', recipientId: userId }] : []),
  ] };
}

export function createNotificationRouter(deps: NotificationRouterDependencies) {
  const router = Router();
  const { instituteId, notifications, vapidPublicKey } = deps;
  router.use(createRequireAuth(deps), requireExpectedActor);

  function account(user: AuthUser) {
    return { instituteId, userId: new Types.ObjectId(user.id) };
  }

  async function settings(user: AuthUser, hash: string | undefined) {
    const filter = account(user);
    const [preference, subscription] = await Promise.all([
      notifications.Preference.findOne(filter).select('emailEnabled').lean(),
      vapidPublicKey && hash ? notifications.Subscription.exists({
        ...filter, endpointHash: hash, ...activeSubscriptionAt(new Date()),
      }) : null,
    ]);
    return {
      emailEnabled: preference?.emailEnabled ?? false,
      pushAvailable: Boolean(vapidPublicKey),
      vapidPublicKey: vapidPublicKey ?? null,
      pushSubscribed: Boolean(subscription),
    };
  }

  router.get('/', async (req, res) => {
    const user = res.locals.user as AuthUser;
    const { userId } = account(user);
    const query = parse(paginationSchema, req.query);
    const [result] = await notifications.Notification.aggregate<{
      items: Array<Pick<Notification, 'title' | 'body' | 'href' | 'kind' | 'createdAt'> & { id: string; readAt: Date | null }>;
      total: Array<{ count: number }>;
      unread: Array<{ count: number }>;
    }>([
      { $match: visibleNotifications(instituteId, userId, user.role) },
      { $sort: { createdAt: -1, _id: -1 } },
      { $lookup: {
        from: notifications.Receipt.collection.name,
        let: { notification: '$_id' },
        pipeline: [
          { $match: { instituteId, userId, $expr: { $eq: ['$notificationId', '$$notification'] } } },
          { $project: { _id: 0, readAt: 1 } },
        ],
        as: 'receipt',
      } },
      { $facet: {
        items: [
          { $skip: pageOffset(query) }, { $limit: query.limit },
          { $project: {
            _id: 0, id: { $toString: '$_id' }, kind: 1, title: 1, body: 1, href: 1, createdAt: 1,
            readAt: { $ifNull: [{ $first: '$receipt.readAt' }, null] },
          } },
        ],
        total: [{ $count: 'count' }],
        unread: [{ $match: { receipt: { $size: 0 } } }, { $count: 'count' }],
      } },
    ]);
    res.json({
      ...query, items: result?.items ?? [], total: result?.total[0]?.count ?? 0, unreadCount: result?.unread[0]?.count ?? 0,
    });
  });

  router.patch('/:id/read', async (req, res) => {
    const user = res.locals.user as AuthUser;
    const scoped = account(user);
    const notificationId = recordId(req.params.id);
    requireRecord(await notifications.Notification.exists({
      ...visibleNotifications(instituteId, scoped.userId, user.role), _id: notificationId,
    }), 'Notification');
    await notifications.Receipt.updateOne({ ...scoped, notificationId }, { $setOnInsert: { readAt: new Date() } }, { upsert: true });
    res.sendStatus(204);
  });

  router.post('/read-all', async (_req, res) => {
    const user = res.locals.user as AuthUser;
    const scoped = account(user);
    const readAt = new Date();
    const rows = notifications.Notification.find(visibleNotifications(instituteId, scoped.userId, user.role))
      .select('_id').lean().cursor({ batchSize: 200 });
    await rows.eachAsync(async (batch) => {
      await notifications.Receipt.bulkWrite(batch.map(({ _id }) => ({ updateOne: {
        filter: { ...scoped, notificationId: _id }, update: { $setOnInsert: { readAt } }, upsert: true,
      } })), { ordered: false });
    }, { batchSize: 200 });
    res.sendStatus(204);
  });

  router.get('/settings', async (req, res) => {
    const query = parse(settingsQuery, req.query);
    res.json(await settings(res.locals.user as AuthUser, query.endpointHash));
  });

  router.patch('/settings', async (req, res) => {
    const query = parse(settingsQuery, req.query);
    const user = res.locals.user as AuthUser;
    const { emailEnabled } = parse(settingsWrite, req.body);
    await notifications.Preference.updateOne(account(user), { $set: { emailEnabled } }, { upsert: true });
    res.json(await settings(user, query.endpointHash));
  });

  router.put('/push-subscription', async (req, res) => {
    if (!vapidPublicKey) throw new AppError(503, 'PUSH_UNAVAILABLE', 'Browser push is unavailable.');
    const { endpoint, keys, expirationTime } = parse(subscriptionSchema, req.body);
    if (expirationTime != null && expirationTime <= Date.now()) {
      throw new AppError(400, 'VALIDATION_ERROR', 'The browser subscription has expired.');
    }
    const scoped = account(res.locals.user as AuthUser);
    await uniqueWrite(() => notifications.Subscription.updateOne({ ...scoped, endpointHash: endpointHash(endpoint) }, {
      $set: { endpoint, keys, expirationTime: expirationTime ?? null },
    }, { upsert: true, runValidators: true }).exec(), 'This browser push subscription belongs to another account.');
    res.sendStatus(204);
  });

  router.delete('/push-subscription', async (req, res) => {
    const { endpoint } = parse(subscriptionEndpointSchema, req.body);
    await notifications.Subscription.deleteOne({ ...account(res.locals.user as AuthUser), endpointHash: endpointHash(endpoint) });
    res.sendStatus(204);
  });

  return router;
}
