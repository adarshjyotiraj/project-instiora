import { grievanceStatuses, type AcademicPage, type AuthUser, type GrievanceDetail, type GrievanceStatus, type GrievanceSummary, type SupportActor } from "@instiora/shared";
import { ChevronRight, LifeBuoy, Plus } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { LoadState, PageHeading, Pagination } from "./academic-ui";
import { ApiError, errorMessage } from "./auth-api";
import { Button, EmptyState, ErrorNotice, linkClass, StatusChip } from "./controls";
import { SupportDirectory, SupportTime, ThreadBody, ThreadForm, ThreadReplies, supportRequest, useSupportMutation, useSupportQuery } from "./support-ui";
import type { PortalPageProps } from "./workspace";

const statusNames: Record<GrievanceStatus, string> = { open: "Open", in_progress: "In progress", resolved: "Resolved" };

function GrievanceList({ user }: { user: AuthUser }) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<GrievanceStatus>();
  const filterId = useId();
  const params = new URLSearchParams({ page: String(page), limit: "20" });
  if (status) params.set("status", status);
  const grievances = useSupportQuery<AcademicPage<GrievanceSummary>>(user, `/grievances?${params.toString()}`);
  const result = grievances.data;
  const label = user.role === "teacher" ? "Assigned grievances" : user.role === "student" ? "My grievances" : "Grievance queue";
  return (
    <section className="academic-card" aria-label={label}>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-lg font-semibold">{label}</h2>
        <div className="academic-filter">
          <label htmlFor={filterId}>Filter by status</label>
          <select id={filterId} value={status ?? ""} className="academic-input" onChange={(event) => {
            setStatus(grievanceStatuses.find((value) => value === event.target.value));
            setPage(1);
          }}>
            <option value="">All statuses</option>
            {grievanceStatuses.map((value) => <option key={value} value={value}>{statusNames[value]}</option>)}
          </select>
        </div>
      </div>
      <LoadState busy={grievances.isPending} error={grievances.error} onRetry={() => void grievances.refetch()} label="grievances" />
      {result && (
        <>
          {result.items.length === 0 ? <EmptyState icon={LifeBuoy}>No grievances match this view.</EmptyState> : (
            <ul className="divide-y divide-border">
              {result.items.map(({ id, subject, status, student, assignedTeacher, updatedAt }) => (
                <li className="service-list-row flex items-start gap-3 py-3" key={id}>
                  <span className="portal-icon-tile"><LifeBuoy aria-hidden="true" /></span>
                  <div className="grid min-w-0 flex-1 gap-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Link className={`${linkClass} break-words`} to={`/help-desk?ticket=${id}`}>{subject}<ChevronRight className="service-chevron" aria-hidden="true" /></Link>
                      <StatusChip status={statusNames[status]} />
                    </div>
                    <p className="break-words text-sm text-muted-foreground">
                      {user.role !== "student" && <span>{student.displayName} · </span>}
                      {assignedTeacher ? `Assigned to ${assignedTeacher.displayName}` : "Unassigned"}
                    </p>
                    <SupportTime value={updatedAt} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Pagination result={result} onPage={setPage} label="grievances" />
        </>
      )}
    </section>
  );
}

function NewGrievance({ user }: { user: AuthUser }) {
  const navigate = useNavigate();
  const create = useSupportMutation(user, (body: { subject: string; body: string }) => supportRequest<GrievanceSummary>(user, "/grievances", { method: "POST", body }));

  return (
    <section className="academic-card service-form" aria-label="New grievance">
      <ThreadForm busy={create.isPending} error={create.error} submitLabel="Submit grievance" onCancel={() => void navigate("/help-desk")}
        onSubmit={(body) => create.mutate(body, { onSuccess: ({ id }) => void navigate(`/help-desk?ticket=${id}`, { replace: true }) })} />
    </section>
  );
}

function GrievanceTriage({ user, grievance, onReload }: { user: AuthUser; grievance: GrievanceSummary; onReload: () => void }) {
  const [status, setStatus] = useState(grievance.status);
  const [teacher, setTeacher] = useState<SupportActor | null>(grievance.assignedTeacher);
  const statusId = useId();
  const changed = status !== grievance.status || teacher?.id !== grievance.assignedTeacher?.id;
  const update = useSupportMutation(user, (body: { revision: number; status: GrievanceStatus; assignedTeacherId: string | null }) =>
    supportRequest<GrievanceSummary>(user, `/grievances/${grievance.id}`, { method: "PATCH", body }));
  const conflict = update.error instanceof ApiError && update.error.status === 409;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || update.isPending || conflict) return;
    update.mutate({ revision: grievance.revision, status, assignedTeacherId: teacher?.id ?? null });
  }

  return (
    <section className="academic-card" aria-label="Grievance triage">
      <h2 className="mb-4 text-lg font-semibold">Triage</h2>
      <form className="grid gap-4" onSubmit={submit}>
        <div className="academic-filter">
          <label htmlFor={statusId}>Status</label>
          <select id={statusId} className="academic-input" value={status} onChange={(event) => {
            const next = grievanceStatuses.find((value) => value === event.target.value);
            if (next) setStatus(next);
          }}>
            {grievanceStatuses.map((value) => <option key={value} value={value}>{statusNames[value]}</option>)}
          </select>
        </div>
        <SupportDirectory user={user} endpoint="/grievances/assignees" label="Assigned teacher" value={teacher} onChange={setTeacher} allowClear />
        {update.isError && <ErrorNotice>{errorMessage(update.error, "Could not update this grievance.")}</ErrorNotice>}
        <div className="flex flex-wrap gap-2">
          {conflict && <Button variant="outline" onClick={onReload}>Reload grievance</Button>}
          <Button className="w-fit" type="submit" disabled={!changed || update.isPending || conflict}>Save changes</Button>
        </div>
      </form>
    </section>
  );
}

function GrievanceThread({ user, id }: { user: AuthUser; id: string }) {
  const [page, setPage] = useState(1);
  const endpoint = `/grievances/${id}`;
  const thread = useSupportQuery<GrievanceDetail>(user, `${endpoint}?page=${page}&limit=20`);
  const result = thread.data;
  return (
    <>
      <LoadState busy={thread.isPending} error={thread.error} onRetry={() => void thread.refetch()} label="grievance" />
      {result && (
        <>
          <article className="academic-card grid gap-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h2 className="break-words text-xl font-semibold">{result.grievance.subject}</h2>
              <StatusChip status={statusNames[result.grievance.status]} />
            </div>
            <p className="break-words text-sm text-muted-foreground">Submitted by {result.grievance.student.displayName}</p>
            <p className="break-words text-sm text-muted-foreground">
              {result.grievance.assignedTeacher ? `Assigned to ${result.grievance.assignedTeacher.displayName}` : "Unassigned"}
            </p>
            <SupportTime value={result.grievance.createdAt} />
            <ThreadBody>{result.grievance.body}</ThreadBody>
          </article>
          {user.role === "admin" && <GrievanceTriage key={result.grievance.revision} user={user} grievance={result.grievance}
            onReload={() => void thread.refetch()} />}
          <ThreadReplies user={user} endpoint={`${endpoint}/replies`} replies={result.replies} canReply={result.grievance.status !== "resolved"} onPage={setPage} />
        </>
      )}
    </>
  );
}

export function HelpDesk({ user }: PortalPageProps) {
  const [params] = useSearchParams();
  const rawTicket = params.get("ticket");
  const ticket = rawTicket && /^[a-f\d]{24}$/i.test(rawTicket) ? rawTicket : null;
  const creating = user.role === "student" && params.get("view") === "new";
  return (
    <div className="academic-page">
      <PageHeading title={creating ? "New grievance" : "Help desk"} action={ticket ? (
        <Link to="/help-desk" className="academic-link">All grievances</Link>
      ) : user.role === "student" && !creating ? (
        <Link className="academic-link service-compose" to="/help-desk?view=new"><Plus aria-hidden="true" className="size-4" />New grievance</Link>
      ) : undefined} />
      {creating ? <NewGrievance user={user} /> : ticket ? <GrievanceThread key={ticket} user={user} id={ticket} /> : <GrievanceList user={user} />}
    </div>
  );
}
