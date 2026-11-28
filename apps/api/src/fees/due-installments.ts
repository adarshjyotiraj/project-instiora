import { academicDateSchema, objectIdSchema } from '@instiora/shared';
import { Types } from 'mongoose';
import { parse } from '../academics/access.js';
import type { FeesDependencies } from './router.js';

interface DueQuery {
  from?: string;
  through: string;
  cursor?: string;
  limit: number;
}

interface DueInstallment {
  installmentId: string;
  studentId: string;
  dueOn: string;
  title: string;
}

export async function listDueFeeInstallments(
  { fees, models, instituteId }: FeesDependencies,
  { from, through, cursor, limit }: DueQuery,
): Promise<{ items: DueInstallment[]; nextCursor?: string }> {
  const dueOn = { $lte: through, ...(from && { $gte: from }) };
  const installment = { dueOn, pending: { $gt: 0 } };
  const [cursorDate, cursorId] = cursor?.split(':', 2) ?? [];
  const after = cursor ? { $or: [
    { 'installments.dueOn': { $gt: parse(academicDateSchema, cursorDate) } },
    { 'installments.dueOn': cursorDate, 'installments._id': { $gt: new Types.ObjectId(parse(objectIdSchema, cursorId)) } },
  ] } : {};

  const rows = await fees.Demand.aggregate<DueInstallment>([
    { $match: { instituteId, installments: { $elemMatch: installment } } },
    { $unwind: '$installments' },
    { $match: { 'installments.dueOn': dueOn, 'installments.pending': installment.pending, ...after } },
    { $sort: { 'installments.dueOn': 1, 'installments._id': 1 } },
    { $lookup: {
      from: models.User.collection.name, localField: 'studentId', foreignField: '_id', as: 'eligible',
      pipeline: [{ $match: { instituteId, active: true, role: 'student' } }, { $project: { _id: 1 } }],
    } },
    { $match: { 'eligible.0': { $exists: true } } },
    { $limit: limit + 1 },
    { $project: {
      _id: 0, installmentId: { $toString: '$installments._id' }, studentId: { $toString: '$studentId' },
      dueOn: '$installments.dueOn', title: 1,
    } },
  ]);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, ...(last && rows.length > limit && { nextCursor: `${last.dueOn}:${last.installmentId}` }) };
}
