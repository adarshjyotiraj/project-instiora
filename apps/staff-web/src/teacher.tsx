import { Button, ErrorNotice, errorMessage, InputField, StatusNotice, usePendingLearning } from "@instiora/portal-ui";
import type { PortalPageProps } from "@instiora/portal-ui";
import { useCommunicationQuery } from "@instiora/portal-ui/communication";
import { academicDateSchema, attendanceStatuses, attendanceWriteSchema, extraSlotSchema, markWriteSchema } from "@instiora/shared";
import type {
  AcademicMark, AcademicPage, AcademicRosterStudent, AcademicSlot, AcademicTeacherClass, AcademicTeacherDashboard, AttendanceStatus, CampusLeaveRequest,
} from "@instiora/shared";
import type { ColumnDef } from "@tanstack/react-table";
import { ArrowRight, CalendarPlus } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { linkButtonClass, PageHeader } from "./staff-layout";
import {
  AcademicForm, dateLabel, localDate, Metric, pageLimit, panelClass, QueryContent, retirementLabel, SelectField, startLabel,
  TablePage, useAcademicQuery, useAcademicWrite, useCatalog, weekdays,
} from "./staff-ui";

const statusLabels: Record<AttendanceStatus, string> = {
  Present: "Present",
  Absent: "Absent",
  NotMarked: "Not marked",
  NoLecture: "No lecture",
};

function className(slot: AcademicSlot) {
  return [slot.subjectCode, slot.subjectName, slot.batchName, slot.termName].filter(Boolean).join(" · ");
}

function classDate(slot: AcademicSlot) {
  return slot.extraDate ? dateLabel(slot.extraDate) : weekdays[slot.weekday - 1];
}

