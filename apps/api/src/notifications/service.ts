import { Types, type ClientSession } from 'mongoose';
import type { Notification, NotificationModels } from './models.js';

export interface NotificationDependencies {
  notifications: NotificationModels;
}

export async function enqueueNotification(
  { notifications }: NotificationDependencies, input: Omit<Notification, '_id'>, session: ClientSession,
) {
  const { instituteId, kind, sourceId, createdAt } = input;
  const notificationId = new Types.ObjectId();
  const result = await notifications.Notification.updateOne(
    { instituteId, kind, sourceId },
    { $setOnInsert: { ...input, _id: notificationId } },
    { upsert: true, runValidators: true, session },
  );
  if (!result.upsertedCount) return;
  await notifications.Outbox.create([{
    instituteId, notificationId, key: `dispatch:${notificationId}`, stage: 'dispatch', availableAt: createdAt, attempts: 0,
  }], { session });
}

export async function enqueueCampusPublicationNotification(
  deps: NotificationDependencies,
  input: Pick<Notification, 'instituteId' | 'sourceId' | 'title' | 'href'> & {
    kind: 'campus_publication'; audience: 'all' | 'students'; publishedAt: Date;
  },
  session: ClientSession,
) {
  const { publishedAt, ...publication } = input;
  await enqueueNotification(deps, { ...publication, createdAt: publishedAt }, session);
}
