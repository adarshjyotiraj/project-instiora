import { randomUUID } from 'node:crypto';
import type { FilterQuery } from 'mongoose';
import type { Logger } from 'pino';
import { todayInTimeZone } from '../academics/access.js';
import type { SessionDependencies } from '../auth/context.js';
import type { ApiConfig } from '../env.js';
import type { User } from '../models/auth.js';
import { createNotificationDelivery } from './delivery.js';
import type { Notification, NotificationJob } from './models.js';
import { enqueueDueInstallmentReminders, type FeeReminderSource } from './reminders.js';
import type { NotificationDependencies } from './service.js';
import { activeSubscriptionAt } from './subscriptions.js';

interface WorkerDependencies extends SessionDependencies, NotificationDependencies {
  config: ApiConfig;
  logger: Logger;
  feeReminderSource: FeeReminderSource;
}

const claimMs = 60_000;
const maxAttempts = 5;
const dispatchPageSize = 100;
const outboxPollMs = 1_000;
const scannerPollMs = 60_000;
const reminderIntervalMs = 10 * 60_000;

export function createNotificationWorker(deps: WorkerDependencies) {
  const { config, instituteId, models, notifications, logger, feeReminderSource } = deps;
  const delivery = createNotificationDelivery(config);
  const outbox = notifications.Outbox;
  let closed = false;
  let outboxTimer: ReturnType<typeof setTimeout> | undefined;
  let reminderTimer: ReturnType<typeof setTimeout> | undefined;

  function recipientFilter({ audience, recipientId }: Notification): FilterQuery<User> {
    return {
      instituteId, active: true,
      ...(audience !== 'all' && { role: 'student' }),
      ...(audience === 'individual' && { _id: recipientId }),
    };
  }

  async function claim(now: Date) {
    const claimToken = randomUUID();
    return outbox.findOneAndUpdate(
      { instituteId, finishedAt: null, availableAt: { $lte: now } },
      { $set: { claimToken, availableAt: new Date(now.getTime() + claimMs) }, $inc: { attempts: 1 } },
      { new: true, sort: { availableAt: 1, _id: 1 } },
    ).lean();
  }

  async function dispatch(job: NotificationJob, notification: Notification) {
    if (!delivery.email && !delivery.push) return undefined;
    const filter = recipientFilter(notification);
    if (job.cursor && notification.audience === 'individual') return undefined;
    if (job.cursor) filter._id = { $gt: job.cursor };
    const recipients = await models.User.find(filter).select('_id').sort('_id').limit(dispatchPageSize).lean();
    if (!recipients.length) return undefined;
    const ids = recipients.map(({ _id }) => _id);
    const now = new Date();
    const [emails, pushes] = await Promise.all([
      delivery.email ? notifications.Preference.find({ instituteId, userId: { $in: ids }, emailEnabled: true })
        .select('userId').lean() : [],
      delivery.push ? notifications.Subscription.find({ instituteId, userId: { $in: ids }, ...activeSubscriptionAt(now) })
        .select('userId').lean() : [],
    ]);
    const jobs = [
      ...emails.map(({ userId }) => ({ key: `email:${job.notificationId}:${userId}`, stage: 'email', userId } as const)),
      ...pushes.map(({ _id, userId }) => ({
        key: `push:${job.notificationId}:${_id}:${userId}`, stage: 'push', userId, subscriptionId: _id,
      } as const)),
    ];
    if (jobs.length) {
      await outbox.bulkWrite(jobs.map((target) => ({ updateOne: {
        filter: { instituteId, key: target.key }, upsert: true,
        update: { $setOnInsert: { ...target, notificationId: job.notificationId, availableAt: now, attempts: 0 } },
      } })), { ordered: false });
    }
    return recipients.length === dispatchPageSize ? recipients.at(-1)?._id : undefined;
  }

  async function send(job: NotificationJob, notification: Notification) {
    if (!job.userId) return;
    const filter = recipientFilter(notification);
    if (notification.recipientId && !notification.recipientId.equals(job.userId)) return;
    const user = await models.User.findOne({ ...filter, _id: job.userId }).select('role email').lean();
    if (!user) return;
    if (job.stage === 'email' && delivery.email && user.email &&
        await notifications.Preference.exists({ instituteId, userId: job.userId, emailEnabled: true })) {
      const portal = user.role === 'student' ? config.STUDENT_WEB_URL : config.STAFF_WEB_URL;
      await delivery.email(user.email, portal, `${job.notificationId}-${job.userId}`);
    }
    if (job.stage === 'push' && delivery.push && job.subscriptionId) {
      const subscription = await notifications.Subscription.findOne({
        instituteId, userId: job.userId, _id: job.subscriptionId, ...activeSubscriptionAt(new Date()),
      }).lean();
      if (subscription && await delivery.push(subscription, job.notificationId.toHexString()) === 'expired') {
        await notifications.Subscription.deleteOne({ instituteId, userId: job.userId, _id: subscription._id,
          endpointHash: subscription.endpointHash, 'keys.p256dh': subscription.keys.p256dh });
      }
    }
  }

  async function process(job: NotificationJob) {
    const claim = { instituteId, _id: job._id, claimToken: job.claimToken };
    try {
      if (job.attempts > maxAttempts) throw new Error('Delivery attempt limit');
      const notification = await notifications.Notification.findOne({ instituteId, _id: job.notificationId }).lean();
      let cursor;
      if (notification) {
        if (job.stage === 'dispatch') cursor = await dispatch(job, notification);
        else await send(job, notification);
      }
      const state = cursor ? { cursor, availableAt: new Date(), attempts: 0 } : { finishedAt: new Date() };
      await outbox.updateOne(claim, { $set: state, $unset: { claimToken: 1 } });
    } catch {
      const exhausted = job.attempts >= maxAttempts;
      logger.warn({ jobId: job._id.toHexString(), stage: job.stage, attempts: job.attempts, exhausted }, 'Notification delivery attempt failed');
      const state = exhausted ? { finishedAt: new Date() } : { availableAt: new Date(Date.now() + 5_000 * 2 ** (job.attempts - 1)) };
      await outbox.updateOne(claim, { $set: state, $unset: { claimToken: 1 } });
    }
  }

  async function scan() {
    const lease = notifications.ReminderLease;
    const now = new Date();
    await lease.updateOne({ instituteId }, { $setOnInsert: { availableAt: now } }, { upsert: true });
    const claimToken = randomUUID();
    const claim = await lease.findOneAndUpdate({ instituteId, availableAt: { $lte: now } }, {
      $set: { claimToken, availableAt: new Date(now.getTime() + reminderIntervalMs) },
    }, { new: true }).lean();
    if (!claim) return;
    try {
      await enqueueDueInstallmentReminders(deps, feeReminderSource, todayInTimeZone(config.INSTITUTE_TIME_ZONE), () => !closed);
      await lease.updateOne({ instituteId, claimToken }, {
        $set: { availableAt: new Date(Date.now() + (closed ? scannerPollMs : reminderIntervalMs)) }, $unset: { claimToken: 1 },
      });
    } catch (error) {
      await lease.updateOne({ instituteId, claimToken }, {
        $set: { availableAt: new Date(Date.now() + scannerPollMs) }, $unset: { claimToken: 1 },
      });
      throw error;
    }
  }

  async function drainOutbox() {
    try {
      for (let limit = 0; !closed && limit < 30; limit++) {
        const job = await claim(new Date());
        if (!job) break;
        await process(job);
      }
    } catch {
      logger.warn('Notification outbox worker failed');
    } finally {
      if (!closed) outboxTimer = setTimeout(() => { outboxRun = drainOutbox(); }, outboxPollMs).unref();
    }
  }

  async function checkReminders() {
    try {
      if (!closed) await scan();
    } catch {
      logger.warn('Could not scan fee installment reminders');
    } finally {
      if (!closed) reminderTimer = setTimeout(() => { reminderRun = checkReminders(); }, scannerPollMs).unref();
    }
  }

  let outboxRun = drainOutbox();
  let reminderRun = checkReminders();
  return {
    async close() {
      closed = true;
      clearTimeout(outboxTimer);
      clearTimeout(reminderTimer);
      await Promise.allSettled([outboxRun, reminderRun]);
      delivery.close();
    },
  };
}
