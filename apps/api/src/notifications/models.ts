import { Schema, type Connection, type Model, type Types } from 'mongoose';

export const notificationKinds = ['low_attendance', 'installment_upcoming', 'installment_overdue', 'campus_publication'] as const;
export type NotificationKind = typeof notificationKinds[number];
export type NotificationAudience = 'all' | 'students' | 'individual';

interface ScopedRow {
  _id: Types.ObjectId;
  instituteId: Types.ObjectId;
}

export interface Notification extends ScopedRow {
  kind: NotificationKind;
  sourceId: string;
  title: string;
  body?: string;
  href: string;
  audience: NotificationAudience;
  recipientId?: Types.ObjectId;
  createdAt: Date;
}

interface Receipt extends ScopedRow {
  userId: Types.ObjectId;
  notificationId: Types.ObjectId;
  readAt: Date;
}

interface Preference extends ScopedRow {
  userId: Types.ObjectId;
  emailEnabled: boolean;
}

export interface PushSubscription extends ScopedRow {
  userId: Types.ObjectId;
  endpointHash: string;
  endpoint: string;
  expirationTime: number | null;
  keys: { p256dh: string; auth: string };
}

export type NotificationStage = 'dispatch' | 'email' | 'push';

export interface NotificationJob extends ScopedRow {
  notificationId: Types.ObjectId;
  key: string;
  stage: NotificationStage;
  availableAt: Date;
  attempts: number;
  claimToken?: string;
  finishedAt?: Date;
  cursor?: Types.ObjectId;
  userId?: Types.ObjectId;
  subscriptionId?: Types.ObjectId;
}

interface ReminderLease extends ScopedRow {
  availableAt: Date;
  claimToken?: string;
}

const reference = { type: Schema.Types.ObjectId, required: true } as const;
const instituteId = { ...reference, immutable: true } as const;
const userId = reference;
const notificationId = reference;
const options = (collection: string) => ({ collection, strict: 'throw', autoIndex: true }) as const;

const notificationSchema = new Schema<Notification>({
  instituteId,
  kind: { type: String, required: true, enum: [...notificationKinds] },
  sourceId: { type: String, required: true },
  title: { type: String, required: true },
  body: String,
  href: { type: String, required: true },
  audience: { type: String, required: true, enum: ['all', 'students', 'individual'] },
  recipientId: Schema.Types.ObjectId,
  createdAt: { type: Date, required: true },
}, options('notifications'));
notificationSchema.index({ instituteId: 1, kind: 1, sourceId: 1 }, { unique: true });
notificationSchema.index({ instituteId: 1, audience: 1, createdAt: -1, _id: -1 });
notificationSchema.index({ instituteId: 1, recipientId: 1, audience: 1, createdAt: -1, _id: -1 });

const receiptSchema = new Schema<Receipt>({
  instituteId, userId, notificationId,
  readAt: { type: Date, required: true },
}, options('notification_receipts'));
receiptSchema.index({ instituteId: 1, userId: 1, notificationId: 1 }, { unique: true });

const preferenceSchema = new Schema<Preference>({
  instituteId, userId,
  emailEnabled: { type: Boolean, required: true },
}, options('notification_preferences'));
preferenceSchema.index({ instituteId: 1, userId: 1 }, { unique: true });

const pushSchema = new Schema<PushSubscription>({
  instituteId, userId: { ...userId, immutable: true },
  endpoint: { type: String, required: true },
  endpointHash: { type: String, required: true },
  expirationTime: { type: Number, default: null },
  keys: {
    p256dh: { type: String, required: true },
    auth: { type: String, required: true },
  },
}, options('notification_push_subscriptions'));
pushSchema.index({ instituteId: 1, endpointHash: 1 }, { unique: true });
pushSchema.index({ instituteId: 1, userId: 1 });

const jobSchema = new Schema<NotificationJob>({
  instituteId, notificationId,
  key: { type: String, required: true },
  stage: { type: String, required: true, enum: ['dispatch', 'email', 'push'] },
  availableAt: { type: Date, required: true },
  attempts: { type: Number, required: true },
  claimToken: String,
  finishedAt: Date,
  cursor: Schema.Types.ObjectId,
  userId: Schema.Types.ObjectId,
  subscriptionId: Schema.Types.ObjectId,
}, options('notification_outbox'));
jobSchema.index({ instituteId: 1, key: 1 }, { unique: true });
jobSchema.index({ instituteId: 1, finishedAt: 1, availableAt: 1, _id: 1 });
jobSchema.index({ finishedAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

const reminderLeaseSchema = new Schema<ReminderLease>({
  instituteId,
  availableAt: { type: Date, required: true },
  claimToken: String,
}, options('notification_reminder_leases'));
reminderLeaseSchema.index({ instituteId: 1 }, { unique: true });

export function createNotificationModels(connection: Connection) {
  function model<T>(name: string, schema: Schema<T>) {
    return (connection.models[name] as Model<T> | undefined) ?? connection.model(name, schema);
  }

  const models = {
    Notification: model('Notification', notificationSchema),
    Receipt: model('NotificationReceipt', receiptSchema),
    Preference: model('NotificationPreference', preferenceSchema),
    Subscription: model('NotificationPushSubscription', pushSchema),
    Outbox: model('NotificationOutbox', jobSchema),
    ReminderLease: model('NotificationReminderLease', reminderLeaseSchema),
  };
  return {
    ...models,
    connection,
    async initialize() {
      await Promise.all(Object.values(models).map((entry) => entry.init()));
    },
  };
}

export type NotificationModels = ReturnType<typeof createNotificationModels>;
