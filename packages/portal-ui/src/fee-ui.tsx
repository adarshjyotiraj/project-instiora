import type { AuthUser, FeeDemand, FeePayment, FeeStudentOverview, FeeTotals } from "@instiora/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { CircleCheck, Clock3, Download, FileText, ReceiptText, WalletCards } from "lucide-react";
import { useState, type ReactNode } from "react";
import { formatDate, LoadState, PageHeading, Pagination } from "./academic-ui";
import { academicDownload, academicRequest, errorMessage, type ApiRequestOptions } from "./auth-api";
import { Button, EmptyState, ErrorNotice } from "./controls";
import { DataTable } from "./table";
import type { PortalPageProps } from "./workspace";

const feeBase = "/api/v1/fees";
const formatter = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
export const feeMoney = (amount: number) => formatter.format(amount / 100);
export const feeKey = (user: AuthUser) => ["fees", user.id] as const;
export const feeMethodLabels = {
  cash: "Cash", upi: "UPI", bank_transfer: "Bank transfer", cheque: "Cheque", other: "Other",
} as const;

export function feeRequest<T>(user: AuthUser, path: string, options?: ApiRequestOptions) {
  return academicRequest<T>(user, `${feeBase}${path}`, options);
}

export function FeeDownload({ user, path, filename, label }: {
  user: AuthUser; path: string; filename: string; label: string;
}) {
  const download = useMutation({ mutationFn: () => academicDownload(user, `${feeBase}${path}`, filename) });
  return (
    <div className="grid justify-items-start gap-1">
      <Button variant="outline" disabled={download.isPending} onClick={() => download.mutate()}>
        <Download className="size-4" aria-hidden="true" />{download.isPending ? "Downloading…" : label}
      </Button>
      {download.isError && <ErrorNotice>{errorMessage(download.error, "Download failed. Try again.")}</ErrorNotice>}
    </div>
  );
}

export function FeeTotalsView({ totals }: { totals: FeeTotals }) {
  return (
    <dl className="academic-details fee-totals">
      <div><dt><WalletCards aria-hidden="true" />Total</dt><dd>{feeMoney(totals.amount)}</dd></div>
      <div><dt><CircleCheck aria-hidden="true" />Paid</dt><dd>{feeMoney(totals.paid)}</dd></div>
      <div><dt><Clock3 aria-hidden="true" />Pending</dt><dd>{feeMoney(totals.pending)}</dd></div>
    </dl>
  );
}

const installmentColumns: ColumnDef<FeeDemand["installments"][number]>[] = [
  { accessorKey: "dueOn", header: "Due date", cell: ({ row }) => formatDate(row.original.dueOn) },
  { accessorKey: "amount", header: "Amount", cell: ({ row }) => feeMoney(row.original.amount) },
  { accessorKey: "paid", header: "Paid", cell: ({ row }) => feeMoney(row.original.paid) },
  { accessorKey: "pending", header: "Pending", cell: ({ row }) => feeMoney(row.original.pending) },
];

export function FeeInstallments({ demand }: { demand: FeeDemand }) {
  return <DataTable items={demand.installments} columns={installmentColumns} label={`${demand.title} installments`}
    empty="No installments to show yet." rowHeaderColumn="dueOn" getRowId={(item) => item.id} />;
}

type PaymentRow = FeePayment & { receiptLink: ReactNode; action: ReactNode };

const paymentColumns: ColumnDef<PaymentRow>[] = [
  { accessorKey: "paidOn", header: "Date", cell: ({ row }) => formatDate(row.original.paidOn) },
  { id: "entry", header: "Entry", cell: ({ row: { original } }) =>
    original.reversalOf ? "Reversal" : original.reversedAt ? "Reversed payment" : "Payment" },
  { accessorKey: "amount", header: "Amount", cell: ({ row: { original } }) =>
    feeMoney(original.reversalOf ? -original.amount : original.amount) },
  { accessorKey: "method", header: "Method", cell: ({ row: { original } }) =>
    <>{feeMethodLabels[original.method]}{original.reference && <span>{original.reference}</span>}</> },
  { id: "receipt", header: "Receipt", cell: ({ row }) => row.original.receiptLink },
];
const paymentColumnsWithActions: ColumnDef<PaymentRow>[] = [
  ...paymentColumns,
  { id: "actions", header: "Actions", cell: ({ row }) => row.original.action },
];

export function FeePayments({ user, payments, renderAction }: {
  user: AuthUser; payments: FeePayment[]; renderAction?: (payment: FeePayment) => ReactNode;
}) {
  const rows = payments.map((payment) => ({
    ...payment,
    receiptLink: <FeeDownload user={user} path={`/receipts/${payment.receipt.id}/pdf`}
      filename={`receipt-${payment.receipt.number}.pdf`} label={`Receipt ${payment.receipt.number} PDF`} />,
    action: renderAction?.(payment),
  }));
  return <DataTable<PaymentRow> items={rows} columns={renderAction ? paymentColumnsWithActions : paymentColumns}
    label="Payment history" empty="No payments have been recorded."
    rowHeaderColumn="paidOn" getRowId={(item) => item.id} />;
}

export function StudentFeesPage({ user }: PortalPageProps) {
  const [page, setPage] = useState(1);
  const [paymentPage, setPaymentPage] = useState(1);
  const fees = useQuery({
    queryKey: [...feeKey(user), "student", page, paymentPage],
    queryFn: ({ signal }) => feeRequest<FeeStudentOverview>(user, `/student?page=${page}&paymentPage=${paymentPage}`, { signal }),
  });
  const data = fees.data;
  return (
    <div className="academic-page">
      <PageHeading title="Fees" description="Review fee demands, offline payments, and receipts." />
      <LoadState busy={fees.isPending} error={fees.error} onRetry={() => void fees.refetch()} label="fees" />
      {data && <>
        <div className="academic-grid fee-summary">
          <section className="academic-card"><h2>Fee balance</h2><FeeTotalsView totals={data.totals} /></section>
          <section className="academic-card"><h2>Payment instructions</h2>
            {data.instructions.text
              ? <p className="whitespace-pre-wrap break-words">{data.instructions.text}</p>
              : <EmptyState icon={FileText}>The institute has not published payment instructions.</EmptyState>}
          </section>
        </div>
        <section className="academic-card"><h2>Fee demands</h2>
          {data.demands.items.length === 0 && <EmptyState icon={ReceiptText}>No fees have been assigned to you.</EmptyState>}
          {data.demands.items.map((demand) => (
            <section className="fee-demand grid gap-4" key={demand.id}>
              <h3 className="font-semibold">{demand.title}</h3><FeeTotalsView totals={demand} />
              <FeeInstallments demand={demand} />
            </section>
          ))}
          <Pagination result={data.demands} onPage={setPage} label="fee demands" />
        </section>
        <section className="academic-card"><h2>Payment history</h2>
          <FeePayments user={user} payments={data.payments.items} />
          <Pagination result={data.payments} onPage={setPaymentPage} label="payments" />
        </section>
      </>}
    </div>
  );
}
