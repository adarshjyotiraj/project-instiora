import { academicRequest } from "@instiora/portal-ui";
import type { PortalPageProps } from "@instiora/portal-ui";
import { auditEventLabels, auditEvents } from "@instiora/shared";
import type { AcademicPage, AuditEntry, Role } from "@instiora/shared";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useState } from "react";
import { PageHeader } from "./staff-layout";
import { pageLimit, panelClass, QueryContent, SelectField, TablePage } from "./staff-ui";

const eventOptions = auditEvents.map((value) => ({ value, label: auditEventLabels[value] }))
  .sort((first, second) => first.label.localeCompare(second.label));

const dateTime = new Intl.DateTimeFormat(undefined, {
  year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
  timeZone: "UTC", timeZoneName: "short",
});

const roleNames: Record<Role, string> = { admin: "Administrator", staff: "Staff", student: "Student", teacher: "Teacher" };

const columns: ColumnDef<AuditEntry>[] = [
  { header: "Event", cell: ({ row }) => auditEventLabels[row.original.event] ?? row.original.event },
  { header: "Details", cell: ({ row }) => {
    const { previousRole, newRole } = row.original;
    return previousRole && newRole ? `${roleNames[previousRole]} to ${roleNames[newRole]}` : "—";
  } },
  { header: "Occurred at (UTC)", cell: ({ row }) => (
    <time className="whitespace-nowrap" dateTime={row.original.occurredAt}>
      {dateTime.format(new Date(row.original.occurredAt))}
    </time>
  ) },
  { accessorKey: "userId", header: "Actor ID", cell: ({ row }) => row.original.userId ?? "Unavailable" },
  { accessorKey: "entityId", header: "Record ID", cell: ({ row }) => row.original.entityId ?? "—" },
  { accessorKey: "studentId", header: "Student ID", cell: ({ row }) => row.original.studentId ?? "—" },
  { accessorKey: "requestId", header: "Request ID", cell: ({ row }) => row.original.requestId ?? "—" },
];

export default function AdminAudit({ user }: PortalPageProps) {
  const [event, setEvent] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), limit: String(pageLimit) });
  if (event) params.set("event", event);
  const audit = useQuery({
    queryKey: ["portal", user.id, "audit", event, page],
    queryFn: ({ signal }) => academicRequest<AcademicPage<AuditEntry>>(user, `/api/v1/audit?${params}`, { signal }),
  });

  return (
    <div className="grid min-w-0 gap-4">
      <PageHeader title="Audit log">Review sign-ins and changes to institute records.</PageHeader>
      <section aria-label="Audit entries" className={`${panelClass} grid gap-4`}>
        <div className="max-w-sm">
          <SelectField label="Event type" options={eventOptions} placeholder="All events" value={event}
            onChange={(change) => { setEvent(change.target.value); setPage(1); }} />
        </div>
        <QueryContent query={audit} loading="Loading audit entries…" error="Audit entries could not be loaded.">
          {(data) => <TablePage data={data} columns={columns} label="Audit log entries"
            empty={event ? "No audit entries match this event type." : "No audit entries yet."} onPage={setPage} />}
        </QueryContent>
      </section>
    </div>
  );
}
