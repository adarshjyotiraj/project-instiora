import {
  ATTENDANCE_THRESHOLD, feeCurrency, type AcademicPage, type FeeAtRiskStudent, type FeeDashboard,
  type FeeDemand, type FeeDemandDetail, type FeeInstructions, type FeePayment, type FeeStructure, type FeeStudentOverview,
} from '@instiora/shared';
import { Types, type ClientSession, type FilterQuery, type PipelineStage } from 'mongoose';
import { findTerm, pageOffset } from '../academics/access.js';
import { demandResponse, findDemand, paymentResponse, totals } from './ledger.js';
import type { DemandRecord, PaymentRecord, StructureRecord } from './models.js';
import type { FeesDependencies } from './router.js';

type Page = Pick<AcademicPage<unknown>, 'page' | 'limit'>;
interface FeeFilters { studentId?: string; termId?: string }
const snapshot = { readConcern: { level: 'snapshot' } } as const;

export function scopedFilter({ instituteId }: FeesDependencies, { studentId, termId }: FeeFilters) {
  return {
    instituteId,
    ...(studentId && { studentId: new Types.ObjectId(studentId) }),
    ...(termId && { termId: new Types.ObjectId(termId) }),
  };
}

function emptyTotals() {
  return { amount: 0, pending: 0 };
}

const sumBalances = { $group: { _id: null, amount: { $sum: '$amount' }, pending: { $sum: '$pending' } } } as const;

export async function demandPage(
  { fees }: FeesDependencies, filter: FilterQuery<DemandRecord>, page: Page, session?: ClientSession,
): Promise<AcademicPage<FeeDemand>> {
  const total = await fees.Demand.countDocuments(filter).session(session ?? null);
  const rows = await fees.Demand.find(filter).session(session ?? null)
    .sort({ createdAt: -1, _id: -1 }).skip(pageOffset(page)).limit(page.limit).lean();
  return { ...page, total, items: rows.map(demandResponse) };
}

async function paymentPage(
  { fees, instituteId }: FeesDependencies, scope: FilterQuery<PaymentRecord>, page: Page, session: ClientSession,
): Promise<AcademicPage<FeePayment>> {
  const filter = { ...scope, instituteId };
  const total = await fees.Payment.countDocuments(filter).session(session);
  const rows = await fees.Payment.find(filter).session(session)
    .sort({ receivedAt: -1, _id: -1 }).skip(pageOffset(page)).limit(page.limit).lean();
  const originals = rows.filter((row) => !row.reversalOf).map(({ _id }) => _id);
  const reversals = await fees.Payment.find({ instituteId, reversalOf: { $in: originals } }).session(session)
    .select({ reversalOf: 1, receivedAt: 1 }).lean();
  const reversedAt = new Map(reversals.map((row) => [row.reversalOf?.toString(), row.receivedAt]));
  return { ...page, total, items: rows.map((row) => paymentResponse(row, reversedAt.get(row._id.toString()))) };
}

export async function readInstructions({ models, instituteId }: FeesDependencies, session?: ClientSession): Promise<FeeInstructions> {
  const row = await models.Institute.findOne({ _id: instituteId, instituteId }).session(session ?? null)
    .select({ paymentInstructions: 1 }).lean();
  return { text: row?.paymentInstructions ?? '' };
}

export function structureResponse({ _id, title, installments, createdAt }: StructureRecord): FeeStructure {
  return {
    id: _id.toString(), title, installments: installments.map(({ dueOn, amount }) => ({ dueOn, amount })),
    amount: installments.reduce((sum, row) => sum + row.amount, 0), createdAt: createdAt.toISOString(),
  };
}

