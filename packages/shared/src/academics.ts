import { z } from 'zod';
import { attendanceStatuses } from './business-rules.js';
import { normalizedEmailSchema, paginationSchema, roleSchema, usernameSchema, newPasswordSchema } from './identity.js';

export const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Select a valid record').toLowerCase();
export const academicDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date').refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > '2200-12-31') return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'Choose a valid calendar date');

const text = (max: number) => z.string().trim().min(1, 'Enter a value').max(max);
export const termSchema = z.object({
  name: text(100),
  startsOn: academicDateSchema,
  endsOn: academicDateSchema,
}).strict().refine(({ startsOn, endsOn }) => startsOn <= endsOn, {
  path: ['endsOn'], message: 'End date must be on or after the start date',
});
export const batchSchema = z.object({
  course: text(100),
  year: z.number().int().min(1).max(10),
  semester: z.number().int().min(1).max(24),
  section: text(40),
}).strict();
export const subjectTypes = ['core', 'lab', 'specialization', 'co-curricular', 'language'] as const;
export const subjectSchema = z.object({
  name: text(120),
  code: text(32).toUpperCase(),
  type: z.enum(subjectTypes),
}).strict();

export const contactFields = {
  mobile: z.string().trim().min(5).max(30).regex(/^[+\d][\d ()-]+$/, 'Enter a phone number'),
  address: text(500),
};
export const profileUpdateSchema = z.object({ mobile: contactFields.mobile.nullable(), address: contactFields.address.nullable() }).partial().strict();
export const accountSchema = z.object({
  displayName: text(160),
  username: usernameSchema,
  email: normalizedEmailSchema.optional(),
  password: newPasswordSchema,
}).strict();
const studentFields = {
  admissionNo: text(50),
  rollNo: text(50),
  enrollmentId: text(50),
  batchId: objectIdSchema,
  dob: academicDateSchema,
  ...contactFields,
  fatherName: text(160),
  motherName: text(160),
  guardianName: text(160),
  guardianMobile: contactFields.mobile,
};
export const studentDetailsSchema = z.object(studentFields).partial().strict();
export const studentCreateSchema = accountSchema.extend(studentDetailsSchema.shape);
export const studentUpdateSchema = z.object({
  displayName: accountSchema.shape.displayName,
  email: normalizedEmailSchema.nullable(),
  admissionNo: studentFields.admissionNo.nullable(),
  rollNo: studentFields.rollNo.nullable(),
  enrollmentId: studentFields.enrollmentId.nullable(),
  batchId: studentFields.batchId.nullable(),
  dob: studentFields.dob.nullable(),
  mobile: studentFields.mobile.nullable(),
  address: studentFields.address.nullable(),
  fatherName: studentFields.fatherName.nullable(),
  motherName: studentFields.motherName.nullable(),
  guardianName: studentFields.guardianName.nullable(),
  guardianMobile: studentFields.guardianMobile.nullable(),
}).partial().strict();
export const enrollmentSchema = z.object({
  studentId: objectIdSchema,
  termId: objectIdSchema,
  batchId: objectIdSchema,
  subjectId: objectIdSchema,
  activeFrom: academicDateSchema.optional(),
}).strict();
export const academicEndSchema = z.object({ inactiveFrom: academicDateSchema.nullable() }).strict();

const hourMinute = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Choose a time');
const timeFields = { startTime: hourMinute, endTime: hourMinute };
const timeOrder = { path: ['endTime'], message: 'End time must be after start time' };
const slotFields = z.object({
  termId: objectIdSchema,
  batchId: objectIdSchema,
  subjectId: objectIdSchema,
  teacherId: objectIdSchema,
  weekday: z.number().int().min(1).max(7),
  ...timeFields,
  room: text(80).optional(),
}).strict();
export const slotSchema = slotFields.extend({ activeFrom: academicDateSchema.optional() })
  .refine(({ startTime, endTime }) => startTime < endTime, timeOrder);
export const slotUpdateSchema = slotFields.extend({ activeFrom: academicDateSchema.nullish() })
  .refine(({ startTime, endTime }) => startTime < endTime, timeOrder);
export const extraSlotSchema = z.object({
  date: academicDateSchema,
  ...timeFields,
}).strict().refine(({ startTime, endTime }) => startTime < endTime, timeOrder);

