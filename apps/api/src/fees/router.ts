import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  feeDashboardQuerySchema, feeDemandCreateSchema, feeDemandQuerySchema, feeDemandUpdateSchema, feeInstructionsSchema,
  feePaymentCreateSchema, feePaymentReverseSchema, feeReportQuerySchema, feeStructureCreateSchema, feeStructureUpdateSchema,
  feeStudentQuerySchema, paginationSchema,
} from '@instiora/shared';
import { Router, type Response } from 'express';
import { Types } from 'mongoose';
import { findTerm, parse, recordId, requireRecord, requireRole, type AcademicDependencies } from '../academics/access.js';
import { writeAudit } from '../auth/context.js';
import { createRequireAuth, requireExpectedActor } from '../auth/router.js';
import { AppError } from '../errors.js';
import { createInstallments, demandResponse, findDemand, recordPayment, reversePayment } from './ledger.js';
import type { FeeModels } from './models.js';
import {
  dashboard, demandDetail, demandPage, readInstructions, scopedFilter, structurePage, structureResponse, studentOverview,
} from './views.js';

export interface FeesDependencies extends AcademicDependencies { fees: FeeModels }

function csvLine(fields: ReadonlyArray<string | number | undefined>) {
  return fields.map((field) => {
    if (typeof field === 'number') return String(field);
    const value = field ?? '';
    const escaped = /^[\t\r\n]|^[\s\uFEFF]*[=+\-@＝＋－＠]/u.test(value) ? `'${value}` : value;
    return `"${escaped.replaceAll('"', '""')}"`;
  }).join(',') + '\r\n';
}

async function sendCsv<T>(
  res: Response, name: string, headers: string[], rows: AsyncIterable<T>, columns: (row: T) => Array<string | number | undefined>,
) {
  async function* lines() {
    yield csvLine(headers);
    for await (const row of rows) yield csvLine(columns(row));
  }
  res.attachment(name).type('text/csv; charset=utf-8');
  await pipeline(Readable.from(lines()), res);
}

