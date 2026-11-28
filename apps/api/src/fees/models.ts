import { academicDateSchema, feePaymentMethods, type FeePaymentMethod, type FeeStructure } from '@instiora/shared';
import { Schema, type Connection, type Model, type Types } from 'mongoose';

interface ScopedRecord {
  _id: Types.ObjectId;
  instituteId: Types.ObjectId;
}

export interface InstallmentRecord {
  _id: Types.ObjectId;
  dueOn: string;
  amount: number;
  pending: number;
}

export interface DemandRecord extends ScopedRecord {
  studentId: Types.ObjectId;
  studentName: string;
  termId: Types.ObjectId;
  structureId?: Types.ObjectId;
  title: string;
  amount: number;
  pending: number;
  installments: InstallmentRecord[];
  hasPayments: boolean;
  revision: number;
  createdAt: Date;
}

export interface StructureRecord extends ScopedRecord, Pick<FeeStructure, 'title' | 'installments'> {
  createdAt: Date;
}

export interface PaymentRecord extends ScopedRecord {
  demandId: Types.ObjectId;
  installmentId: Types.ObjectId;
  studentId: Types.ObjectId;
  studentName: string;
  termId: Types.ObjectId;
  title: string;
  amount: number;
  paidOn: string;
  method: FeePaymentMethod;
  reference?: string;
  receivedAt: Date;
  receiptId: Types.ObjectId;
  receiptNumber: number;
  recordedBy: Types.ObjectId;
  idempotencyKey?: string;
  reversalOf?: Types.ObjectId;
  reason?: string;
}

interface ReceiptRecord extends ScopedRecord {
  studentId: Types.ObjectId;
  number: number;
  pdf: Buffer;
}

interface ReceiptCounter extends ScopedRecord {
  sequence: number;
}

const reference = { type: Schema.Types.ObjectId, required: true, immutable: true } as const;
const amount = { type: Number, required: true, min: 1, validate: Number.isSafeInteger } as const;
const pending = { ...amount, min: 0 } as const;
const date = {
  type: String, required: true, validate: (value: string) => academicDateSchema.safeParse(value).success,
} as const;
const title = { type: String, required: true, maxlength: 120 } as const;
const studentName = { type: String, required: true, maxlength: 160, immutable: true } as const;
const options = (collection: string) => ({ collection, strict: 'throw', autoIndex: true } as const);

const installmentSchema = new Schema<InstallmentRecord>({ dueOn: date, amount, pending }, { strict: 'throw' });
const proposalInstallmentSchema = new Schema<FeeStructure['installments'][number]>({ dueOn: date, amount }, {
  _id: false, strict: 'throw',
});

const structureSchema = new Schema<StructureRecord>({
  instituteId: reference,
  title,
  installments: { type: [proposalInstallmentSchema], required: true },
  createdAt: { type: Date, default: Date.now, immutable: true, required: true },
}, options('fee_structures'));
structureSchema.index({ instituteId: 1, createdAt: -1, _id: -1 });

const demandSchema = new Schema<DemandRecord>({
  instituteId: reference,
  studentId: reference,
  studentName,
  termId: reference,
  structureId: { type: Schema.Types.ObjectId, immutable: true },
  title,
  amount,
  pending,
  installments: { type: [installmentSchema], required: true },
  hasPayments: { type: Boolean, default: false, required: true },
  revision: { ...pending, default: 0 },
  createdAt: { type: Date, default: Date.now, immutable: true, required: true },
}, options('fee_demands'));
demandSchema.index({ instituteId: 1, createdAt: -1, _id: -1 });
demandSchema.index({ instituteId: 1, studentId: 1, createdAt: -1, _id: -1 });
demandSchema.index({ instituteId: 1, termId: 1, createdAt: -1, _id: -1 });
demandSchema.index({ instituteId: 1, 'installments.dueOn': 1 });

const paymentSchema = new Schema<PaymentRecord>({
  instituteId: reference,
  demandId: reference,
  installmentId: reference,
  studentId: reference,
  studentName,
  termId: reference,
  title: { ...title, immutable: true },
  amount: { ...amount, immutable: true },
  paidOn: { ...date, immutable: true },
  method: { type: String, enum: [...feePaymentMethods], immutable: true, required: true },
  reference: { type: String, maxlength: 200, immutable: true },
  receivedAt: { type: Date, required: true, immutable: true },
  receiptId: reference,
  receiptNumber: { ...amount, immutable: true },
  recordedBy: reference,
  idempotencyKey: { type: String, maxlength: 128, immutable: true },
  reversalOf: { type: Schema.Types.ObjectId, immutable: true },
  reason: { type: String, maxlength: 500, immutable: true },
}, options('fee_payments'));
paymentSchema.index({ instituteId: 1, demandId: 1, receivedAt: -1, _id: -1 });
paymentSchema.index({ instituteId: 1, studentId: 1, receivedAt: -1, _id: -1 });
paymentSchema.index({ instituteId: 1, paidOn: -1, _id: -1 });
paymentSchema.index({ instituteId: 1, idempotencyKey: 1 }, {
  unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } },
});
paymentSchema.index({ instituteId: 1, reversalOf: 1 }, {
  unique: true, partialFilterExpression: { reversalOf: { $type: 'objectId' } },
});

const receiptSchema = new Schema<ReceiptRecord>({
  instituteId: reference,
  studentId: reference,
  number: { ...amount, immutable: true },
  pdf: { type: Buffer, required: true, immutable: true },
}, options('fee_receipts'));
receiptSchema.index({ instituteId: 1, number: 1 }, { unique: true });

const counterSchema = new Schema<ReceiptCounter>({
  instituteId: reference,
  sequence: pending,
}, options('fee_receipt_counters'));
counterSchema.index({ instituteId: 1 }, { unique: true });

export function createFeeModels(connection: Connection) {
  function model<T>(name: string, schema: Schema<T>) {
    return (connection.models[name] as Model<T> | undefined) ?? connection.model<T>(name, schema);
  }
  const models = {
    Structure: model('FeeStructure', structureSchema),
    Demand: model('FeeDemand', demandSchema),
    Payment: model('FeePayment', paymentSchema),
    Receipt: model('FeeReceipt', receiptSchema),
    ReceiptCounter: model('FeeReceiptCounter', counterSchema),
  };
  return {
    ...models,
    connection,
    async initialize() {
      await Promise.all(Object.values(models).map((feeModel) => feeModel.init()));
    },
  };
}

export type FeeModels = ReturnType<typeof createFeeModels>;
