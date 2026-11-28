import { feeKey, feeMoney, feeRequest, StatusNotice } from "@instiora/portal-ui";
import type { PortalPageProps } from "@instiora/portal-ui";
import { ATTENDANCE_THRESHOLD, isBelowAttendanceThreshold } from "@instiora/shared";
import type { AcademicAdminDashboard, AcademicBatchAttendance, AcademicTerm, AuthUser, FeeAtRiskStudent, FeeDashboard } from "@instiora/shared";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { linkButtonClass, PageHeader } from "./staff-layout";
import {
  dateLabel, Metric, pageLimit, panelClass, QueryContent, SelectField, TablePage, useAcademicQuery, useCatalog,
} from "./staff-ui";

function percentageLabel(percentage: number | null) {
  return percentage === null
    ? "No records"
    : new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 }).format(percentage / 100);
}

const batchColumns: ColumnDef<AcademicBatchAttendance>[] = [
  { accessorKey: "batchName", header: "Batch" },
  { accessorKey: "attended", header: "Present" },
  { accessorKey: "missed", header: "Absent" },
  { header: "Attendance", cell: ({ row }) => (
    <span className={isBelowAttendanceThreshold(row.original.percentage) ? "font-semibold text-destructive" : undefined}>
      {percentageLabel(row.original.percentage)}
    </span>
  ) },
];

function BatchChart({ batches }: { batches: AcademicBatchAttendance[] }) {
  const measured = batches.filter(({ percentage }) => percentage !== null);
  if (measured.length === 0) {
    return <StatusNotice>No batch attendance has been measured on this page.</StatusNotice>;
  }
  return (
    <figure className="grid min-w-0 gap-2">
      <figcaption className="text-sm text-muted-foreground">Regular attendance for measured batches on this page. The dashed line marks {ATTENDANCE_THRESHOLD}%.</figcaption>
      <div className="overflow-x-auto" role="region" aria-label="Batch attendance chart" tabIndex={0}>
        <div className="h-64" style={{ minWidth: Math.max(280, measured.length * 100) }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart accessibilityLayer data={measured} margin={{ top: 10, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
              <YAxis width={46} domain={[0, 100]} tickFormatter={(value: number) => `${value}%`} tick={{ fontSize: 12 }} />
              <XAxis dataKey="batchName" interval={0} tick={{ fontSize: 12 }} tickFormatter={(name: string) => name.length > 16 ? `${name.slice(0, 15)}…` : name} />
              <Tooltip formatter={(value: number) => [percentageLabel(value), "Attendance"]} />
              <ReferenceLine y={ATTENDANCE_THRESHOLD} stroke="hsl(var(--destructive))" strokeDasharray="5 5" />
              <Bar dataKey="percentage" name="Attendance" fill="hsl(var(--primary))" maxBarSize={52} radius={[5, 5, 0, 0]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </figure>
  );
}

const atRiskColumns: ColumnDef<FeeAtRiskStudent>[] = [
  { accessorKey: "studentName", header: "Student" },
  { header: "Regular attendance", cell: ({ row }) => percentageLabel(row.original.percentage) },
  { header: "Pending fees", cell: ({ row }) => feeMoney(row.original.pending) },
];

function FinanceOverview({ user, termId }: { user: AuthUser; termId: string }) {
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), limit: String(pageLimit) });
  if (termId) params.set("termId", termId);
  const finance = useQuery({
    queryKey: [...feeKey(user), "overview", termId, page],
    queryFn: ({ signal }) => feeRequest<FeeDashboard>(user, `/admin/dashboard?${params}`, { signal }),
  });
  return (
    <section className={`${panelClass} grid gap-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-semibold">Fees and at-risk students</h2>
        <Link className={linkButtonClass} to="/fees">Manage fees</Link>
      </div>
      <QueryContent query={finance} loading="Loading fee balances…" error="Fee balances could not be loaded.">
        {({ totals, atRisk }) => <>
          <dl className="grid gap-3 sm:grid-cols-2">
            <Metric label="Pending fees" value={feeMoney(totals.pending)} />
            <Metric label="At-risk students" value={atRisk.total} />
          </dl>
          <TablePage data={atRisk} columns={atRiskColumns} label="At-risk students"
            empty="No students meet both at-risk criteria for this term." onPage={setPage} />
        </>}
      </QueryContent>
    </section>
  );
}

export default function AdminOverview({ user }: PortalPageProps) {
  const [termId, setTermId] = useState("");
  const [page, setPage] = useState(1);
  const terms = useCatalog<AcademicTerm>(user, "terms");
  const dashboard = useAcademicQuery<AcademicAdminDashboard>(user, "admin/dashboard", { termId, page, limit: pageLimit });
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader title="Overview">Welcome, {user.displayName}. Review attendance across the institute.</PageHeader>
        <Link to="/academics" className={linkButtonClass}>Manage academics</Link>
      </div>
      <QueryContent query={terms} loading="Loading terms…" error="Terms could not be loaded.">
        {(items) => items.length > 0 && (
          <div className="max-w-sm">
            <SelectField
              label="Term"
              value={termId}
              placeholder="Current term"
              options={items.map(({ id, name }) => ({ value: id, label: name }))}
              onChange={(event) => { setTermId(event.target.value); setPage(1); }}
            />
          </div>
        )}
      </QueryContent>
      <QueryContent query={dashboard} loading="Loading institute attendance…" error="Institute attendance could not be loaded.">
        {({ term, summary, batches }) => term ? (
          <>
            <section className="grid gap-3" aria-label="Term attendance summary">
              <div>
                <h2 className="text-xl font-semibold">{term.name}</h2>
                <p className="text-sm text-muted-foreground">{dateLabel(term.startsOn)} – {dateLabel(term.endsOn)}</p>
              </div>
              <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Metric label="Regular attendance" value={percentageLabel(summary.percentage)} />
                <Metric label="Present records" value={summary.attended} />
                <Metric label="Absent records" value={summary.missed} />
                <Metric label="Extra class attendance" value={percentageLabel(summary.extra.percentage)} />
              </dl>
            </section>
            <section className={`${panelClass} grid gap-4`}>
              <h2 className="text-xl font-semibold">Batch attendance</h2>
              {batches.items.length > 0 && <BatchChart batches={batches.items} />}
              <TablePage data={batches} columns={batchColumns} label="Batch attendance" empty="No batches are available for this term." onPage={setPage} />
            </section>
          </>
        ) : <StatusNotice>No academic term is available. Add a term in Academics to start tracking institute attendance.</StatusNotice>}
      </QueryContent>
      <FinanceOverview user={user} termId={termId} key={termId} />
    </div>
  );
}
