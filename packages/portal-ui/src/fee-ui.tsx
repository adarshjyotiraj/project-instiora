import type { AuthUser, FeeDemand, FeePayment, FeeStudentOverview, FeeTotals } from "@instiora/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { formatDate, LoadState, PageHeading, Pagination } from "./academic-ui";
import { academicDownload, academicRequest, errorMessage, type ApiRequestOptions } from "./auth-api";
import { Button, ErrorNotice } from "./controls";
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
        {download.isPending ? "Downloading…" : label}
      </Button>
      {download.isError && <ErrorNotice>{errorMessage(download.error, "Download failed. Try again.")}</ErrorNotice>}
    </div>
  );
}

export function FeeTotalsView({ totals }: { totals: FeeTotals }) {
  return (
    <dl className="academic-details">
      <div><dt>Total</dt><dd>{feeMoney(totals.amount)}</dd></div>
      <div><dt>Paid</dt><dd>{feeMoney(totals.paid)}</dd></div>
      <div><dt>Pending</dt><dd>{feeMoney(totals.pending)}</dd></div>
    </dl>
  );
}

export function FeeInstallments({ demand }: { demand: FeeDemand }) {
  return (
    <div className="academic-table-scroll" role="region" aria-label={`${demand.title} installments`} tabIndex={0}>
      <table className="academic-table">
        <thead><tr><th scope="col">Due date</th><th scope="col">Amount</th><th scope="col">Paid</th><th scope="col">Pending</th></tr></thead>
        <tbody>{demand.installments.map((item) => (
          <tr key={item.id}><th scope="row">{formatDate(item.dueOn)}</th><td>{feeMoney(item.amount)}</td>
            <td>{feeMoney(item.paid)}</td><td>{feeMoney(item.pending)}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export function FeePayments({ user, payments, renderAction }: {
  user: AuthUser; payments: FeePayment[]; renderAction?: (payment: FeePayment) => ReactNode;
}) {
  if (!payments.length) return <p className="academic-empty">No payments have been recorded.</p>;
  return (
    <div className="academic-table-scroll" role="region" aria-label="Payment history" tabIndex={0}>
      <table className="academic-table">
        <thead><tr><th scope="col">Date</th><th scope="col">Entry</th><th scope="col">Amount</th>
          <th scope="col">Method</th><th scope="col">Receipt</th>{renderAction && <th scope="col">Actions</th>}</tr></thead>
        <tbody>{payments.map((item) => (
          <tr key={item.id}>
            <th scope="row">{formatDate(item.paidOn)}</th><td>{item.reversalOf ? "Reversal" : item.reversedAt ? "Reversed payment" : "Payment"}</td>
            <td>{feeMoney(item.reversalOf ? -item.amount : item.amount)}</td>
            <td>{feeMethodLabels[item.method]}{item.reference && <span>{item.reference}</span>}</td>
            <td><FeeDownload user={user} path={`/receipts/${item.receipt.id}/pdf`}
              filename={`receipt-${item.receipt.number}.pdf`} label={`Receipt ${item.receipt.number} PDF`} /></td>
            {renderAction && <td>{renderAction(item)}</td>}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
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
        <div className="academic-grid">
          <section className="academic-card"><h2>Fee balance</h2><FeeTotalsView totals={data.totals} /></section>
          <section className="academic-card"><h2>Payment instructions</h2>
            {data.instructions.text
              ? <p className="whitespace-pre-wrap break-words">{data.instructions.text}</p>
              : <p className="academic-empty">The institute has not published payment instructions.</p>}
          </section>
        </div>
        <section className="academic-card"><h2>Fee demands</h2>
          {data.demands.items.length === 0 && <p className="academic-empty">No fees have been assigned to you.</p>}
          {data.demands.items.map((demand) => (
            <section className="grid gap-2" key={demand.id}>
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
