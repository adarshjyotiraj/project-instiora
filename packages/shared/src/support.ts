import { z } from 'zod';
import { objectIdSchema, type AcademicPage } from './academics.js';
import { paginationSchema, type Role } from './identity.js';

export const grievanceStatuses = ['open', 'in_progress', 'resolved'] as const;
export const supportThreadKinds = ['grievance', 'message'] as const;
export const supportInboxEvents = ['assigned', 'updated', 'reply', 'new_message'] as const;
export const supportSubjectLimit = 160;
export const supportBodyLimit = 4_000;

const subject = z.string().trim().min(1, 'Enter a subject').max(supportSubjectLimit);
const body = z.string().trim().min(1, 'Enter a message').max(supportBodyLimit);
export const grievanceCreateSchema = z.object({ subject, body }).strict();
export const grievanceListSchema = paginationSchema.extend({ status: z.enum(grievanceStatuses).optional() });
export const grievanceTriageSchema = z.object({
  revision: z.number().int().nonnegative(),
  status: z.enum(grievanceStatuses).optional(),
  assignedTeacherId: objectIdSchema.nullable().optional(),
}).strict().refine(({ status, assignedTeacherId }) => status !== undefined || assignedTeacherId !== undefined, {
  message: 'Choose a status or teacher',
});
export const supportMessageCreateSchema = grievanceCreateSchema.extend({ recipientId: objectIdSchema });
export const supportReplySchema = z.object({ body }).strict();
export const supportDirectorySchema = paginationSchema.extend({ q: z.string().trim().max(80).optional() });

export type GrievanceStatus = typeof grievanceStatuses[number];
export type SupportThreadKind = typeof supportThreadKinds[number];
export type SupportInboxEvent = typeof supportInboxEvents[number];
export interface SupportActor { id: string; displayName: string; role: Role }
export interface SupportReply { id: string; author: SupportActor; body: string; createdAt: string }
interface SupportThreadSummary { id: string; subject: string; createdAt: string; updatedAt: string }

export interface GrievanceSummary extends SupportThreadSummary {
  student: SupportActor;
  assignedTeacher: SupportActor | null;
  status: GrievanceStatus;
  revision: number;
}
export interface GrievanceDetail {
  grievance: GrievanceSummary & { body: string };
  replies: AcademicPage<SupportReply>;
}
export interface SupportMessageSummary extends SupportThreadSummary { sender: SupportActor; recipient: SupportActor }
export interface SupportMessageDetail {
  message: SupportMessageSummary & { body: string };
  replies: AcademicPage<SupportReply>;
}
export interface SupportInboxItem {
  id: string;
  kind: SupportThreadKind;
  event: SupportInboxEvent;
  targetId: string;
  subject: string;
  createdAt: string;
  readAt: string | null;
}
