import { Types } from 'mongoose';
import { enqueueNotification, type NotificationDependencies } from './service.js';

export type FeeReminderSource = (query: { from?: string; through: string; cursor?: string; limit: number }) => Promise<{
  items: Array<{ installmentId: string; studentId: string; dueOn: string; title: string }>;
  nextCursor?: string;
}>;

interface ReminderDependencies extends NotificationDependencies {
  instituteId: Types.ObjectId;
}

const pageSize = 100;

export async function enqueueDueInstallmentReminders(
  { notifications, instituteId }: ReminderDependencies,
  source: FeeReminderSource,
  today: string,
  shouldContinue = () => true,
) {
  const upcoming = new Date(`${today}T00:00:00.000Z`);
  upcoming.setUTCDate(upcoming.getUTCDate() + 3);
  const through = upcoming.toISOString().slice(0, 10);
  let cursor: string | undefined;
  do {
    const page = await source({ through, cursor, limit: pageSize });
    const createdAt = new Date();
    await notifications.connection.transaction(async (session) => {
      for (const installment of page.items) {
        const { installmentId, studentId, dueOn } = installment;
        const overdue = dueOn < today;
        await enqueueNotification({ notifications }, {
          instituteId, kind: overdue ? 'installment_overdue' : 'installment_upcoming', sourceId: installmentId,
          title: overdue ? 'Fee installment overdue' : 'Fee installment due soon',
          body: overdue ? `An installment due on ${dueOn} has a pending balance.` : `A fee installment is due on ${dueOn}.`,
          href: '/fees', audience: 'individual', recipientId: new Types.ObjectId(studentId), createdAt,
        }, session);
      }
    });
    cursor = page.nextCursor;
  } while (cursor && shouldContinue());
}