export const attendanceStatusSchema = z.enum(attendanceStatuses);
export const attendanceWriteSchema = z.object({
  date: academicDateSchema,
  records: z.array(z.object({ studentId: objectIdSchema, status: attendanceStatusSchema }).strict()).min(1).max(100)
    .refine((records) => new Set(records.map(({ studentId }) => studentId)).size === records.length,
      'Select each student only once'),
}).strict();
export const markWriteSchema = z.object({
  studentId: objectIdSchema,
  title: text(120),
  assessedOn: academicDateSchema,
  score: z.number().min(0).max(100_000).multipleOf(0.01),
  maxScore: z.number().positive().max(100_000).multipleOf(0.01),
}).strict().refine(({ score, maxScore }) => score <= maxScore, {
  path: ['score'], message: 'Score cannot exceed maximum marks',
});

export const termPageQuerySchema = paginationSchema.extend({ termId: objectIdSchema.optional() });
export const dayPageQuerySchema = paginationSchema.extend({ date: academicDateSchema.optional() });
export const slotPageQuerySchema = termPageQuerySchema.extend({
  date: academicDateSchema.optional(),
  batchId: objectIdSchema.optional(),
  subjectId: objectIdSchema.optional(),
});
export const enrollmentPageQuerySchema = termPageQuerySchema.extend({
  studentId: objectIdSchema.optional(),
  batchId: objectIdSchema.optional(),
  subjectId: objectIdSchema.optional(),
});
export const studentPageQuerySchema = paginationSchema.extend({ batchId: objectIdSchema.optional() });
export const rosterPageQuerySchema = paginationSchema.extend({ date: academicDateSchema });

export interface AcademicPage<T> { items: T[]; page: number; limit: number; total: number }
export type AcademicTerm = z.infer<typeof termSchema> & { id: string };
export type AcademicBatch = z.infer<typeof batchSchema> & { id: string; name: string };
export type AcademicSubject = z.infer<typeof subjectSchema> & { id: string };
export type AcademicProfile = z.infer<typeof studentDetailsSchema> & {
  id: string;
  username: string;
  displayName: string;
  role: z.infer<typeof roleSchema>;
  email?: string;
  batchName?: string;
  section?: string;
  year?: number;
};
export type AcademicEnrollment = z.infer<typeof enrollmentSchema> & {
  id: string;
  inactiveFrom?: string;
  studentName: string;
  termName: string;
  batchName: string;
  subjectName: string;
  subjectCode: string;
};
export type AcademicSlot = z.infer<typeof slotSchema> & {
  id: string;
  termName?: string;
  termStartsOn?: string;
  termEndsOn?: string;
  teacherName: string;
  subjectName: string;
  subjectCode: string;
  batchName: string;
  extraDate?: string;
  inactiveFrom?: string;
};
export type AcademicDaySlot = AcademicSlot & { status: z.infer<typeof attendanceStatusSchema> };
export type AcademicMark = z.infer<typeof markWriteSchema> & {
  id: string;
  termId: string;
  slotId: string;
  batchId: string;
  subjectId: string;
  subjectName: string;
  subjectCode: string;
  studentName: string;
};
export type AcademicRosterStudent = {
  studentId: string;
  displayName: string;
  rollNo?: string;
  status: z.infer<typeof attendanceStatusSchema>;
};
export interface AcademicAttendanceCounts {
  attended: number;
  missed: number;
  total: number;
  percentage: number | null;
}
export type AcademicAttendanceSummary = AcademicAttendanceCounts & { extra: AcademicAttendanceCounts };
export type AcademicSubjectAttendance = AcademicAttendanceSummary & {
  subjectId: string;
  subjectName: string;
  subjectCode: string;
};
export interface AcademicStudentAttendance {
  term: AcademicTerm | null;
  summary: AcademicAttendanceSummary;
  subjects: AcademicPage<AcademicSubjectAttendance>;
  belowThreshold: number;
}
export interface AcademicStudentDay {
  date: string;
  classes: AcademicPage<AcademicDaySlot>;
}
export interface AcademicStudentDashboard extends AcademicStudentAttendance, AcademicStudentDay {
  today: string;
}
export type AcademicTeacherClass = AcademicSlot & { studentCount: number; unmarkedCount: number };
export interface AcademicTeacherDashboard {
  today: string;
  classes: AcademicPage<AcademicTeacherClass>;
  pendingClasses: number;
}
export type AcademicBatchAttendance = AcademicAttendanceCounts & {
  batchId: string;
  batchName: string;
};
export interface AcademicAdminDashboard {
  term: AcademicTerm | null;
  summary: AcademicAttendanceSummary;
  batches: AcademicPage<AcademicBatchAttendance>;
}
