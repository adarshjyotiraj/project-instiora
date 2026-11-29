import {
  transportAssignmentSchema, type AuthUser, type StudentTransport, type TransportRoute, type TransportStop, type TransportStudent,
} from "@instiora/shared";
import { BusFront } from "lucide-react";
import { useDeferredValue, useState, type FormEvent } from "react";
import { LoadState, PageHeading } from "./academic-ui";
import { ApiError } from "./auth-api";
import { Button, EmptyState, ErrorNotice, InputField, StatusNotice } from "./controls";
import { TransportRoutes, TransportVehicles } from "./transport-catalogue";
import { TransportFormActions, TransportList, TransportRecordPicker, useTransportQuery, useTransportWrite } from "./transport-ui";
import type { PortalPage, PortalPageProps } from "./workspace";

function StudentTransportPage({ user }: { user: AuthUser }) {
  const query = useTransportQuery<StudentTransport>(user, "me");
  const result = query.data;
  if (query.error instanceof ApiError && query.error.details?.code === "CAMPUS_MODULE_DISABLED") {
    return <EmptyState icon={BusFront}>Transport is currently unavailable.</EmptyState>;
  }
  return (
    <>
      <LoadState busy={query.isPending} error={query.error} label="transport details" onRetry={() => void query.refetch()} />
      {result?.status === "inactive" && <ErrorNotice>Your transport service is inactive. Contact the institute to request access.</ErrorNotice>}
      {result?.status === "unassigned" && <EmptyState icon={BusFront}>A pickup stop has yet to be assigned.</EmptyState>}
      {result?.status === "active" && (
        <article className="academic-card transport-assignment">
          <h2 className="service-title"><span className="portal-icon-tile"><BusFront aria-hidden="true" /></span>{result.route.name}</h2>
          <dl className="academic-details transport-details">
            <div><dt className="text-sm text-muted-foreground">Pickup stop</dt><dd className="font-medium">{result.stop.name}</dd></div>
            <div><dt className="text-sm text-muted-foreground">Pickup time</dt><dd><time dateTime={result.stop.pickupTime}>{result.stop.pickupTime}</time></dd></div>
            <div><dt className="text-sm text-muted-foreground">Vehicle</dt><dd>{result.vehicle.label} · {result.vehicle.registrationNo}</dd></div>
            {result.stop.location && <div><dt className="text-sm text-muted-foreground">Pickup location</dt><dd>{result.stop.location}</dd></div>}
          </dl>
        </article>
      )}
    </>
  );
}

function AssignmentForm({ user, student, onCancel, onSaved }: { user: AuthUser; student: TransportStudent; onCancel: () => void; onSaved: () => void }) {
  const assignment = student.assignment;
  const [routeId, setRouteId] = useState(assignment?.routeId ?? "");
  const [stopId, setStopId] = useState(assignment?.stopId ?? "");
  const mutation = useTransportWrite(user, `students/${student.id}/assignment`, "PUT", onSaved);
  const validated = transportAssignmentSchema.safeParse({ stopId });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (validated.success && !mutation.isPending) mutation.mutate(validated.data);
  }

  return (
    <form className="academic-card" onSubmit={submit}>
      <h3 className="font-semibold">Pickup stop for {student.displayName}</h3>
      <TransportRecordPicker<TransportRoute> user={user} resource="routes" label="Route" value={routeId}
        onChange={(next) => { setRouteId(next); setStopId(""); }} format={({ name, code }) => `${name} · ${code}`} />
      {routeId && <TransportRecordPicker<TransportStop> key={routeId} user={user} resource={`routes/${routeId}/stops`} label="Pickup stop"
        value={stopId} onChange={setStopId} current={stopId === assignment?.stopId ? assignment.stopName : undefined}
        format={({ name, pickupTime }) => `${name} · ${pickupTime}`} />}
      {assignment && <Button className="w-fit" variant="outline" disabled={mutation.isPending} onClick={() => mutation.mutate({ stopId: null })}>Remove assignment</Button>}
      <TransportFormActions label="Save assignment" busy={mutation.isPending} error={mutation.error} onCancel={onCancel} disabled={!validated.success} />
    </form>
  );
}

function Assignments({ user }: { user: AuthUser }) {
  const [search, setSearch] = useState("");
  const [student, setStudent] = useState<TransportStudent>();
  const [saved, setSaved] = useState(false);
  const query = useDeferredValue(search.trim());
  return (
    <section className="grid gap-4" aria-labelledby="transport-assignments">
      <h2 id="transport-assignments" className="text-xl font-semibold">Student assignments</h2>
      <InputField label="Search students by name or username" maxLength={100} value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
      {student && <AssignmentForm key={student.id} user={user} student={student}
        onCancel={() => setStudent(undefined)} onSaved={() => { setStudent(undefined); setSaved(true); }} />}
      {saved && <StatusNotice>Transport assignment saved.</StatusNotice>}
      <TransportList<TransportStudent> key={query} user={user} resource="students" search={query} singular="students" empty="No matching students."
        render={(row) => (
          <article className="academic-card">
            <header className="academic-card-heading">
              <div className="min-w-0 break-words">
                <h3 className="font-semibold">{row.displayName}</h3>
                <p>{row.username}</p>
              </div>
              <Button variant="outline" disabled={Boolean(student)} onClick={() => { setStudent(row); setSaved(false); }}
                aria-label={`Assign stop for ${row.displayName}`}>Assign stop</Button>
            </header>
            <p className="text-sm">{row.assignment?.stopName ?? "No pickup stop assigned"}</p>
          </article>
        )} />
    </section>
  );
}

const managementViews = [
  { label: "Vehicles", Component: TransportVehicles },
  { label: "Routes and stops", Component: TransportRoutes },
  { label: "Student assignments", Component: Assignments },
] as const;

function ManageTransport({ user }: { user: AuthUser }) {
  const [view, setView] = useState<(typeof managementViews)[number]>(managementViews[0]);
  const { Component } = view;
  return (
    <>
      <div role="group" aria-label="Transport management" className="flex flex-wrap gap-2">
        {managementViews.map((option) => <Button key={option.label} aria-pressed={option === view} variant={option === view ? "primary" : "outline"}
          onClick={() => setView(option)}>{option.label}</Button>)}
      </div>
      <Component user={user} />
    </>
  );
}

function TransportPage({ user }: PortalPageProps) {
  return (
    <section className="academic-page">
      <PageHeading title="Transport" />
      {user.role === "student" ? <StudentTransportPage user={user} /> : <ManageTransport user={user} />}
    </section>
  );
}

export const transportPage: PortalPage & { module: "transport" } = {
  path: "transport", label: "Transport", icon: BusFront, Component: TransportPage, roles: ["student", "admin", "staff"], module: "transport",
};