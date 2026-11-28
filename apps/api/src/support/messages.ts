import {
  paginationSchema, supportDirectorySchema, supportMessageCreateSchema, supportReplySchema, type SupportMessageSummary,
} from '@instiora/shared';
import { Router } from 'express';
import type { Types } from 'mongoose';
import { pageOffset, parse, recordId, requireRecord, requireRole } from '../academics/access.js';
import { addInboxEntry, currentPerson, mostRecent, publicPerson, publicReply, replyPage, threadSummary } from './access.js';
import { directoryPage, recipientFilter } from './directory.js';
import type { MessageThread } from './models.js';
import type { SupportDependencies } from './router.js';

function participation(userId: Types.ObjectId) {
  return { $or: [{ 'sender.userId': userId }, { 'recipient.userId': userId }] };
}

function summary(thread: MessageThread): SupportMessageSummary {
  return { ...threadSummary(thread), sender: publicPerson(thread.sender), recipient: publicPerson(thread.recipient) };
}

export function createMessagesRouter(deps: SupportDependencies) {
  const router = Router();
  const { instituteId, models, support, support: { Message, Reply, connection } } = deps;

  router.get('/messages', async (req, res) => {
    const actor = currentPerson(requireRole(res, 'student', 'teacher', 'admin', 'staff'));
    const query = parse(paginationSchema, req.query);
    const filter = { instituteId, ...participation(actor.userId) };
    const [rows, total] = await Promise.all([
      Message.find(filter).select('-body').sort(mostRecent).skip(pageOffset(query)).limit(query.limit).lean(),
      Message.countDocuments(filter),
    ]);
    res.json({ ...query, total, items: rows.map(summary) });
  });

  router.get('/messages/recipients', async (req, res) => {
    const actor = requireRole(res, 'student', 'teacher', 'admin', 'staff');
    const query = parse(supportDirectorySchema, req.query);
    res.json(await directoryPage(deps, await recipientFilter(deps, actor), query));
  });

  router.post('/messages', async (req, res) => {
    const actor = requireRole(res, 'student', 'teacher', 'admin', 'staff');
    const sender = currentPerson(actor);
    const { recipientId, subject, body } = parse(supportMessageCreateSchema, req.body);
    const row = await connection.transaction(async (session) => {
      const filter = await recipientFilter(deps, actor, recordId(recipientId), session);
      const account = requireRecord(await models.User.findOne(filter).select('displayName role').session(session).lean(), 'Recipient');
      const recipient = { userId: account._id, displayName: account.displayName, role: account.role };
      const created = new Message({ instituteId, sender, recipient, subject, body });
      await created.save({ session });
      await addInboxEntry(support, { instituteId, kind: 'message', targetId: created._id, event: 'new_message', subject }, recipient, session);
      return created;
    });
    res.status(201).json(summary(row));
  });

  router.get('/messages/:id', async (req, res) => {
    const actor = currentPerson(requireRole(res, 'student', 'teacher', 'admin', 'staff'));
    const query = parse(paginationSchema, req.query);
    const id = recordId(req.params.id);
    const row = requireRecord(await Message.findOne({ instituteId, _id: id, ...participation(actor.userId) }).lean(), 'Conversation');
    const replies = await replyPage(support, instituteId, 'message', id, query);
    res.json({ message: { ...summary(row), body: row.body }, replies });
  });

  router.post('/messages/:id/replies', async (req, res) => {
    const author = currentPerson(requireRole(res, 'student', 'teacher', 'admin', 'staff'));
    const { body } = parse(supportReplySchema, req.body);
    const id = recordId(req.params.id);
    const reply = await connection.transaction(async (session) => {
      const row = requireRecord(await Message.findOneAndUpdate(
        { instituteId, _id: id, ...participation(author.userId) }, { $currentDate: { updatedAt: true } },
        { session, new: true, timestamps: false },
      ).lean(), 'Conversation');
      const entry = { instituteId, kind: 'message', targetId: id } as const;
      const created = new Reply({ ...entry, author, body });
      await created.save({ session });
      const recipient = row.sender.userId.equals(author.userId) ? row.recipient : row.sender;
      await addInboxEntry(support, { ...entry, event: 'reply', subject: row.subject }, recipient, session);
      return created;
    });
    res.status(201).json(publicReply(reply));
  });

  return router;
}
