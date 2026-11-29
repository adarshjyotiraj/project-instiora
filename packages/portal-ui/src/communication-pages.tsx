import {
  academicDateSchema, campusCalendarKinds, campusLeaveStatuses, campusLeaveWriteSchema, campusNoticeKinds, objectIdSchema,
} from "@instiora/shared";
import type {
  AcademicPage, AuthUser, CampusLeaveChoice, CampusLeaveRequest, CampusLeaveStatus, CampusLeaveWrite, CampusPublication, CampusSyllabus,
} from "@instiora/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, CalendarDays, CalendarRange, ChevronRight, ClipboardList, FileText, Megaphone, Newspaper } from "lucide-react";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { formatDate, LoadState, PageHeading, Pagination } from "./academic-ui";
import { academicRequest, errorMessage } from "./auth-api";
import { Button, EmptyState, ErrorNotice, InputField, linkClass, StatusChip, StatusNotice, TextAreaField } from "./controls";
import type { PortalPageProps } from "./workspace";

export { LoadState, PageHeading, Pagination, TextAreaField as CampusTextArea };

type Params = Record<string, string | number | undefined>;
type PublicationSection = "notices" | "calendar";
export const publicationKinds = { notices: campusNoticeKinds, calendar: campusCalendarKinds };
export const campusLabels = {
  circular: "Circular", news: "News", event: "Event", holiday: "Holiday", exam: "Exam",
  all: "Everyone", students: "Students only",
  pending: "Pending", approved: "Approved", rejected: "Rejected",
} as const;
const communicationKey = (user: AuthUser) => ["portal", user.id, "communication"];

function communicationUrl(path: string, params: Params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  return `/api/v1/communication/${path}${search.size ? `?${search}` : ""}`;
}

export function useCommunicationQuery<T>(user: AuthUser, path: string, params: Params = {}, enabled = true) {
  return useQuery({
    queryKey: [...communicationKey(user), path, params],
    queryFn: ({ signal }) => academicRequest<T>(user, communicationUrl(path, params), { signal }),
    enabled,
  });
}

export function useCommunicationWrite<T extends object>(
  user: AuthUser, path: string, method: "POST" | "PATCH" = "POST", onSaved?: () => void,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: T) => academicRequest<unknown>(user, communicationUrl(path), { method, body }),
    onSuccess: () => {
      onSaved?.();
      return client.invalidateQueries({ queryKey: communicationKey(user) });
    },
  });
}

export function CampusSelect({ label, children, ...props }: ComponentProps<"select"> & { label: string }) {
  const id = useId();
  return (
    <div className="academic-filter">
      <label htmlFor={id}>{label}</label>
      <select {...props} id={id} className="academic-input">{children}</select>
    </div>
  );
}

export function CampusDateRange({ startsOn, endsOn }: { startsOn: string; endsOn: string }) {
  return (
    <>
      <time dateTime={startsOn}>{formatDate(startsOn)}</time>
      {startsOn !== endsOn && <> – <time dateTime={endsOn}>{formatDate(endsOn)}</time></>}
    </>
  );
}

const publicationIcons = { circular: Megaphone, news: Newspaper, event: CalendarDays, holiday: CalendarRange, exam: FileText };

export function PublicationCard({ item, href, actions, studentSection, monthRow }: {
  item: CampusPublication; href?: string; actions?: ReactNode; studentSection?: PublicationSection; monthRow?: boolean;
}) {
  const Icon = publicationIcons[item.kind];
  const Title = monthRow ? "h3" : "h2";
  return (
    <article className="academic-card campus-publication" data-section={studentSection}>
      {studentSection && (
        studentSection === "calendar" && "startsOn" in item ? (
          <span className="campus-date-tile" aria-hidden="true">
            <strong>{formatDate(item.startsOn, { day: "2-digit" })}</strong>
            <span>{formatDate(item.startsOn, { month: "short" })}</span>
          </span>
        ) : <span className="portal-icon-tile"><Icon aria-hidden="true" /></span>
      )}
      <header className="academic-card-heading">
        <div className="min-w-0">
          <Title>{href ? (
            <Link className="campus-publication-link rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring" to={href}>
              {item.title}{studentSection && <ChevronRight aria-hidden="true" />}
            </Link>
          ) : item.title}</Title>
          <p className="campus-publication-meta">
            <span className="campus-kind" data-kind={item.kind}>{campusLabels[item.kind]}</span>
            {"startsOn" in item && <>{!studentSection && " · "}<span><CampusDateRange startsOn={item.startsOn} endsOn={item.endsOn} /></span></>}
            {!item.publishedAt && <> · Draft · {campusLabels[item.audience]}</>}
            {item.publishedAt && !("startsOn" in item) && <>{!studentSection && " · "}<time dateTime={item.publishedAt}>{formatDate(item.publishedAt.slice(0, 10))}</time></>}
          </p>
        </div>
        {actions}
      </header>
      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{item.body}</p>
    </article>
  );
}

