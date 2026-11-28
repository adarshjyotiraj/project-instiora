import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import type { FeePaymentMethod } from '@instiora/shared';
import type { PaymentRecord } from './models.js';

const resolve = createRequire(import.meta.url).resolve;
const methods: Record<FeePaymentMethod, string> = {
  cash: 'Cash', upi: 'UPI', bank_transfer: 'Bank transfer', cheque: 'Cheque', other: 'Other',
};
let fonts: { latin: Buffer; devanagari: Buffer } | undefined;

function writeText(doc: PDFKit.PDFDocument, input: string) {
  const value = input.replace(/[\p{Cc}\s]+/gu, ' ').trim();
  const runs = value.match(/[\p{Script_Extensions=Devanagari}\u200c\u200d]+|[^\p{Script_Extensions=Devanagari}\u200c\u200d]+/gu) ?? [];
  for (const [index, run] of runs.entries()) {
    const devanagari = /\p{Script_Extensions=Devanagari}/u.test(run);
    doc.font(devanagari ? 'Devanagari' : 'Latin').text(run, { continued: index < runs.length - 1 });
  }
}

function formatAmount(amount: number) {
  const whole = new Intl.NumberFormat('en-IN').format(Math.floor(amount / 100));
  return `INR ${whole}.${String(amount % 100).padStart(2, '0')}`;
}

export async function renderReceipt(
  institute: string, payment: PaymentRecord, dueOn: string, timeZone: string, originalNumber?: number,
): Promise<Buffer> {
  fonts ??= {
    latin: readFileSync(resolve('@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff')),
    devanagari: readFileSync(resolve('@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-400-normal.woff')),
  };
  const heading = payment.reversalOf ? 'Fee payment reversal' : 'Fee payment receipt';
  const doc = new PDFDocument({
    size: 'A4', margin: 54, info: { Title: `${heading} ${payment.receiptNumber}`, CreationDate: payment.receivedAt },
  });
  doc.registerFont('Latin', fonts.latin).registerFont('Devanagari', fonts.devanagari);
  doc.fillColor('#1D2836').fontSize(18);
  writeText(doc, institute);
  doc.moveDown(0.5).font('Latin').fontSize(14).text(`${heading} ${payment.receiptNumber}`);
  doc.moveDown(0.8).fontSize(11);
  writeText(doc, `Student: ${payment.studentName}`);
  writeText(doc, `Fee demand: ${payment.title}`);
  writeText(doc, `Installment due: ${dueOn}`);
  writeText(doc, `Amount: ${formatAmount(payment.amount)}`);
  writeText(doc, `${payment.reversalOf ? 'Reversed on' : 'Paid on'}: ${payment.paidOn} (${timeZone})`);
  writeText(doc, `Method: ${methods[payment.method]}`);
  if (payment.reference) writeText(doc, `Reference: ${payment.reference}`);
  if (originalNumber !== undefined) writeText(doc, `Original receipt: ${originalNumber}`);
  if (payment.reason) writeText(doc, `Reason: ${payment.reason}`);
  doc.moveDown(0.8).fillColor('#4B5967').fontSize(9);
  writeText(doc, `Recorded: ${payment.receivedAt.toISOString()}`);
  doc.end();
  const chunks: Buffer[] = [];
  for await (const chunk of doc) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
