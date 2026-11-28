import { feeCurrency, feePending, type FeeDemand, type FeePayment, type FeeTotals } from '@instiora/shared';
import type { Response } from 'express';
import { Types, type ClientSession } from 'mongoose';
import { requireRecord, todayInTimeZone } from '../academics/access.js';
import { writeAudit } from '../auth/context.js';
import { AppError } from '../errors.js';
import { renderReceipt } from './receipt.js';
import type { DemandRecord, InstallmentRecord, PaymentRecord } from './models.js';
import type { FeesDependencies } from './router.js';

export function totals({ amount, pending }: Pick<DemandRecord, 'amount' | 'pending'>): FeeTotals {
  return { amount, pending, paid: amount - pending };
}

export function demandResponse(demand: DemandRecord): FeeDemand {
  return {
    id: demand._id.toString(), studentId: demand.studentId.toString(), studentName: demand.studentName,
    termId: demand.termId.toString(), title: demand.title, currency: feeCurrency, ...totals(demand),
    structureId: demand.structureId?.toString(),
    createdAt: demand.createdAt.toISOString(),
    installments: demand.installments.map((row) => ({ id: row._id.toString(), dueOn: row.dueOn, ...totals(row) })),
  };
}

export function paymentResponse(payment: PaymentRecord, reversedAt?: Date): FeePayment {
  return {
    id: payment._id.toString(), demandId: payment.demandId.toString(), installmentId: payment.installmentId.toString(),
    studentId: payment.studentId.toString(), amount: payment.amount, paidOn: payment.paidOn, method: payment.method,
    reference: payment.reference, receivedAt: payment.receivedAt.toISOString(),
    receipt: { id: payment.receiptId.toString(), number: payment.receiptNumber },
    reversalOf: payment.reversalOf?.toString(), reversedAt: reversedAt?.toISOString(),
  };
}

export function createInstallments(input: ReadonlyArray<{ dueOn: string; amount: number }>) {
  const installments: InstallmentRecord[] = input.map(({ dueOn, amount }) => ({
    _id: new Types.ObjectId(), dueOn, amount, pending: amount,
  }));
  const amount = installments.reduce((sum, row) => sum + row.amount, 0);
  return { installments, amount, pending: amount };
}

export function findDemand({ fees, instituteId }: FeesDependencies, id: Types.ObjectId, session: ClientSession) {
  return fees.Demand.findOne({ instituteId, _id: id }).session(session).lean()
    .then((row) => requireRecord(row, 'Fee demand'));
}

function conflict(message: string) {
  return new AppError(409, 'CONFLICT', message);
}

interface PaymentInput {
  installmentId: string;
  amount: number;
  paidOn: string;
  method: FeePayment['method'];
  reference?: string;
  idempotencyKey: string;
}

type LedgerEntry = Pick<PaymentRecord, 'amount' | 'paidOn' | 'method' | 'reference' | 'idempotencyKey' | 'reversalOf' | 'reason'>;

