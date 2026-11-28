import { z } from 'zod';
import { academicDateSchema, objectIdSchema, type AcademicPage } from './academics.js';
import { paginationSchema } from './identity.js';

export const feeCurrency = 'INR' as const;
export const feePaymentMethods = ['cash', 'upi', 'bank_transfer', 'cheque', 'other'] as const;
export type FeePaymentMethod = (typeof feePaymentMethods)[number];

const text = (max: number) => z.string().trim().min(1, 'Enter a value').max(max);
const amount = z.number().int().positive().safe();
const installments = z.array(z.object({ dueOn: academicDateSchema, amount }).strict()).min(1).max(100)
  .refine((items) => Number.isSafeInteger(items.reduce((total, item) => total + item.amount, 0)), 'Total amount is too large');

export const feeStructureCreateSchema = z.object({
  title: text(120),
  installments,
}).strict();

export const feeStructureUpdateSchema = feeStructureCreateSchema.partial()
  .refine(({ title, installments }) => title !== undefined || installments !== undefined, 'Enter a change');

export const feeDemandCreateSchema = feeStructureCreateSchema.extend({
  studentId: objectIdSchema,
  termId: objectIdSchema,
  structureId: objectIdSchema.optional(),
});

export const feeDemandUpdateSchema = feeStructureCreateSchema.partial()
  .refine(({ title, installments }) => title !== undefined || installments !== undefined, 'Enter a correction');

export const feePaymentCreateSchema = z.object({
  installmentId: objectIdSchema,
  amount,
  paidOn: academicDateSchema,
  method: z.enum(feePaymentMethods),
  reference: text(200).optional(),
  idempotencyKey: text(128),
}).strict();

export const feePaymentReverseSchema = z.object({ reason: text(500) }).strict();
export const feeInstructionsSchema = z.object({ text: z.string().trim().max(4000) }).strict();

export interface FeeTotals {
  amount: number;
  paid: number;
  pending: number;
}

export interface FeeInstallment extends FeeTotals {
  id: string;
  dueOn: string;
}

export interface FeeStructure {
  id: string;
  title: string;
  installments: z.infer<typeof installments>;
  amount: number;
  createdAt: string;
}

export interface FeeDemand extends FeeTotals {
  id: string;
  studentId: string;
  studentName: string;
  termId: string;
  structureId?: string;
  title: string;
  currency: typeof feeCurrency;
  createdAt: string;
  installments: FeeInstallment[];
}

export interface FeePayment {
  id: string;
  demandId: string;
  installmentId: string;
  studentId: string;
  amount: number;
  paidOn: string;
  method: FeePaymentMethod;
  reference?: string;
  receivedAt: string;
  receipt: { id: string; number: number };
  reversalOf?: string;
  reversedAt?: string;
}

export type FeeInstructions = z.infer<typeof feeInstructionsSchema>;
export interface FeeStudentOverview {
  currency: typeof feeCurrency;
  totals: FeeTotals;
  instructions: FeeInstructions;
  demands: AcademicPage<FeeDemand>;
  payments: AcademicPage<FeePayment>;
}

export interface FeeDemandDetail {
  demand: FeeDemand;
  payments: AcademicPage<FeePayment>;
}

export interface FeeAtRiskStudent {
  studentId: string;
  studentName: string;
  percentage: number;
  pending: number;
}

export interface FeeDashboard {
  termId: string | null;
  currency: typeof feeCurrency;
  totals: FeeTotals;
  atRisk: AcademicPage<FeeAtRiskStudent>;
}

export const feeReportQuerySchema = z.object({ studentId: objectIdSchema.optional(), termId: objectIdSchema.optional() });
export const feeDemandQuerySchema = paginationSchema.extend(feeReportQuerySchema.shape);
export const feeDashboardQuerySchema = paginationSchema.extend({ termId: objectIdSchema.optional() });
export const feeStudentQuerySchema = paginationSchema.extend({
  paymentPage: paginationSchema.shape.page.removeDefault().optional(),
  paymentLimit: paginationSchema.shape.limit.removeDefault().optional(),
});
