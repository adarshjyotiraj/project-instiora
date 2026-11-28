import { z } from 'zod';
import { academicDateSchema, objectIdSchema } from './academics.js';
import { paginationSchema } from './identity.js';
import { learningAttachmentIdsSchema, type LearningAttachment } from './learning-uploads.js';

const classSchema = z.object({ termId: objectIdSchema, batchId: objectIdSchema, subjectId: objectIdSchema }).strict();
const filterClass = classSchema.partial().shape;
const search = z.string().trim().max(120).optional();
const month = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/, 'Choose a month')
  .refine((value) => academicDateSchema.safeParse(`${value}-01`).success, 'Choose a valid calendar month').optional();
export const learningClassQuerySchema = paginationSchema.extend({ termId: filterClass.termId });
export const learningListQuerySchema = paginationSchema.extend({ ...filterClass, month, search });
export const learningSubmissionsQuerySchema = paginationSchema.extend({ month, search });

const textFields = {
  title: z.string().trim().min(1, 'Enter a title').max(120),
  body: z.string().trim().max(8_000),
};
const attachmentFields = { attachmentIds: learningAttachmentIdsSchema.optional() };
const resourceFields = { ...textFields, ...attachmentFields };
const assignmentFields = {
  ...resourceFields,
  dueOn: academicDateSchema,
  maxScore: z.number().min(0.01).max(100_000).multipleOf(0.01),
};
const lessonFields = { ...resourceFields, plannedOn: academicDateSchema };
const contentFields = { ...resourceFields, module: z.string().trim().min(1, 'Enter a module').max(120) };
export const learningAssignmentWriteSchema = classSchema.extend(assignmentFields);
export const learningMaterialWriteSchema = classSchema.extend(resourceFields);
export const learningLessonPlanWriteSchema = classSchema.extend(lessonFields);
export const learningContentWriteSchema = classSchema.extend(contentFields);
export const learningAssignmentUpdateSchema = z.strictObject(assignmentFields).partial();
export const learningMaterialUpdateSchema = z.strictObject(resourceFields).partial();
export const learningLessonPlanUpdateSchema = z.strictObject(lessonFields).partial();
export const learningContentUpdateSchema = z.strictObject(contentFields).partial();
export const learningSubmissionWriteSchema = z.strictObject({ body: textFields.body, ...attachmentFields })
  .refine(({ body, attachmentIds }) => body.length > 0 || !!attachmentIds?.length, 'Enter an answer or attach a file');
export const learningGradeWriteSchema = z.strictObject({
  score: z.number().min(0).max(100_000).multipleOf(0.01),
  feedback: z.string().trim().max(2_000).optional(),
});

export type LearningClassQuery = z.input<typeof learningClassQuerySchema>;
export type LearningListQuery = z.input<typeof learningListQuerySchema>;
export type LearningSubmissionsQuery = z.input<typeof learningSubmissionsQuerySchema>;
export type LearningAssignmentWrite = z.infer<typeof learningAssignmentWriteSchema>;
export type LearningAssignmentUpdate = z.infer<typeof learningAssignmentUpdateSchema>;
export type LearningMaterialWrite = z.infer<typeof learningMaterialWriteSchema>;
export type LearningMaterialUpdate = z.infer<typeof learningMaterialUpdateSchema>;
export type LearningLessonPlanWrite = z.infer<typeof learningLessonPlanWriteSchema>;
export type LearningLessonPlanUpdate = z.infer<typeof learningLessonPlanUpdateSchema>;
export type LearningContentWrite = z.infer<typeof learningContentWriteSchema>;
export type LearningContentUpdate = z.infer<typeof learningContentUpdateSchema>;
export type LearningSubmissionWrite = z.infer<typeof learningSubmissionWriteSchema>;
export type LearningGradeWrite = z.infer<typeof learningGradeWriteSchema>;
export type LearningScope = z.infer<typeof classSchema>;

export interface LearningClass extends LearningScope {
  termName: string;
  batchName: string;
  subjectName: string;
  subjectCode: string;
}

export interface LearningMaterial extends LearningClass {
  id: string;
  title: string;
  body: string;
  attachments: LearningAttachment[];
  createdAt: string;
  updatedAt: string;
}
export interface LearningLessonPlan extends LearningMaterial { plannedOn: string }
export interface LearningContent extends LearningMaterial { module: string }
export interface LearningAssignment extends LearningMaterial {
  dueOn: string;
  maxScore: number;
  submission?: LearningSubmission | null;
}
export interface LearningSubmission {
  id: string;
  assignmentId: string;
  studentId: string;
  studentName: string;
  body: string;
  attachments: LearningAttachment[];
  submittedAt: string;
  late: boolean;
  grade?: LearningGradeWrite & { gradedAt: string };
}
export interface LearningPendingSubmission {
  assignment: LearningAssignment;
  submission: LearningSubmission;
}