function StudentCalendarList({ items }: { items: CampusPublication[] }) {
  const groups: { month: string; items: [CampusPublication, ...CampusPublication[]] }[] = [];
  for (const item of items) {
    const month = "startsOn" in item ? formatDate(item.startsOn, { month: "long", year: "numeric" }) : "";
    const previous = groups[groups.length - 1];
    if (previous?.month === month) previous.items.push(item);
    else groups.push({ month, items: [item] });
  }
  return groups.map((group) => (
    <section className="student-calendar-month" key={group.items[0].id}>
      {group.month && <h2><CalendarDays aria-hidden="true" />{group.month}</h2>}
      <div className="student-calendar-entries">
        {group.items.map((item) => <PublicationCard key={item.id} item={item} href={`/calendar?publication=${item.id}`} studentSection="calendar" monthRow />)}
      </div>
    </section>
  ));
}

function PublicationDetail({ user, section, id }: { user: AuthUser; section: PublicationSection; id: string }) {
  const valid = objectIdSchema.safeParse(id).success;
  const detail = useCommunicationQuery<CampusPublication>(user, `publications/${valid ? id : "unavailable"}`, {}, valid);
  const item = detail.data;
  const eligible = item && publicationKinds[section].some((kind) => item.kind === kind);
  return (
    <>
      <Link className={linkClass} to={`/${section}`}>Back to {section}</Link>
      {(!valid || (item && !eligible)) && <StatusNotice>This publication is unavailable.</StatusNotice>}
      {valid && <LoadState busy={detail.isPending} error={detail.error} onRetry={() => void detail.refetch()} label="publication" />}
      {eligible && <PublicationCard item={item} studentSection={user.role === "student" ? section : undefined} />}
    </>
  );
}

function PublicationPage({ user, section, action }: PortalPageProps & { section: PublicationSection; action?: ReactNode }) {
  const [search] = useSearchParams();
  const id = search.get("publication");
  const [page, setPage] = useState(1);
  const [kind, setKind] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const badRange = Boolean(from && to && from > to);
  const calendar = section === "calendar";
  const query = useCommunicationQuery<AcademicPage<CampusPublication>>(user, section, { page, kind, from, to }, !id && !badRange);
  const update = (setter: (value: string) => void, value: string) => { setter(value); setPage(1); };
  return (
    <section className="academic-page campus-publications">
      <PageHeading title={calendar ? "Campus calendar" : "Campus notices"} action={action} />
      {id ? <PublicationDetail user={user} section={section} id={id} /> : (
        <>
          <div className="campus-publication-filters grid max-w-3xl gap-4 sm:grid-cols-3">
            <CampusSelect label="Category" value={kind} onChange={(event) => update(setKind, event.target.value)}>
              <option value="">All categories</option>
              {publicationKinds[section].map((value) => <option key={value} value={value}>{campusLabels[value]}</option>)}
            </CampusSelect>
            {calendar && (
              <>
                <InputField label="From" type="date" value={from} onChange={(event) => update(setFrom, event.target.value)} />
                <InputField label="Through" type="date" value={to} error={badRange ? "Choose an end date on or after the start date." : undefined}
                  onChange={(event) => update(setTo, event.target.value)} />
              </>
            )}
          </div>
          {!badRange && <LoadState busy={query.isPending} error={query.error} onRetry={() => void query.refetch()} label={section} />}
          {!badRange && query.data && (
            <>
              {query.data.items.length === 0 && <EmptyState icon={calendar ? CalendarDays : Megaphone}>{calendar ? "No calendar entries match these filters." : "No notices match this category."}</EmptyState>}
              {calendar && user.role === "student" ? <StudentCalendarList items={query.data.items} /> :
                query.data.items.map((item) => <PublicationCard key={item.id} item={item} href={`/${section}?publication=${item.id}`}
                  studentSection={user.role === "student" ? section : undefined} />)}
              <Pagination result={query.data} onPage={setPage} label={section} />
            </>
          )}
        </>
      )}
    </section>
  );
}

