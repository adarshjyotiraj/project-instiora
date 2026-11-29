import { Schema, type Connection, type Model, type Types } from 'mongoose';

interface QrSession {
  _id: Types.ObjectId;
  instituteId: Types.ObjectId;
  slotId: Types.ObjectId;
  termId: Types.ObjectId;
  batchId: Types.ObjectId;
  subjectId: Types.ObjectId;
  teacherId: Types.ObjectId;
  date: string;
  generation: Types.ObjectId;
  openedAt: Date;
  expiresAt: Date;
  closedAt?: Date;
}

interface QrScan {
  instituteId: Types.ObjectId;
  sessionId: Types.ObjectId;
  studentId: Types.ObjectId;
  scannedAt: Date;
}

const immutableId = { type: Schema.Types.ObjectId, required: true, immutable: true } as const;
const reference = { type: Schema.Types.ObjectId, required: true } as const;
const time = { type: Date, required: true } as const;

const qrSessionSchema = new Schema<QrSession>({
  instituteId: immutableId,
  slotId: immutableId,
  date: { type: String, required: true, immutable: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  termId: reference,
  batchId: reference,
  subjectId: reference,
  teacherId: reference,
  generation: reference,
  openedAt: time,
  expiresAt: time,
  closedAt: Date,
}, { collection: 'qr_sessions', timestamps: true });
qrSessionSchema.index({ instituteId: 1, slotId: 1, date: 1 }, { unique: true });

const qrScanSchema = new Schema<QrScan>({
  instituteId: immutableId,
  sessionId: immutableId,
  studentId: immutableId,
  scannedAt: { ...time, immutable: true },
}, { collection: 'qr_scans' });
qrScanSchema.index({ instituteId: 1, sessionId: 1, studentId: 1 }, { unique: true });

export function createQrAttendanceModels(connection: Connection) {
  function model<T>(name: string, schema: Schema<T>) {
    return (connection.models[name] as Model<T> | undefined) ?? connection.model<T>(name, schema);
  }
  const models = {
    QrSession: model('QrSession', qrSessionSchema),
    QrScan: model('QrScan', qrScanSchema),
  };
  return {
    ...models,
    async initialize() {
      await Promise.all(Object.values(models).map((qrModel) => qrModel.init()));
    },
  };
}

export type QrAttendanceModels = ReturnType<typeof createQrAttendanceModels>;
export type { QrSession };
