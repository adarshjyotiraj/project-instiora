import type { AcademicPage, AuthUser, SupportActor, SupportInboxItem, SupportReply, SupportThreadKind } from '@instiora/shared';
import type { ClientSession, Types } from 'mongoose';
import { pageOffset, recordId } from '../academics/access.js';
import type { InboxEntry, SupportModels, SupportPerson, ThreadReply } from './models.js';

export type PageQuery = { page: number; limit: number };
export const mostRecent = { updatedAt: -1, _id: -1 } as const;
export const newestFirst = { createdAt: -1, _id: -1 } as const;

export function currentPerson({ id, displayName, role }: AuthUser): SupportPerson {
  return { userId: recordId(id), displayName, role };
}

export function publicPerson({ userId, displayName, role }: SupportPerson): SupportActor {
  return { id: userId.toString(), displayName, role };
}

export function threadSummary({ _id, subject, createdAt, updatedAt }: {
  _id: Types.ObjectId; subject: string; createdAt: Date; updatedAt: Date;
}) {
  return { id: _id.toString(), subject, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() };
}

export function publicReply({ _id, author, body, createdAt }: ThreadReply): SupportReply {
  return { id: _id.toString(), author: publicPerson(author), body, createdAt: createdAt.toISOString() };
}

export async function replyPage(
  { Reply }: SupportModels, instituteId: Types.ObjectId, kind: SupportThreadKind, targetId: Types.ObjectId, query: PageQuery,
  session: ClientSession | null = null,
): Promise<AcademicPage<SupportReply>> {
  const filter = { instituteId, kind, targetId };
  const rows = await Reply.find(filter).sort(newestFirst).skip(pageOffset(query)).limit(query.limit).session(session).lean();
  const total = await Reply.countDocuments(filter).session(session);
  return { ...query, items: rows.map(publicReply), total };
}

export async function addInboxEntry(
  { Inbox }: SupportModels, entry: Pick<InboxEntry, 'instituteId' | 'kind' | 'targetId' | 'event' | 'subject'>,
  recipient: SupportPerson, session: ClientSession,
) {
  await Inbox.create([{
    ...entry, recipientId: recipient.userId, ...(entry.kind === 'grievance' && { recipientRole: recipient.role }),
  }], { session });
}

export function publicInbox({ _id, kind, targetId, subject, event, createdAt, readAt }: InboxEntry): SupportInboxItem {
  return {
    id: _id.toString(), kind, targetId: targetId.toString(), subject, event,
    createdAt: createdAt.toISOString(), readAt: readAt?.toISOString() ?? null,
  };
}
