import { z } from 'zod';
import { academicDateSchema, objectIdSchema } from './academics.js';
import { paginationSchema } from './identity.js';

export const campusNoticeKinds = ['circular', 'news', 'event'] as const;
export const campusCalendarKinds = ['holiday', 'exam', 'event'] as const;
export const campusPublicationKinds = ['circular', 'news', 'event', 'holiday', 'exam'] as const;
export const campusAudiences = ['all', 'students'] as const;
export const campusLeaveStatuses = ['pending', 'approved', 'rejected'] as const;

const title = z.string().trim().min(1, 'Enter a title').max(120);
const body = z.string().trim().min(1, 'Enter the details').max(8_000);
const orderedDates = { path: ['endsOn'], message: 'End date must be on or after the start date' };
const dateRange = { startsOn: academicDateSchema, endsOn: academicDateSchema };
const publicationFields = { title, body, audience: z.enum(campusAudiences) };

export const campusPublicationWriteSchema = z.discriminatedUnion('kind', [
  z.object({ ...publicationFields, kind: z.enum(['circular', 'news']) }).strict(),
  z.object({ ...publicationFields, ...dateRange, kind: z.enum(campusCalendarKinds) }).strict(),
]).refine((input) => !('startsOn' in input) || input.startsOn <= input.endsOn, orderedDates);

export const campusNoticesQuerySchema = paginationSchema.extend({ kind: z.enum(campusNoticeKinds).optional() });
export const campusCalendarQuerySchema = paginationSchema.extend({
  kind: z.enum(campusCalendarKinds).optional(),
  from: academicDateSchema.optional(),
  to: academicDateSchema.optional(),
}).refine(({ from, to }) => !from || !to || from <= to, {
  path: ['to'], message: 'End date must be on or after the start date',
});
export const campusPublicationsQuerySchema = paginationSchema.extend({
  kind: z.enum(campusPublicationKinds).optional(), state: z.enum(['draft', 'published']).optional(),
  section: z.enum(['notices', 'calendar']).optional(),
}).refine(({ kind, section }) => !kind || !section || (section === 'notices' ? campusNoticeKinds : campusCalendarKinds)
  .some((allowed) => allowed === kind), { path: ['kind'], message: 'Choose a category that belongs in this section' });

export const campusLeaveChoicesSchema = paginationSchema.extend(dateRange)
  .refine(({ startsOn, endsOn }) => startsOn <= endsOn, orderedDates);
export const campusLeaveWriteSchema = z.object({
  ...dateRange, slotId: objectIdSchema,
  reason: z.string().trim().min(1, 'Enter a reason').max(1_000),
}).strict().refine(({ startsOn, endsOn }) => startsOn <= endsOn, orderedDates);
export const campusLeaveReviewSchema = z.object({
  status: z.enum(['approved', 'rejected']), note: z.string().trim().min(1).max(1_000).optional(),
}).strict();
export const campusLeavesQuerySchema = paginationSchema.extend({ status: z.enum(campusLeaveStatuses).optional() });

export const campusSyllabusWriteSchema = z.object({ batchId: objectIdSchema, subjectId: objectIdSchema, title, body }).strict();
export const campusSyllabusUpdateSchema = z.object({ title, body }).strict();
export const campusSyllabusSubjectsQuerySchema = paginationSchema.extend({ batchId: objectIdSchema });

export type CampusPublicationWrite = z.infer<typeof campusPublicationWriteSchema>;
export type CampusPublication = CampusPublicationWrite & { id: string; updatedAt: string; publishedAt?: string };
export type CampusLeaveWrite = z.infer<typeof campusLeaveWriteSchema>;
export type CampusLeaveReview = z.infer<typeof campusLeaveReviewSchema>;
export type CampusLeaveStatus = typeof campusLeaveStatuses[number];
export interface CampusLeaveChoice { slotId: string; teacherName: string; subjectName: string; termName: string }
export interface CampusLeaveRequest extends CampusLeaveChoice {
  id: string;
  studentId: string;
  studentName: string;
  startsOn: string;
  endsOn: string;
  reason?: string;
  status: CampusLeaveStatus;
  submittedAt: string;
  reviewedAt?: string;
  reviewNote?: string;
}
export type CampusSyllabusWrite = z.infer<typeof campusSyllabusWriteSchema>;
export interface CampusSyllabus {
  id: string;
  course: string;
  subjectId: string;
  subjectName: string;
  subjectCode: string;
  title: string;
  body: string;
  updatedAt: string;
  editable?: boolean;
}
