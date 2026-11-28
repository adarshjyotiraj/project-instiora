import {
  academicDateSchema, campusAudiences, campusLeaveStatuses, campusPublicationKinds,
  type CampusLeaveStatus, type CampusPublicationWrite,
} from '@instiora/shared';
import { Schema, type Connection, type Model, type Types } from 'mongoose';

interface StoredRecord { _id: Types.ObjectId; instituteId: Types.ObjectId; createdAt: Date; updatedAt: Date }
export interface Publication extends StoredRecord {
  kind: CampusPublicationWrite['kind'];
  title: string;
  body: string;
  audience: CampusPublicationWrite['audience'];
  startsOn?: string;
  endsOn?: string;
  publishedAt?: Date;
}
export interface Leave extends StoredRecord {
  studentId: Types.ObjectId;
  teacherId: Types.ObjectId;
  slotId: Types.ObjectId;
  studentName: string;
  teacherName: string;
  subjectName: string;
  termName: string;
  startsOn: string;
  endsOn: string;
  reason: string;
  status: CampusLeaveStatus;
  reviewedAt?: Date;
  reviewNote?: string;
}
export interface Syllabus extends StoredRecord {
  course: string;
  courseKey: string;
  subjectId: Types.ObjectId;
  title: string;
  body: string;
}

const reference = { type: Schema.Types.ObjectId, required: true, immutable: true } as const;
const date = { type: String, validate: (value: string) => academicDateSchema.safeParse(value).success } as const;
const text = (maxlength: number) => ({ type: String, required: true, trim: true, maxlength } as const);
const options = (collection: string) => ({ collection, timestamps: true, strict: 'throw', autoIndex: true } as const);

const publicationSchema = new Schema<Publication>({
  instituteId: reference,
  kind: { type: String, required: true, enum: [...campusPublicationKinds] },
  title: text(120),
  body: text(8_000),
  audience: { type: String, required: true, enum: [...campusAudiences] },
  startsOn: date,
  endsOn: date,
  publishedAt: Date,
}, options('campus_publications'));
publicationSchema.index({ instituteId: 1, kind: 1, publishedAt: -1, _id: 1 });
publicationSchema.index({ instituteId: 1, startsOn: 1, endsOn: 1, _id: 1 });

const leaveSchema = new Schema<Leave>({
  instituteId: reference, studentId: reference, teacherId: reference, slotId: reference,
  studentName: text(160), teacherName: text(160), subjectName: text(120), termName: text(100),
  startsOn: { ...date, required: true }, endsOn: { ...date, required: true }, reason: text(1_000),
  status: { type: String, required: true, enum: [...campusLeaveStatuses] },
  reviewedAt: Date, reviewNote: { ...text(1_000), required: false },
}, options('campus_leaves'));
leaveSchema.index({ instituteId: 1, studentId: 1, createdAt: -1, _id: 1 });
leaveSchema.index({ instituteId: 1, teacherId: 1, status: 1, createdAt: -1, _id: 1 });
leaveSchema.index({ instituteId: 1, status: 1, createdAt: -1, _id: 1 });

const syllabusSchema = new Schema<Syllabus>({
  instituteId: reference, subjectId: reference, course: { ...text(100), immutable: true },
  courseKey: { ...text(100), immutable: true }, title: text(120), body: text(8_000),
}, options('campus_syllabuses'));
syllabusSchema.index({ instituteId: 1, courseKey: 1, subjectId: 1, updatedAt: -1, _id: 1 });

export function createCommunicationModels(connection: Connection) {
  function model<T>(name: string, schema: Schema<T>) {
    return (connection.models[name] as Model<T> | undefined) ?? connection.model(name, schema);
  }

  const models = {
    Publication: model('CampusPublication', publicationSchema),
    Leave: model('CampusLeave', leaveSchema),
    Syllabus: model('CampusSyllabus', syllabusSchema),
  };
  return {
    ...models,
    connection,
    async initialize() {
      await Promise.all(Object.values(models).map((recordModel) => recordModel.init()));
    },
  };
}

export type CommunicationModels = ReturnType<typeof createCommunicationModels>;
