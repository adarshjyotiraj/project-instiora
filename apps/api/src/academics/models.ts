import {
  academicDateSchema, attendanceStatuses, subjectTypes, type AttendanceStatus,
  type AcademicProfile, type AcademicSubject,
} from '@instiora/shared';
import { Schema, type Connection, type Model, type Types } from 'mongoose';

interface ScopedRecord {
  _id: Types.ObjectId;
  instituteId: Types.ObjectId;
}

export interface Term extends ScopedRecord {
  name: string;
  startsOn: string;
  endsOn: string;
  revision: number;
}

export interface Batch extends ScopedRecord {
  course: string;
  year: number;
  semester: number;
  section: string;
}

export interface Subject extends ScopedRecord {
  name: string;
  code: string;
  type: AcademicSubject['type'];
}

export interface StudentProfile extends ScopedRecord, Pick<AcademicProfile,
  'admissionNo' | 'rollNo' | 'enrollmentId' | 'dob' | 'mobile' | 'address' |
  'fatherName' | 'motherName' | 'guardianName' | 'guardianMobile'
> {
  userId: Types.ObjectId;
  batchId?: Types.ObjectId;
}

interface AcademicScope {
  termId: Types.ObjectId;
  batchId: Types.ObjectId;
  subjectId: Types.ObjectId;
}

export interface Enrollment extends ScopedRecord, AcademicScope {
  studentId: Types.ObjectId;
  activeFrom?: string;
  inactiveFrom?: string;
}

export interface TimetableSlot extends ScopedRecord, AcademicScope {
  teacherId: Types.ObjectId;
  weekday: number;
  startTime: string;
  endTime: string;
  room?: string;
  extraDate?: string;
  activeFrom?: string;
  inactiveFrom?: string;
  revision: number;
}

interface StudentSlotRecord extends ScopedRecord, AcademicScope {
  studentId: Types.ObjectId;
  slotId: Types.ObjectId;
}

export interface AttendanceRecord extends StudentSlotRecord {
  date: string;
  status: AttendanceStatus;
  isExtra: boolean;
}

export interface Mark extends StudentSlotRecord {
  title: string;
  assessedOn: string;
  score: number;
  maxScore: number;
}

function options(collection: string) {
  return { collection, timestamps: true, strict: 'throw', autoIndex: true } as const;
}

const instituteId = { type: Schema.Types.ObjectId, required: true, immutable: true } as const;
const reference = { type: Schema.Types.ObjectId, required: true } as const;
const immutableReference = { ...reference, immutable: true } as const;
const academicScope = { termId: reference, batchId: reference, subjectId: reference };
const studentSlotScope = {
  instituteId,
  termId: immutableReference,
  batchId: immutableReference,
  subjectId: immutableReference,
  studentId: immutableReference,
  slotId: immutableReference,
};
const dateField = {
  type: String,
  validate: (date: string) => academicDateSchema.safeParse(date).success,
} as const;

