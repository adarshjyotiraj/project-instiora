import { academicDateSchema, objectIdSchema, type LearningAttachment, type LearningGradeWrite } from '@instiora/shared';
import { Schema, type Connection, type Model, type Types } from 'mongoose';

export interface LearningClassIds {
  termId: Types.ObjectId;
  batchId: Types.ObjectId;
  subjectId: Types.ObjectId;
}

interface LearningRecord {
  _id: Types.ObjectId;
  instituteId: Types.ObjectId;
  body: string;
  attachments: LearningAttachment[];
}

export interface LearningResource extends LearningRecord, LearningClassIds {
  title: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface Assignment extends LearningResource {
  dueOn: string;
  maxScore: number;
}

export interface LessonPlan extends LearningResource { plannedOn: string }
export interface Content extends LearningResource { module: string }

export interface Submission extends LearningRecord, LearningClassIds {
  assignmentId: Types.ObjectId;
  studentId: Types.ObjectId;
  studentName: string;
  submittedAt: Date;
  submittedOn: string;
  grade?: LearningGradeWrite & { gradedAt: Date };
}

const reference = { type: Schema.Types.ObjectId, required: true, immutable: true } as const;
const date = {
  type: String, required: true, validate: (value: string) => academicDateSchema.safeParse(value).success,
} as const;
const text = (maxlength: number) => ({ type: String, required: true, trim: true, maxlength } as const);
const embedded = { _id: false, strict: 'throw' } as const;
const options = (collection: string) => ({ collection, timestamps: true, strict: 'throw', autoIndex: true } as const);

const attachmentSchema = new Schema<LearningAttachment>({
  id: { type: String, required: true, validate: (value: string) => objectIdSchema.safeParse(value).success },
  filename: { type: String, required: true },
  contentType: { type: String, required: true },
  bytes: { type: Number, required: true, min: 1 },
}, embedded);
const gradeSchema = new Schema<NonNullable<Submission['grade']>>({
  score: { type: Number, required: true, min: 0, max: 100_000 },
  feedback: { type: String, trim: true, maxlength: 2_000 },
  gradedAt: { type: Date, required: true },
}, embedded);
const classFields = {
  instituteId: reference, termId: reference, batchId: reference, subjectId: reference,
  body: { type: String, trim: true, maxlength: 8_000, default: '' },
  attachments: { type: [attachmentSchema], default: () => [] },
} as const;
const resourceFields = { ...classFields, title: text(120) };
const classIndex = { instituteId: 1, termId: 1, batchId: 1, subjectId: 1 } as const;

const assignmentSchema = new Schema<Assignment>({
  ...resourceFields, dueOn: date, maxScore: { type: Number, required: true, min: 0.01, max: 100_000 },
}, options('learning_assignments'));
assignmentSchema.index({ ...classIndex, dueOn: -1, _id: 1 });
assignmentSchema.index({ instituteId: 1, dueOn: -1, _id: 1 });

const materialSchema = new Schema<LearningResource>(resourceFields, options('learning_materials'));
materialSchema.index({ ...classIndex, updatedAt: -1, _id: 1 });

const lessonPlanSchema = new Schema<LessonPlan>({ ...resourceFields, plannedOn: date }, options('learning_lesson_plans'));
lessonPlanSchema.index({ ...classIndex, plannedOn: -1, _id: 1 });

const contentSchema = new Schema<Content>({ ...resourceFields, module: text(120) }, options('learning_content'));
contentSchema.index({ ...classIndex, updatedAt: -1, _id: 1 });

const submissionSchema = new Schema<Submission>({
  ...classFields, assignmentId: reference, studentId: reference, studentName: text(160),
  submittedAt: { type: Date, required: true }, submittedOn: date, grade: gradeSchema,
}, options('learning_submissions'));
submissionSchema.index({ instituteId: 1, assignmentId: 1, studentId: 1 }, { unique: true });
submissionSchema.index({ instituteId: 1, assignmentId: 1, submittedOn: -1, submittedAt: -1, _id: 1 });
submissionSchema.index({ ...classIndex, submittedAt: 1, _id: 1 });

export function createLearningModels(connection: Connection) {
  function model<T>(name: string, schema: Schema<T>) {
    return (connection.models[name] as Model<T> | undefined) ?? connection.model(name, schema);
  }
  const models = {
    Assignment: model('LearningAssignment', assignmentSchema),
    Material: model('LearningMaterial', materialSchema),
    LessonPlan: model('LearningLessonPlan', lessonPlanSchema),
    Content: model('LearningContent', contentSchema),
    Submission: model('LearningSubmission', submissionSchema),
  };
  return {
    ...models,
    connection,
    async initialize() {
      await Promise.all(Object.values(models).map((recordModel) => recordModel.init()));
    },
  };
}

export type LearningModels = ReturnType<typeof createLearningModels>;