export function CampusNoticesPage(props: PortalPageProps & { action?: ReactNode }) {
  return <PublicationPage {...props} section="notices" />;
}

export function CampusCalendarPage(props: PortalPageProps & { action?: ReactNode }) {
  return <PublicationPage {...props} section="calendar" />;
}

export function LeaveCard({ item, showStudent, children }: { item: CampusLeaveRequest; showStudent?: boolean; children?: ReactNode }) {
  return (
    <article className="academic-card campus-leave-card">
      <header className="academic-card-heading">
        <div>
          <h2>{showStudent ? item.studentName : item.subjectName}</h2>
          <p>{showStudent ? `${item.subjectName} · ` : ""}{item.teacherName} · {item.termName}</p>
          <p className="campus-leave-dates">{!showStudent && <CalendarDays aria-hidden="true" />}<span><CampusDateRange startsOn={item.startsOn} endsOn={item.endsOn} /></span></p>
        </div>
        <StatusChip status={campusLabels[item.status]} />
      </header>
      {item.reason && <p className="whitespace-pre-wrap break-words text-sm"><strong>Reason</strong><br />{item.reason}</p>}
      {item.reviewNote && <p className="whitespace-pre-wrap break-words text-sm"><strong>Review note</strong><br />{item.reviewNote}</p>}
      {children}
    </article>
  );
}

export function LeaveStatusFilter({ status, onStatus }: { status: CampusLeaveStatus | ""; onStatus: (status: CampusLeaveStatus | "") => void }) {
  return (
    <div className="max-w-60">
      <CampusSelect label="Status" value={status} onChange={(event) => {
        const value = campusLeaveStatuses.find((option) => option === event.target.value);
        onStatus(value ?? "");
      }}>
        <option value="">All statuses</option>
        {campusLeaveStatuses.map((value) => <option key={value} value={value}>{campusLabels[value]}</option>)}
      </CampusSelect>
    </div>
  );
}

function LeaveForm({ user, onSubmitted }: Pick<PortalPageProps, "user"> & { onSubmitted: () => void }) {
  const [startsOn, setStartsOn] = useState("");
  const [endsOn, setEndsOn] = useState("");
  const [reason, setReason] = useState("");
  const [selected, setSelected] = useState<CampusLeaveChoice>();
  const [page, setPage] = useState(1);
  const [formError, setFormError] = useState("");
  const badRange = Boolean(startsOn && endsOn && startsOn > endsOn);
  const validDates = !badRange && academicDateSchema.safeParse(startsOn).success && academicDateSchema.safeParse(endsOn).success;
  const choices = useCommunicationQuery<AcademicPage<CampusLeaveChoice>>(user, "leaves/choices", { startsOn, endsOn, page }, validDates);
  const write = useCommunicationWrite<CampusLeaveWrite>(user, "leaves");
  const options = choices.data?.items ?? [];
  const visible = selected && !options.some(({ slotId }) => slotId === selected.slotId) ? [selected, ...options] : options;
  function updateDate(setDate: (value: string) => void, date: string) {
    setDate(date);
    setSelected(undefined);
    setPage(1);
    setFormError("");
  }
  return (
    <form className="academic-card campus-leave-form" onSubmit={(event) => {
      event.preventDefault();
      if (write.isPending) return;
      const request = campusLeaveWriteSchema.safeParse({ startsOn, endsOn, slotId: selected?.slotId, reason });
      if (!request.success) { setFormError(request.error.issues[0]?.message ?? "Check the leave request details."); return; }
      setFormError("");
      write.mutate(request.data, { onSuccess: () => {
        updateDate(setStartsOn, "");
        setEndsOn("");
        setReason("");
        onSubmitted();
      } });
    }}>
      <h2 className="campus-card-title"><span className="portal-icon-tile"><ClipboardList aria-hidden="true" /></span>Request leave</h2>
      <fieldset className="grid min-w-0 gap-4 sm:grid-cols-2" disabled={write.isPending}>
        <InputField label="Start date" type="date" required value={startsOn} onChange={(event) => updateDate(setStartsOn, event.target.value)} />
        <InputField label="End date" type="date" required value={endsOn} error={badRange ? "Choose an end date on or after the start date." : undefined}
          onChange={(event) => updateDate(setEndsOn, event.target.value)} />
        <div className="grid min-w-0 gap-3 sm:col-span-2">
          <CampusSelect label="Teacher and class" required value={selected?.slotId ?? ""} disabled={!validDates || visible.length === 0}
            onChange={(event) => setSelected(visible.find(({ slotId }) => slotId === event.target.value))}>
            <option value="">{validDates ? "Choose a teacher and class" : "Choose your leave dates first"}</option>
            {visible.map((option) => (
              <option key={option.slotId} value={option.slotId}>{option.teacherName} · {option.subjectName} · {option.termName}</option>
            ))}
          </CampusSelect>
          {validDates && <LoadState busy={choices.isPending} error={choices.error} onRetry={() => void choices.refetch()} label="eligible classes" />}
          {validDates && choices.data && (
            <>
              {choices.data.total === 0 && <EmptyState icon={CalendarRange}>No enrolled classes fall within these dates.</EmptyState>}
              <Pagination result={choices.data} onPage={setPage} label="eligible classes" />
            </>
          )}
        </div>
        <div className="sm:col-span-2">
          <TextAreaField label="Reason" required maxLength={1_000} value={reason} onChange={(event) => setReason(event.target.value)} />
        </div>
      </fieldset>
      {formError && <ErrorNotice>{formError}</ErrorNotice>}
      {write.isError && <ErrorNotice>{errorMessage(write.error, "Could not submit the leave request.")}</ErrorNotice>}
      {write.isSuccess && <StatusNotice>Leave request sent.</StatusNotice>}
      <Button className="w-fit" type="submit" disabled={!validDates || !selected || write.isPending}>
        {write.isPending ? "Submitting…" : "Submit request"}
      </Button>
    </form>
  );
}