const termSchema = new Schema<Term>({
  instituteId,
  name: { type: String, required: true, trim: true, maxlength: 100 },
  startsOn: { ...dateField, required: true },
  endsOn: { ...dateField, required: true },
  revision: { type: Number, required: true, default: 0 },
}, options('academic_terms'));
termSchema.index({ instituteId: 1, name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
termSchema.index({ instituteId: 1, startsOn: -1, endsOn: 1 });

const batchSchema = new Schema<Batch>({
  instituteId,
  course: { type: String, required: true, trim: true, maxlength: 100 },
  year: { type: Number, required: true, min: 1, max: 10, validate: Number.isInteger },
  semester: { type: Number, required: true, min: 1, max: 24, validate: Number.isInteger },
  section: { type: String, required: true, trim: true, maxlength: 40 },
}, options('academic_batches'));
batchSchema.index({ instituteId: 1, course: 1, year: 1, semester: 1, section: 1 },
  { unique: true, collation: { locale: 'en', strength: 2 } });

const subjectSchema = new Schema<Subject>({
  instituteId,
  name: { type: String, required: true, trim: true, maxlength: 120 },
  code: { type: String, required: true, trim: true, uppercase: true, maxlength: 32 },
  type: { type: String, required: true, enum: [...subjectTypes] },
}, options('academic_subjects'));
subjectSchema.index({ instituteId: 1, code: 1 }, { unique: true });

const profileSchema = new Schema<StudentProfile>({
  instituteId,
  userId: immutableReference,
  admissionNo: { type: String, trim: true, maxlength: 50 },
  rollNo: { type: String, trim: true, maxlength: 50 },
  enrollmentId: { type: String, trim: true, maxlength: 50 },
  batchId: Schema.Types.ObjectId,
  dob: dateField,
  mobile: { type: String, trim: true, maxlength: 30 },
  address: { type: String, trim: true, maxlength: 500 },
  fatherName: { type: String, trim: true, maxlength: 160 },
  motherName: { type: String, trim: true, maxlength: 160 },
  guardianName: { type: String, trim: true, maxlength: 160 },
  guardianMobile: { type: String, trim: true, maxlength: 30 },
}, options('student_profiles'));
profileSchema.index({ instituteId: 1, userId: 1 }, { unique: true });
profileSchema.index({ instituteId: 1, batchId: 1, userId: 1 });

const enrollmentSchema = new Schema<Enrollment>({
  instituteId,
  termId: immutableReference,
  batchId: immutableReference,
  subjectId: immutableReference,
  studentId: immutableReference,
  activeFrom: dateField,
  inactiveFrom: dateField,
}, options('student_enrollments'));
enrollmentSchema.index({ instituteId: 1, studentId: 1, termId: 1, subjectId: 1, batchId: 1, activeFrom: 1 }, { unique: true });
enrollmentSchema.index({ instituteId: 1, termId: 1, batchId: 1, subjectId: 1, studentId: 1 });
enrollmentSchema.index({ instituteId: 1, termId: 1, inactiveFrom: 1 });
enrollmentSchema.index({ instituteId: 1, termId: 1, activeFrom: 1 });

const timeField = { type: String, required: true, match: /^(?:[01]\d|2[0-3]):[0-5]\d$/ } as const;
const timetableSchema = new Schema<TimetableSlot>({
  instituteId,
  ...academicScope,
  teacherId: reference,
  weekday: { type: Number, required: true, min: 1, max: 7, validate: Number.isInteger },
  startTime: timeField,
  endTime: timeField,
  room: { type: String, trim: true, maxlength: 80 },
  extraDate: dateField,
  activeFrom: dateField,
  inactiveFrom: dateField,
  revision: { type: Number, required: true, default: 0 },
}, options('timetable_slots'));
timetableSchema.index(
  { instituteId: 1, termId: 1, batchId: 1, subjectId: 1, weekday: 1, startTime: 1, extraDate: 1 },
  { unique: true, partialFilterExpression: { extraDate: { $exists: true } } },
);
timetableSchema.index({ instituteId: 1, termId: 1, batchId: 1, subjectId: 1, weekday: 1, startTime: 1, activeFrom: 1 });
timetableSchema.index({ instituteId: 1, teacherId: 1, weekday: 1, startTime: 1 });
timetableSchema.index({ instituteId: 1, extraDate: 1, weekday: 1, startTime: 1 });
timetableSchema.index({ instituteId: 1, termId: 1, extraDate: 1 });
timetableSchema.index({ instituteId: 1, termId: 1, inactiveFrom: 1 });
timetableSchema.index({ instituteId: 1, termId: 1, activeFrom: 1 });

const attendanceSchema = new Schema<AttendanceRecord>({
  ...studentSlotScope,
  date: { ...dateField, required: true, immutable: true },
  status: { type: String, required: true, enum: [...attendanceStatuses] },
  isExtra: { type: Boolean, required: true, immutable: true },
}, options('attendance_records'));
attendanceSchema.index({ instituteId: 1, slotId: 1, date: 1, studentId: 1 }, { unique: true });
attendanceSchema.index({ instituteId: 1, termId: 1, batchId: 1 });
attendanceSchema.index({ instituteId: 1, termId: 1, date: 1 });
attendanceSchema.index({ instituteId: 1, studentId: 1, termId: 1, subjectId: 1 });

const markSchema = new Schema<Mark>({
  ...studentSlotScope,
  title: { type: String, trim: true, required: true, maxlength: 120, immutable: true },
  assessedOn: { ...dateField, required: true, immutable: true },
  score: { type: Number, required: true, min: 0, max: 100_000 },
  maxScore: { type: Number, required: true, min: 0.01, max: 100_000 },
}, options('academic_marks'));
markSchema.index({ instituteId: 1, slotId: 1, assessedOn: -1, studentId: 1, title: 1 }, { unique: true });
markSchema.index({ instituteId: 1, studentId: 1, termId: 1, assessedOn: -1 });
markSchema.index({ instituteId: 1, termId: 1, assessedOn: 1 });

export function createAcademicModels(connection: Connection) {
  function model<T>(name: string, schema: Schema<T>) {
    return (connection.models[name] as Model<T> | undefined) ?? connection.model<T>(name, schema);
  }
  const models = {
    Term: model('Term', termSchema),
    Batch: model('Batch', batchSchema),
    Subject: model('Subject', subjectSchema),
    StudentProfile: model('StudentProfile', profileSchema),
    Enrollment: model('Enrollment', enrollmentSchema),
    TimetableSlot: model('TimetableSlot', timetableSchema),
    AttendanceRecord: model('AttendanceRecord', attendanceSchema),
    Mark: model('Mark', markSchema),
  };
  return {
    ...models,
    connection,
    async initialize() {
      await Promise.all(Object.values(models).map((academicModel) => academicModel.init()));
    },
  };
}

export type AcademicModels = ReturnType<typeof createAcademicModels>;