export function structurePage({ fees, instituteId }: FeesDependencies, page: Page): Promise<AcademicPage<FeeStructure>> {
  return fees.connection.transaction(async (session) => {
    const filter = { instituteId };
    const total = await fees.Structure.countDocuments(filter).session(session);
    const rows = await fees.Structure.find(filter).session(session)
      .sort({ createdAt: -1, _id: -1 }).skip(pageOffset(page)).limit(page.limit).lean();
    return { ...page, total, items: rows.map(structureResponse) };
  }, snapshot);
}

export function studentOverview(
  deps: FeesDependencies, studentId: Types.ObjectId, demandsPage: Page, paymentsPage: Page,
): Promise<FeeStudentOverview> {
  const { fees, instituteId } = deps;
  const scope = { instituteId, studentId };
  return fees.connection.transaction(async (session) => {
    const [balance] = await fees.Demand.aggregate<ReturnType<typeof emptyTotals>>([{ $match: scope }, sumBalances]).session(session);
    const instructions = await readInstructions(deps, session);
    const demands = await demandPage(deps, scope, demandsPage, session);
    const payments = await paymentPage(deps, scope, paymentsPage, session);
    return { currency: feeCurrency, totals: totals(balance ?? emptyTotals()), instructions, demands, payments };
  }, snapshot);
}

export function demandDetail(deps: FeesDependencies, id: Types.ObjectId, page: Page): Promise<FeeDemandDetail> {
  return deps.fees.connection.transaction(async (session) => {
    const demand = await findDemand(deps, id, session);
    const payments = await paymentPage(deps, { demandId: id }, page, session);
    return { demand: demandResponse(demand), payments };
  }, snapshot);
}

export async function dashboard(deps: FeesDependencies, { termId, page, limit }: Page & { termId?: string }): Promise<FeeDashboard> {
  const { fees, academics, models, instituteId } = deps;
  if (termId) await findTerm(deps, termId);
  const filter = scopedFilter(deps, { termId });
  const atRisk: PipelineStage[] = [
    { $match: { pending: { $gt: 0 } } },
    { $group: { _id: '$studentId', pending: { $sum: '$pending' } } },
    { $lookup: {
      from: models.User.collection.name, localField: '_id', foreignField: '_id', as: 'student',
      pipeline: [{ $match: { instituteId } }, { $project: { displayName: 1 } }],
    } },
    { $unwind: '$student' },
    { $lookup: {
      from: academics.AttendanceRecord.collection.name, localField: '_id', foreignField: 'studentId', as: 'attendance',
      pipeline: [
        { $match: { ...filter, isExtra: false, status: { $in: ['Present', 'Absent'] } } },
        { $group: { _id: null, measured: { $sum: 1 }, attended: { $sum: { $cond: [{ $eq: ['$status', 'Present'] }, 1, 0] } } } },
      ],
    } },
    { $unwind: '$attendance' },
    { $project: { _id: 0, studentId: { $toString: '$_id' }, studentName: '$student.displayName', pending: 1,
      percentage: { $multiply: [{ $divide: ['$attendance.attended', '$attendance.measured'] }, 100] } } },
    { $match: { percentage: { $lt: ATTENDANCE_THRESHOLD } } },
  ];
  return fees.connection.transaction(async (session) => {
    const [balance] = await fees.Demand.aggregate<ReturnType<typeof emptyTotals>>([{ $match: filter }, sumBalances]).session(session);
    const [summary] = await fees.Demand.aggregate<{ items: FeeAtRiskStudent[]; total: { count: number }[] }>([
      { $match: filter },
      ...atRisk,
      { $facet: {
        items: [{ $sort: { percentage: 1, pending: -1, studentId: 1 } }, { $skip: pageOffset({ page, limit }) }, { $limit: limit }],
        total: [{ $count: 'count' }],
      } },
    ]).session(session);
    return {
      termId: termId ?? null, currency: feeCurrency, totals: totals(balance ?? emptyTotals()),
      atRisk: { page, limit, total: summary?.total[0]?.count ?? 0, items: summary?.items ?? [] },
    };
  }, snapshot);
}
