import { z } from 'zod';
import { objectIdSchema } from './academics.js';

const staffKinds = ['material', 'lms_content', 'assignment', 'lesson_plan'] as const;
export const learningAttachmentKinds = [...staffKinds, 'submission'] as const;
export type LearningAttachmentKind = (typeof learningAttachmentKinds)[number];

const classFields = { termId: objectIdSchema, batchId: objectIdSchema, subjectId: objectIdSchema };
export const learningUploadTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(staffKinds), ...classFields }).strict(),
  z.object({ kind: z.literal('submission'), ...classFields, assignmentId: objectIdSchema }).strict(),
]);
export type LearningUploadTarget = z.infer<typeof learningUploadTargetSchema>;

export const learningAttachmentMaxBytes = 25 * 1024 * 1024;
export const learningUploadCreateSchema = z.object({
  target: learningUploadTargetSchema,
  filename: z.string().trim().min(1).max(255).refine((value) =>
    Array.from(value).every((character) => {
      const point = character.codePointAt(0) ?? 0;
      return point > 31 && point !== 127 && (point < 0xd800 || point > 0xdfff);
    }) && !value.includes('/') && !value.includes('\\') && value !== '.' && value !== '..',
  'Use a file name without a path or control characters'),
  contentType: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9!#$&^_.+~-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+~-]{0,63}$/, 'Use a valid content type'),
  bytes: z.number().int().min(1).max(learningAttachmentMaxBytes),
}).strict();

export type LearningUploadCreate = z.infer<typeof learningUploadCreateSchema>;
export interface LearningUploadForm {
  uploadId: string;
  url: string;
  fields: Record<string, string>;
  expiresAt: string;
}
export interface LearningAttachment {
  id: string;
  filename: string;
  contentType: string;
  bytes: number;
}

export const learningAttachmentIdsSchema = z.array(objectIdSchema).max(10)
  .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, 'Choose each attachment once');