async function appendEntry(
  deps: FeesDependencies,
  res: Response,
  actorId: Types.ObjectId,
  demand: DemandRecord,
  installmentId: Types.ObjectId,
  entry: LedgerEntry,
  session: ClientSession,
) {
  const { instituteId, fees, models } = deps;
  const installment = demand.installments.find((row) => row._id.equals(installmentId));
  if (!installment) throw new AppError(404, 'NOT_FOUND', 'Fee installment was not found.');
  const delta = { amount: entry.amount, reversalOf: entry.reversalOf?.toString() };
  const pending = feePending(installment.pending, [delta]);
  if (pending < 0) throw conflict('The payment exceeds the installment balance.');
  if (pending > installment.amount) throw conflict('The reversal exceeds the amount paid.');

  // A write to the demand makes its balance and correction checks conflict with any concurrent ledger mutation.
  await fees.Demand.updateOne({ instituteId, _id: demand._id, 'installments._id': installmentId }, {
    $set: { 'installments.$.pending': pending, pending: feePending(demand.pending, [delta]), hasPayments: true },
  }, { session, runValidators: true });
  const institute = await models.Institute.findOne({ _id: instituteId, instituteId }).session(session).lean();
  if (!institute) throw new AppError(503, 'INSTITUTE_NOT_CONFIGURED', 'The institute has not been configured.');
  const counter = await fees.ReceiptCounter.findOneAndUpdate(
    { _id: instituteId, instituteId }, { $inc: { sequence: 1 } }, { session, upsert: true, new: true },
  ).lean();
  const receiptId = new Types.ObjectId();
  const payment: PaymentRecord = {
    _id: new Types.ObjectId(), instituteId, demandId: demand._id, installmentId, studentId: demand.studentId,
    studentName: demand.studentName, title: demand.title, termId: demand.termId, receivedAt: new Date(),
    receiptId, receiptNumber: counter.sequence, recordedBy: actorId, ...entry,
  };
  const original = payment.reversalOf && await fees.Payment.findOne({ instituteId, _id: payment.reversalOf })
    .session(session).select({ receiptNumber: 1 }).lean();
  const pdf = await renderReceipt(institute.name, payment, installment.dueOn, deps.timeZone, original?.receiptNumber);
  await fees.Receipt.create([{ _id: receiptId, instituteId, studentId: demand.studentId, number: counter.sequence, pdf }], { session });
  await fees.Payment.create([payment], { session });
  await writeAudit(deps, res, entry.reversalOf ? 'fee_payment_reversed' : 'fee_payment_recorded', actorId, session, {
    entityId: payment._id, studentId: demand.studentId,
  });
  return { payment: paymentResponse(payment), created: true };
}

function duplicate(error: unknown) {
  return error && typeof error === 'object' && 'code' in error && error.code === 11000;
}

async function retryUniqueTransaction<T>(deps: FeesDependencies, apply: (session: ClientSession) => Promise<T>) {
  try {
    return await deps.fees.connection.transaction(apply);
  } catch (error) {
    // Concurrent first upserts and unique-key inserts can surface as a duplicate instead of a write conflict.
    if (!duplicate(error)) throw error;
    return deps.fees.connection.transaction(apply);
  }
}

export function recordPayment(
  deps: FeesDependencies, res: Response, actorId: Types.ObjectId, demandId: Types.ObjectId, input: PaymentInput,
) {
  const { fees, instituteId } = deps;
  const { installmentId, ...entry } = input;
  return retryUniqueTransaction(deps, async (session) => {
    const previous = await fees.Payment.findOne({ instituteId, idempotencyKey: entry.idempotencyKey }).session(session).lean();
    if (previous) {
      if (!previous.demandId.equals(demandId) || !previous.installmentId.equals(installmentId) ||
        previous.amount !== entry.amount || previous.paidOn !== entry.paidOn || previous.method !== entry.method ||
        previous.reference !== entry.reference) {
        throw conflict('This payment key was already used for different payment details.');
      }
      return { payment: paymentResponse(previous), created: false };
    }
    const demand = await findDemand(deps, demandId, session);
    return appendEntry(deps, res, actorId, demand, new Types.ObjectId(installmentId), entry, session);
  });
}

export function reversePayment(
  deps: FeesDependencies, res: Response, actorId: Types.ObjectId, paymentId: Types.ObjectId, reason: string,
) {
  const { fees, instituteId } = deps;
  return retryUniqueTransaction(deps, async (session) => {
    const original = requireRecord(await fees.Payment.findOne({ instituteId, _id: paymentId }).session(session).lean(), 'Payment');
    if (original.reversalOf) throw conflict('A reversal cannot be reversed.');
    const previous = await fees.Payment.findOne({ instituteId, reversalOf: paymentId }).session(session).lean();
    if (previous) {
      if (previous.reason !== reason) throw conflict('This payment has already been reversed.');
      return { payment: paymentResponse(previous), created: false };
    }
    const demand = await findDemand(deps, original.demandId, session);
    return appendEntry(deps, res, actorId, demand, original.installmentId, {
      amount: original.amount, method: original.method, paidOn: todayInTimeZone(deps.timeZone), reversalOf: original._id, reason,
    }, session);
  });
}
