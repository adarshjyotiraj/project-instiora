import {
  grievanceStatuses, roles, supportBodyLimit, supportInboxEvents, supportSubjectLimit, supportThreadKinds,
  type GrievanceStatus, type Role, type SupportInboxEvent, type SupportThreadKind,
} from '@instiora/shared';
import { Schema, type Connection, type Model, type Types } from 'mongoose';

interface StoredRecord { _id: Types.ObjectId; instituteId: Types.ObjectId; createdAt: Date; updatedAt: Date }
export interface SupportPerson { userId: Types.ObjectId; displayName: string; role: Role }
interface TicketThread extends StoredRecord { subject: string; body: string }
export interface Grievance extends TicketThread {
  student: SupportPerson;
  assignedTeacher: SupportPerson | null;
  status: GrievanceStatus;
  revision: number;
}
export interface MessageThread extends TicketThread { sender: SupportPerson; recipient: SupportPerson }
export interface ThreadReply extends StoredRecord {
  kind: SupportThreadKind;
  targetId: Types.ObjectId;
  author: SupportPerson;
  body: string;
}
export interface InboxEntry extends StoredRecord {
  recipientId: Types.ObjectId;
  recipientRole?: Role;
  targetId: Types.ObjectId;
  subject: string;
  kind: SupportThreadKind;
  event: SupportInboxEvent;
  readAt: Date | null;
}

const reference = { type: Schema.Types.ObjectId, required: true, immutable: true } as const;
const text = (maxlength: number) => ({ type: String, required: true, trim: true, maxlength } as const);
const options = (collection: string) => ({ collection, timestamps: true, strict: 'throw', autoIndex: true } as const);
const person = new Schema<SupportPerson>({
  userId: reference,
  displayName: text(160),
  role: { type: String, required: true, enum: [...roles] },
}, { _id: false, strict: 'throw' });
const ticket = { instituteId: reference, subject: text(supportSubjectLimit), body: text(supportBodyLimit) };

const grievanceSchema = new Schema<Grievance>({
  ...ticket,
  student: { type: person, required: true, immutable: true },
  assignedTeacher: { type: person, default: null },
  status: { type: String, required: true, enum: [...grievanceStatuses] },
  revision: { type: Number, required: true, default: 0, min: 0 },
}, options('campus_grievances'));
grievanceSchema.index({ instituteId: 1, updatedAt: -1, _id: -1 });
grievanceSchema.index({ instituteId: 1, status: 1, updatedAt: -1, _id: -1 });
grievanceSchema.index({ instituteId: 1, 'student.userId': 1, updatedAt: -1, _id: -1 });
grievanceSchema.index({ instituteId: 1, 'assignedTeacher.userId': 1, updatedAt: -1, _id: -1 });

const messageSchema = new Schema<MessageThread>({
  ...ticket,
  sender: { type: person, required: true, immutable: true },
  recipient: { type: person, required: true, immutable: true },
}, options('campus_message_threads'));
messageSchema.index({ instituteId: 1, 'sender.userId': 1, updatedAt: -1, _id: -1 });
messageSchema.index({ instituteId: 1, 'recipient.userId': 1, updatedAt: -1, _id: -1 });

const replySchema = new Schema<ThreadReply>({
  instituteId: reference,
  kind: { type: String, required: true, immutable: true, enum: [...supportThreadKinds] },
  targetId: reference,
  author: { type: person, required: true, immutable: true },
  body: text(supportBodyLimit),
}, options('campus_support_replies'));
replySchema.index({ instituteId: 1, kind: 1, targetId: 1, createdAt: -1, _id: -1 });

const inboxSchema = new Schema<InboxEntry>({
  instituteId: reference,
  recipientId: reference,
  recipientRole: { type: String, immutable: true, enum: [...roles] },
  kind: { type: String, required: true, immutable: true, enum: [...supportThreadKinds] },
  event: { type: String, required: true, immutable: true, enum: [...supportInboxEvents] },
  targetId: reference,
  subject: text(supportSubjectLimit),
  readAt: { type: Date, default: null },
}, options('campus_support_inbox'));
inboxSchema.index({ instituteId: 1, recipientId: 1, createdAt: -1, _id: -1 });
inboxSchema.index({ instituteId: 1, recipientId: 1, readAt: 1 });
inboxSchema.index({ instituteId: 1, recipientId: 1, kind: 1, targetId: 1 });

export function createSupportModels(connection: Connection) {
  function model<T>(name: string, schema: Schema<T>) {
    return (connection.models[name] as Model<T> | undefined) ?? connection.model(name, schema);
  }
  const models = {
    Grievance: model('CampusGrievance', grievanceSchema),
    Message: model('CampusMessageThread', messageSchema),
    Reply: model('CampusSupportReply', replySchema),
    Inbox: model('CampusSupportInbox', inboxSchema),
  };
  return {
    ...models,
    connection,
    async initialize() {
      await Promise.all(Object.values(models).map((recordModel) => recordModel.init()));
    },
  };
}

export type SupportModels = ReturnType<typeof createSupportModels>;