export function StudentLeavePage({ user }: PortalPageProps) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<CampusLeaveStatus | "">("");
  const requests = useCommunicationQuery<AcademicPage<CampusLeaveRequest>>(user, "leaves", { page, status });
  return (
    <section className="academic-page student-leave-page">
      <PageHeading title="Leave requests" />
      <LeaveForm user={user} onSubmitted={() => { setPage(1); setStatus(""); }} />
      <section className="grid min-w-0 gap-4" aria-labelledby="student-leave-history">
        <header className="campus-leave-history-heading">
          <h2 id="student-leave-history" className="text-xl font-bold">My requests</h2>
          <LeaveStatusFilter status={status} onStatus={(value) => { setPage(1); setStatus(value); }} />
        </header>
        <LoadState busy={requests.isPending} error={requests.error} onRetry={() => void requests.refetch()} label="leave requests" />
        {requests.data && (
          <>
            {requests.data.items.length === 0 && <EmptyState icon={ClipboardList}>No leave requests match this status.</EmptyState>}
            {requests.data.items.map((item) => <LeaveCard key={item.id} item={item} />)}
            <Pagination result={requests.data} onPage={setPage} label="leave requests" />
          </>
        )}
      </section>
    </section>
  );
}

export function SyllabusCard({ item, actions, student }: { item: CampusSyllabus; actions?: ReactNode; student?: boolean }) {
  return (
    <article className="academic-card campus-syllabus-card">
      <header className="academic-card-heading">
        {student && <span className="portal-icon-tile"><BookOpen aria-hidden="true" /></span>}
        <div className="min-w-0">
          <h2>{item.title}</h2>
          <p>{[item.course, item.subjectCode, item.subjectName].filter(Boolean).join(" · ")}</p>
        </div>
        {actions}
      </header>
      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{item.body}</p>
    </article>
  );
}

export function CampusSyllabusPage({ user }: PortalPageProps) {
  const [page, setPage] = useState(1);
  const syllabus = useCommunicationQuery<AcademicPage<CampusSyllabus>>(user, "syllabus", { page });
  return (
    <section className="academic-page">
      <PageHeading title="Syllabus" description="Syllabus entries for your course." />
      <LoadState busy={syllabus.isPending} error={syllabus.error} onRetry={() => void syllabus.refetch()} label="syllabus" />
      {syllabus.data && (
        <>
          {syllabus.data.items.length === 0 && <EmptyState icon={BookOpen}>No syllabus entries are available for your course.</EmptyState>}
          {syllabus.data.items.map((item) => <SyllabusCard key={item.id} item={item} student />)}
          <Pagination result={syllabus.data} onPage={setPage} label="syllabus" />
        </>
      )}
    </section>
  );
}