function classDateBounds(slot: AcademicSlot) {
  const first = slot.activeFrom ?? slot.termStartsOn;
  let last = slot.termEndsOn;
  if (slot.inactiveFrom) {
    const date = new Date(`${slot.inactiveFrom}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - 1);
    const beforeRetirement = date.toISOString().slice(0, 10);
    if (!last || beforeRetirement < last) last = beforeRetirement;
  }
  return { first, last };
}

function inClassDateBounds(date: string, { first, last }: ReturnType<typeof classDateBounds>) {
  return (!first || date >= first) && (!last || date <= last);
}

function classDateError(slot: AcademicSlot, date: string) {
  if (slot.activeFrom && date < slot.activeFrom) return `Choose a date on or after ${dateLabel(slot.activeFrom)}.`;
  if (slot.inactiveFrom && date >= slot.inactiveFrom) return `Choose a date before ${dateLabel(slot.inactiveFrom)}.`;
  return "Choose a date within the academic term.";
}

function classUrl(page: "attendance" | "marks", slot: AcademicSlot, date?: string) {
  const search = new URLSearchParams({ slot: slot.id });
  const selectedDate = date ?? slot.extraDate;
  if (selectedDate) search.set("date", selectedDate);
  return `/${page}?${search}`;
}

function AttendanceLink({ slot, date }: { slot: AcademicSlot; date?: string }) {
  return <Link className={linkButtonClass} to={classUrl("attendance", slot, date)} aria-label={`Attendance for ${className(slot)}`}>Attendance</Link>;
}

export function TeacherOverview({ user }: PortalPageProps) {
  const [page, setPage] = useState(1);
  const dashboard = useAcademicQuery<AcademicTeacherDashboard>(user, "teacher/dashboard", { page, limit: pageLimit });
  const leave = useCommunicationQuery<AcademicPage<CampusLeaveRequest>>(user, "leaves", { status: "pending", limit: 3 });
  const submissions = usePendingLearning(user);
  return (
    <div className="grid gap-6">
      <PageHeader title="Overview">Welcome, {user.displayName}. Review your classes and attendance for today.</PageHeader>
      <QueryContent query={dashboard} loading="Loading your classes…" error="Your dashboard could not be loaded.">
        {({ today, classes, pendingClasses }) => {
          const columns: ColumnDef<AcademicTeacherClass>[] = [
            { header: "Class", cell: ({ row }) => <ClassSummary slot={row.original} /> },
            { header: "Time", cell: ({ row }) => `${row.original.startTime}–${row.original.endTime}` },
            { accessorKey: "studentCount", header: "Students" },
            { accessorKey: "unmarkedCount", header: "Unmarked" },
            { id: "action", header: "Action", cell: ({ row }) => <AttendanceLink slot={row.original} date={today} /> },
          ];
          return (
            <>
              <dl className="grid gap-3 sm:grid-cols-2">
                <Metric label="Classes today" value={classes.total} />
                <Metric label="Attendance pending" value={pendingClasses} detail="Classes with unmarked attendance" />
              </dl>
              <section className={`${panelClass} grid gap-4`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-semibold tracking-tight">Today’s classes</h2>
                    <p className="text-sm text-muted-foreground">{dateLabel(today)}</p>
                  </div>
                  <Link to="/classes" className={`${linkButtonClass} gap-2`}>Assigned classes <ArrowRight size={16} aria-hidden="true" /></Link>
                </div>
                <TablePage data={classes} columns={columns} label="Today’s classes" empty="You have no scheduled classes today." onPage={setPage} />
              </section>
            </>
          );
        }}
      </QueryContent>
      <section className={`${panelClass} grid gap-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-semibold">Pending submissions</h2>
          <Link className={linkButtonClass} to="/learning?view=pending">Review submissions</Link>
        </div>
        <QueryContent query={submissions} loading="Loading pending submissions…" error="Pending submissions could not be loaded.">
          {({ total }) => <p>{total ? `${total} ${total === 1 ? "submission" : "submissions"} awaiting a grade.` : "No submissions are awaiting a grade."}</p>}
        </QueryContent>
      </section>
      <section className={`${panelClass} grid gap-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-semibold">Pending leave requests</h2>
          <Link className={linkButtonClass} to="/leave">Review leave</Link>
        </div>
        <QueryContent query={leave} loading="Loading pending leave…" error="Pending leave could not be loaded.">
          {({ total }) => <p>{total ? `${total} ${total === 1 ? "request" : "requests"} awaiting review.` : "No leave requests are awaiting review."}</p>}
        </QueryContent>
      </section>
    </div>
  );
}

function ClassSummary({ slot }: { slot: AcademicSlot }) {
  return (
    <div className="min-w-40">
      <p className="font-semibold">{slot.subjectName}</p>
      <p className="text-xs text-muted-foreground">{slot.subjectCode} · {slot.batchName}</p>
      {slot.termName && <p className="text-xs text-muted-foreground">{slot.termName}</p>}
      {slot.activeFrom && <p className="text-xs text-muted-foreground">{startLabel(slot.activeFrom)}</p>}
      {slot.inactiveFrom && <p className="text-xs text-muted-foreground">{retirementLabel(slot.inactiveFrom)}</p>}
    </div>
  );
}

export function TeacherClasses({ user }: PortalPageProps) {
  const [page, setPage] = useState(1);
  const [extra, setExtra] = useState<AcademicSlot>();
  const classes = useAcademicQuery<AcademicPage<AcademicSlot>>(user, "slots", { page, limit: pageLimit });
  const today = localDate();
  const extraBounds = extra ? classDateBounds(extra) : { first: undefined, last: undefined };
  const { first: firstExtraDate, last: lastExtraDate } = extraBounds;
  const nextExtraDate = firstExtraDate && today < firstExtraDate ? firstExtraDate : today;
  const extraDate = lastExtraDate && nextExtraDate > lastExtraDate ? "" : nextExtraDate;
  const hasNoExtraDates = Boolean(firstExtraDate && lastExtraDate && firstExtraDate > lastExtraDate);
  const columns: ColumnDef<AcademicSlot>[] = [
    { header: "Class", cell: ({ row }) => <ClassSummary slot={row.original} /> },
    { header: "Day", cell: ({ row }) => <><span>{classDate(row.original)}</span>{row.original.extraDate && <p className="text-xs text-muted-foreground">Extra class</p>}</> },
    { header: "Time", cell: ({ row }) => `${row.original.startTime}–${row.original.endTime}` },
    { header: "Room", cell: ({ row }) => row.original.room || "—" },
    { id: "actions", header: "Actions", cell: ({ row }) => (
      <div className="flex flex-wrap gap-2">
        <AttendanceLink slot={row.original} />
        <Link className={linkButtonClass} to={classUrl("marks", row.original)}>Marks</Link>
        {!row.original.extraDate && <Button className="gap-2" variant="outline" onClick={() => setExtra(row.original)}><CalendarPlus size={16} aria-hidden="true" />Extra class</Button>}
      </div>
    ) },
  ];
  return (
    <div className="grid gap-5">
      <PageHeader title="Assigned classes">Open a class to record attendance, enter marks, or schedule an extra class.</PageHeader>
      {extra && (
        <section className={`${panelClass} grid gap-4`} aria-label="Schedule an extra class">
          <div>
            <h2 className="text-xl font-semibold">Schedule an extra class</h2>
            <p className="text-sm text-muted-foreground">{className(extra)}</p>
          </div>
          <AcademicForm
            key={extra.id} user={user} path={`slots/${extra.id}/extra`} method="POST"
            schema={extraSlotSchema.superRefine(({ date }, context) => {
              if (!inClassDateBounds(date, extraBounds)) {
                context.addIssue({ code: "custom", path: ["date"], message: classDateError(extra, date) });
              }
            })}
            fields={[
              { name: "date", label: "Date", type: "date", min: firstExtraDate, max: lastExtraDate },
              { name: "startTime", label: "Start time", type: "time" },
              { name: "endTime", label: "End time", type: "time" },
            ]}
            defaults={{ date: extraDate, startTime: extra.startTime, endTime: extra.endTime }}
            submitLabel="Schedule extra class" successLabel="Extra class scheduled." submitDisabled={hasNoExtraDates} onCancel={() => setExtra(undefined)}
          >
            {hasNoExtraDates && <StatusNotice>This class has no active dates.</StatusNotice>}
          </AcademicForm>
        </section>
      )}
      <QueryContent query={classes} loading="Loading assigned classes…" error="Assigned classes could not be loaded.">
        {(data) => <TablePage data={data} columns={columns} label="Assigned classes" empty="You have no assigned classes." onPage={setPage} />}
      </QueryContent>
    </div>
  );
}

function useClassSelection(user: PortalPageProps["user"]) {
  const [search, setSearch] = useSearchParams();
  const slots = useCatalog<AcademicSlot>(user, "slots");
  const slot = slots.data?.find(({ id }) => id === search.get("slot"));
  function selectSlot(id: string) {
    const next = new URLSearchParams(search);
    next.delete("date");
    if (id) next.set("slot", id);
    else next.delete("slot");
    setSearch(next);
  }
  return { slots, slot, selectSlot, date: search.get("date") };
}

function ClassSelect({ slots, slot, onChange }: {
  slots: AcademicSlot[];
  slot: AcademicSlot | undefined;
  onChange: (slotId: string) => void;
}) {
  if (slots.length === 0) return <StatusNotice>You have no assigned classes.</StatusNotice>;
  return (
    <SelectField
      label="Class"
      options={slots.map((item) => ({
        value: item.id,
        label: [className(item), `${classDate(item)}, ${item.startTime}${item.extraDate ? " (extra)" : ""}`,
          item.activeFrom && startLabel(item.activeFrom),
          item.inactiveFrom && retirementLabel(item.inactiveFrom)].filter(Boolean).join(" · "),
      }))}
      value={slot?.id ?? ""}
      placeholder="Select a class"
      onChange={({ target }) => onChange(target.value)}
    />
  );
}

function defaultAttendanceDate(slot: AcademicSlot, requestedDate: string | null) {
  if (slot.extraDate) return slot.extraDate;
  if (requestedDate && academicDateSchema.safeParse(requestedDate).success) return requestedDate;
  const today = localDate();
  const { first: from, last } = classDateBounds(slot);
  const through = last && last < today ? last : today;
  const recent = new Date(`${through}T00:00:00Z`);
  recent.setUTCDate(recent.getUTCDate() - (recent.getUTCDay() + 7 - slot.weekday) % 7);
  const recentDate = recent.toISOString().slice(0, 10);
  if (!from || recentDate >= from) return recentDate;

  const first = new Date(`${from}T00:00:00Z`);
  first.setUTCDate(first.getUTCDate() + (slot.weekday + 7 - first.getUTCDay()) % 7);
  const firstDate = first.toISOString().slice(0, 10);
  return last && firstDate > last ? "" : firstDate;
}

export function TeacherAttendance({ user }: PortalPageProps) {
  const { slots, slot, selectSlot, date } = useClassSelection(user);
  return (
    <div className="grid gap-5">
      <PageHeader title="Attendance">Select an assigned class and date, then record each student’s attendance.</PageHeader>
      <QueryContent query={slots} loading="Loading classes…" error="Assigned classes could not be loaded.">
        {(data) => <ClassSelect slots={data} slot={slot} onChange={selectSlot} />}
      </QueryContent>
      {slot && <AttendanceClass key={`${slot.id}:${date}`} user={user} slot={slot} initialDate={defaultAttendanceDate(slot, date)} />}
    </div>
  );
}

function AttendanceClass({ user, slot, initialDate }: { user: PortalPageProps["user"]; slot: AcademicSlot; initialDate: string }) {
  const [date, setDate] = useState(initialDate);
  const validDate = academicDateSchema.safeParse(date).success;
  const weekday = validDate ? new Date(`${date}T00:00:00Z`).getUTCDay() || 7 : 0;
  const bounds = classDateBounds(slot);
  const withinBounds = inClassDateBounds(date, bounds);
  const dateMatches = validDate && withinBounds && (slot.extraDate ? date === slot.extraDate : weekday === slot.weekday);
  let dateHint = "Choose a class date to load the attendance register.";
  if (!initialDate && !date) dateHint = "This class has no scheduled dates during its active period.";
  else if (validDate && !withinBounds) dateHint = classDateError(slot, date);
  else if (validDate && !dateMatches) dateHint = `This class meets on ${weekdays[slot.weekday - 1]}. Choose a matching date.`;
  return (
    <section className={`${panelClass} grid gap-4`} aria-label="Attendance register">
      <div className="max-w-xs">
        <InputField label="Class date" type="date" min={slot.extraDate ?? bounds.first} max={slot.extraDate ?? bounds.last} value={date}
          readOnly={Boolean(slot.extraDate)} onChange={(event) => setDate(event.target.value)} />
      </div>
      {dateMatches
        ? <AttendanceRegister key={date} user={user} slot={slot} date={date} />
        : <StatusNotice>{dateHint}</StatusNotice>}
    </section>
  );
}

function AttendanceRegister({ user, slot, date }: { user: PortalPageProps["user"]; slot: AcademicSlot; date: string }) {
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState<Record<string, AttendanceStatus>>({});
  const path = `slots/${slot.id}/attendance`;
  const roster = useAcademicQuery<AcademicPage<AcademicRosterStudent>>(user, path, { date, page, limit: pageLimit });
  const write = useAcademicWrite(user, path, "PUT");
  const records = roster.data?.items.flatMap(({ studentId, status }) => {
    const next = draft[studentId];
    return next && next !== status ? [{ studentId, status: next }] : [];
  }) ?? [];
  const columns: ColumnDef<AcademicRosterStudent>[] = [
    { accessorKey: "displayName", header: "Student" },
    { header: "Roll number", cell: ({ row }) => row.original.rollNo || "—" },
    { header: "Status", cell: ({ row: { original: student } }) => (
      <SelectField
        label={`Attendance for ${student.displayName}`}
        options={attendanceStatuses.map((status) => ({ value: status, label: statusLabels[status] }))}
        value={draft[student.studentId] ?? student.status}
        disabled={write.isPending}
        onChange={(event) => {
          const next = event.target.value as AttendanceStatus;
          write.reset();
          setDraft((previous) => ({ ...previous, [student.studentId]: next }));
        }}
      />
    ) },
  ];

  function saveAttendance() {
    const result = attendanceWriteSchema.safeParse({ date, records });
    if (!result.success) return;
    write.mutate(result.data, {
      onSuccess: () => setDraft((previous) => {
        const next = { ...previous };
        for (const { studentId } of records) delete next[studentId];
        return next;
      }),
    });
  }

  return (
    <QueryContent query={roster} loading="Loading the class roster…" error="The class roster could not be loaded.">
      {(data) => (
        <>
          <TablePage data={data} columns={columns} label="Attendance register" empty="No students are enrolled in this class." onPage={setPage} />
          {write.isError && <ErrorNotice>{errorMessage(write.error, "Attendance could not be saved. Try again.")}</ErrorNotice>}
          {write.isSuccess && <StatusNotice>Attendance saved.</StatusNotice>}
          {data.items.length > 0 && (
            <Button className="w-fit" disabled={records.length === 0 || write.isPending} onClick={saveAttendance}>
              {write.isPending ? "Saving…" : "Save attendance"}
            </Button>
          )}
        </>
      )}
    </QueryContent>
  );
}

export function TeacherMarks({ user }: PortalPageProps) {
  const { slots, slot, selectSlot, date } = useClassSelection(user);
  return (
    <div className="grid gap-5">
      <PageHeader title="Marks">View and record assessment marks for your assigned classes.</PageHeader>
      <QueryContent query={slots} loading="Loading classes…" error="Assigned classes could not be loaded.">
        {(data) => <ClassSelect slots={data} slot={slot} onChange={selectSlot} />}
      </QueryContent>
      {slot && <MarksRegister key={`${slot.id}:${date}`} user={user} slot={slot} initialDate={defaultMarksDate(slot, date)} />}
    </div>
  );
}

function defaultMarksDate(slot: AcademicSlot, requestedDate: string | null) {
  const date = academicDateSchema.safeParse(requestedDate);
  if (date.success) return date.data;
  if (slot.extraDate) return slot.extraDate;
  const { first, last } = classDateBounds(slot);
  if (first && last && first > last) return "";
  const today = localDate();
  if (first && today < first) return first;
  return last && today > last ? last : today;
}

function MarksRegister({ user, slot, initialDate }: { user: PortalPageProps["user"]; slot: AcademicSlot; initialDate: string }) {
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<AcademicMark>();
  const path = `slots/${slot.id}/marks`;
  const marks = useAcademicQuery<AcademicPage<AcademicMark>>(user, path, { page, limit: pageLimit });
  const columns: ColumnDef<AcademicMark>[] = [
    { accessorKey: "studentName", header: "Student" },
    { accessorKey: "title", header: "Assessment" },
    { header: "Date", cell: ({ row }) => dateLabel(row.original.assessedOn) },
    { header: "Score", cell: ({ row }) => `${row.original.score} / ${row.original.maxScore}` },
    { id: "action", header: "Action", cell: ({ row }) => <Button variant="outline" onClick={() => setEditing(row.original)}>Edit mark</Button> },
  ];
  return (
    <>
      <section className={`${panelClass} grid gap-4`}>
        <h2 className="text-xl font-semibold">{editing ? "Edit mark" : "Record marks"}</h2>
        <MarkForm key={editing?.id ?? "new"} user={user} slot={slot} path={path} initialDate={initialDate}
          editing={editing} onCancel={editing ? () => setEditing(undefined) : undefined} />
      </section>
      <QueryContent query={marks} loading="Loading marks…" error="Marks could not be loaded.">
        {(data) => <TablePage data={data} columns={columns} label="Assessment marks" empty="No marks have been recorded for this class." onPage={setPage} />}
      </QueryContent>
    </>
  );
}

function MarkForm({ user, slot, path, initialDate, editing, onCancel }: {
  user: PortalPageProps["user"];
  slot: AcademicSlot;
  path: string;
  initialDate: string;
  editing?: AcademicMark;
  onCancel?: () => void;
}) {
  const [assessmentDate, setAssessmentDate] = useState(editing?.assessedOn ?? initialDate);
  const bounds = classDateBounds(slot);
  const validDate = academicDateSchema.safeParse(assessmentDate).success;
  const loadRoster = validDate && inClassDateBounds(assessmentDate, bounds);
  const roster = useCatalog<AcademicRosterStudent>(user, `slots/${slot.id}/roster`, { date: assessmentDate }, loadRoster);
  const students = roster.data ?? [];
  const hasEligibleStudents = editing ? students.some(({ studentId }) => studentId === editing.studentId) : students.length > 0;
  const canSave = loadRoster && roster.isSuccess && !roster.isFetching && hasEligibleStudents;
  const options = editing ? [{ value: editing.studentId, label: editing.studentName }] : students.map((student) => ({
    value: student.studentId,
    label: student.rollNo ? `${student.displayName} · ${student.rollNo}` : student.displayName,
  }));
  const hasNoActiveDates = bounds.first && bounds.last && bounds.first > bounds.last;
  const dateHint = hasNoActiveDates ? "This class has no active dates."
    : validDate ? classDateError(slot, assessmentDate) : "Choose an assessment date to load enrolled students.";

  return (
    <AcademicForm
      user={user} path={path} method="PUT" schema={markWriteSchema}
      fields={[
        { name: "assessedOn", label: "Assessment date", type: "date", readOnly: Boolean(editing), min: bounds.first, max: bounds.last,
          onChange: (date, resetField) => {
            if (date === assessmentDate) return;
            resetField("studentId");
            setAssessmentDate(date);
          } },
        { name: "studentId", label: "Student", readOnly: Boolean(editing) || !canSave, options },
        { name: "title", label: "Assessment title", readOnly: Boolean(editing) },
        { name: "score", label: "Score", type: "number", step: "0.01" },
        { name: "maxScore", label: "Maximum score", type: "number", step: "0.01" },
      ]}
      defaults={editing ? {
        studentId: editing.studentId, title: editing.title, assessedOn: editing.assessedOn, score: editing.score, maxScore: editing.maxScore,
      } : { assessedOn: initialDate, studentId: "" }}
      submitLabel="Save mark" successLabel="Mark saved." submitDisabled={!canSave} onCancel={onCancel}
    >
      {loadRoster ? (
        <QueryContent query={roster} loading="Loading enrolled students…" error="Enrolled students could not be loaded.">
          {() => !hasEligibleStudents && <StatusNotice>{editing ? "This student has no active enrollment on the assessment date."
            : "No students are enrolled on this assessment date."}</StatusNotice>}
        </QueryContent>
      ) : <StatusNotice>{dateHint}</StatusNotice>}
    </AcademicForm>
  );
}