export function createFeesRouter(deps: FeesDependencies) {
  const router = Router();
  const { fees, models, instituteId } = deps;
  router.use(createRequireAuth(deps), requireExpectedActor);

  router.get('/student', async (req, res) => {
    const studentId = new Types.ObjectId(requireRole(res, 'student').id);
    const { page, limit, paymentPage = page, paymentLimit = limit } = parse(feeStudentQuerySchema, req.query);
    res.json(await studentOverview(deps, studentId, { page, limit }, { page: paymentPage, limit: paymentLimit }));
  });

  router.get('/receipts/:id/pdf', async (req, res) => {
    const user = requireRole(res, 'student', 'admin');
    const _id = recordId(req.params.id);
    const receipt = await fees.Receipt.findOne({
      _id, instituteId, ...(user.role === 'student' && { studentId: new Types.ObjectId(user.id) }),
    }).orFail(() => new AppError(404, 'NOT_FOUND', 'Receipt was not found.'));
    res.attachment(`fee-receipt-${receipt.number}.pdf`).send(Buffer.from(receipt.pdf));
  });

  const admin = Router();
  admin.use((_req, res, next) => {
    res.locals.feeActorId = new Types.ObjectId(requireRole(res, 'admin').id);
    next();
  });
  router.use('/admin', admin);

  admin.get('/structures', async (req, res) => {
    res.json(await structurePage(deps, parse(paginationSchema, req.query)));
  });

  admin.post('/structures', async (req, res) => {
    const input = parse(feeStructureCreateSchema, req.body);
    const actorId = res.locals.feeActorId as Types.ObjectId;
    const row = await fees.connection.transaction(async (session) => {
      const created = await new fees.Structure({ instituteId, ...input }).save({ session });
      await writeAudit(deps, res, 'fee_structure_created', actorId, session, { entityId: created._id });
      return created;
    });
    res.status(201).json(structureResponse(row));
  });

  admin.patch('/structures/:id', async (req, res) => {
    const id = recordId(req.params.id);
    const input = parse(feeStructureUpdateSchema, req.body);
    const actorId = res.locals.feeActorId as Types.ObjectId;
    const row = await fees.connection.transaction(async (session) => {
      const updated = requireRecord(await fees.Structure.findOneAndUpdate({ instituteId, _id: id }, { $set: input },
        { new: true, session, runValidators: true }).lean(), 'Fee structure');
      await writeAudit(deps, res, 'fee_structure_updated', actorId, session, { entityId: id });
      return updated;
    });
    res.json(structureResponse(row));
  });

  admin.get('/demands', async (req, res) => {
    const { page, limit, ...filters } = parse(feeDemandQuerySchema, req.query);
    res.json(await demandPage(deps, scopedFilter(deps, filters), { page, limit }));
  });

  admin.get('/demands/:id', async (req, res) => {
    res.json(await demandDetail(deps, recordId(req.params.id), parse(paginationSchema, req.query)));
  });

  admin.post('/demands', async (req, res) => {
    const input = parse(feeDemandCreateSchema, req.body);
    const actorId = res.locals.feeActorId as Types.ObjectId;
    const studentId = new Types.ObjectId(input.studentId);
    const termId = new Types.ObjectId(input.termId);
    const structureId = input.structureId && new Types.ObjectId(input.structureId);
    const row = await fees.connection.transaction(async (session) => {
      const student = requireRecord(await models.User.findOne({ instituteId, _id: studentId, role: 'student', active: true })
        .session(session).select({ displayName: 1 }).lean(), 'Student');
      await findTerm(deps, termId, session);
      if (structureId) {
        requireRecord(await fees.Structure.exists({ instituteId, _id: structureId }).session(session), 'Fee structure');
      }
      const created = await new fees.Demand({
        instituteId, studentId, termId, structureId, studentName: student.displayName, title: input.title,
        ...createInstallments(input.installments),
      }).save({ session });
      await writeAudit(deps, res, 'fee_demand_created', actorId, session, { entityId: created._id, studentId });
      return created;
    });
    res.status(201).json(demandResponse(row));
  });

  admin.patch('/demands/:id', async (req, res) => {
    const id = recordId(req.params.id);
    const input = parse(feeDemandUpdateSchema, req.body);
    const actorId = res.locals.feeActorId as Types.ObjectId;
    const row = await fees.connection.transaction(async (session) => {
      const existing = await findDemand(deps, id, session);
      if (existing.hasPayments) throw new AppError(409, 'CONFLICT', 'A demand with payment history cannot be corrected.');
      const updated = await fees.Demand.findOneAndUpdate({ instituteId, _id: id }, {
        $set: { ...input, ...(input.installments && createInstallments(input.installments)) }, $inc: { revision: 1 },
      }, { new: true, session, runValidators: true }).orFail().lean();
      await writeAudit(deps, res, 'fee_demand_updated', actorId, session, { entityId: id, studentId: existing.studentId });
      return updated;
    });
    res.json(demandResponse(row));
  });

  admin.post('/demands/:id/payments', async (req, res) => {
    const result = await recordPayment(deps, res, res.locals.feeActorId as Types.ObjectId,
      recordId(req.params.id), parse(feePaymentCreateSchema, req.body));
    res.status(result.created ? 201 : 200).json(result.payment);
  });

  admin.post('/payments/:id/reverse', async (req, res) => {
    const { reason } = parse(feePaymentReverseSchema, req.body);
    const result = await reversePayment(deps, res, res.locals.feeActorId as Types.ObjectId, recordId(req.params.id), reason);
    res.status(result.created ? 201 : 200).json(result.payment);
  });

  admin.get('/instructions', async (_req, res) => { res.json(await readInstructions(deps)); });

  admin.put('/instructions', async (req, res) => {
    const instructions = parse(feeInstructionsSchema, req.body);
    const actorId = res.locals.feeActorId as Types.ObjectId;
    await fees.connection.transaction(async (session) => {
      const result = await models.Institute.updateOne({ _id: instituteId, instituteId },
        { $set: { paymentInstructions: instructions.text } }, { session, runValidators: true });
      if (!result.matchedCount) throw new AppError(503, 'INSTITUTE_NOT_CONFIGURED', 'The institute has not been configured.');
      await writeAudit(deps, res, 'fee_instructions_updated', actorId, session, { entityId: instituteId });
    });
    res.json(instructions);
  });

  admin.get('/dashboard', async (req, res) => { res.json(await dashboard(deps, parse(feeDashboardQuerySchema, req.query))); });

  admin.get('/reports/pending.csv', async (req, res) => {
    const filter = scopedFilter(deps, parse(feeReportQuerySchema, req.query));
    const rows = fees.Demand.find({ ...filter, pending: { $gt: 0 } }).sort({ createdAt: -1, _id: -1 }).lean().cursor();
    await sendCsv(res, 'pending-fees.csv', [
      'demand_id', 'student_id', 'student_name', 'term_id', 'title', 'installment_id', 'due_on', 'amount_minor', 'paid_minor', 'pending_minor',
    ], (async function* pendingInstallments() {
      for await (const row of rows) {
        for (const installment of row.installments) if (installment.pending > 0) yield { row, installment };
      }
    }()), ({ row, installment }) => [
      row._id.toString(), row.studentId.toString(), row.studentName, row.termId.toString(), row.title,
      installment._id.toString(), installment.dueOn, installment.amount, installment.amount - installment.pending, installment.pending,
    ]);
  });

  admin.get('/reports/payments.csv', async (req, res) => {
    const filter = scopedFilter(deps, parse(feeReportQuerySchema, req.query));
    const rows = fees.Payment.find(filter).sort({ paidOn: -1, _id: -1 }).lean().cursor();
    await sendCsv(res, 'fee-payments.csv', [
      'payment_id', 'student_id', 'student_name', 'term_id', 'demand_id', 'title', 'installment_id', 'amount_minor',
      'paid_on', 'method', 'reference', 'received_at', 'receipt_number', 'reversal_of', 'reason',
    ], rows, (row) => [
      row._id.toString(), row.studentId.toString(), row.studentName, row.termId.toString(), row.demandId.toString(),
      row.title, row.installmentId.toString(), row.amount, row.paidOn, row.method, row.reference,
      row.receivedAt.toISOString(), row.receiptNumber, row.reversalOf?.toString(), row.reason,
    ]);
  });

  return router;
}
