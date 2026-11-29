import { Button, ErrorNotice, errorMessage, InputField, StatusNotice } from "@instiora/portal-ui";
import type { PortalPageProps } from "@instiora/portal-ui";
import {
  academicEndSchema, accountSchema, batchSchema, enrollmentSchema, slotSchema, slotUpdateSchema, studentCreateSchema, studentUpdateSchema, subjectSchema, subjectTypes, termSchema,
} from "@instiora/shared";
import type {
  AcademicBatch, AcademicEnrollment, AcademicPage, AcademicProfile, AcademicSlot, AcademicSubject, AcademicTerm,
} from "@instiora/shared";
import type { ColumnDef } from "@tanstack/react-table";
import { Plus } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { PageHeader } from "./staff-layout";
import {
  AcademicForm, dateLabel, localDate, pageLimit, panelClass, QueryContent, retirementLabel, TablePage, useAcademicQuery, useAcademicWrite, useCatalog, weekdays,
} from "./staff-ui";
import type { AcademicField, Option } from "./staff-ui";

const sections = [
  { id: "terms", label: "Terms", Component: Terms },
  { id: "batches", label: "Batches", Component: Batches },
  { id: "subjects", label: "Subjects", Component: Subjects },
  { id: "students", label: "Students", Component: Students },
  { id: "teachers", label: "Teachers", Component: Teachers },
  { id: "enrollments", label: "Enrollments", Component: Enrollments },
  { id: "timetable", label: "Timetable", Component: Timetable },
] as const;

export default function AdminAcademics(props: PortalPageProps) {
  const [search] = useSearchParams();
  const section = sections.find(({ id }) => id === search.get("section")) ?? sections[0];
  const { Component } = section;
  return (
    <div className="grid gap-5">
      <PageHeader title="Academics">Manage academic records, accounts, enrollments, and the timetable.</PageHeader>
      <nav aria-label="Academic management" className="flex flex-wrap gap-1 rounded-xl border border-border bg-card p-1.5">
        {sections.map(({ id, label }) => (
          <Link
            key={id}
            to={`/academics?section=${id}`}
            aria-current={section.id === id ? "page" : undefined}
            className="rounded-md px-3 py-2.5 text-sm font-semibold text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-primary aria-[current=page]:text-primary-foreground"
          >
            {label}
          </Link>
        ))}
      </nav>
      <Component {...props} />
    </div>
  );
}

type ResourcePanel<T> = { action: "edit"; record: T | null } | { action: "status"; record: T };

function ResourceScreen<T extends { id: string }>({ user, path, title, singular, columns, editable, form, rowAction }: {
  user: PortalPageProps["user"];
  path: string;
  title: string;
  singular: string;
  columns: ColumnDef<T>[];
  editable?: boolean;
  form: (record: T | null, cancel: () => void) => ReactNode;
  rowAction?: {
    label: (record: T) => string | undefined;
    form: (record: T, cancel: () => void) => ReactNode;
  };
}) {
  const [page, setPage] = useState(1);
  const [panel, setPanel] = useState<ResourcePanel<T>>();
  const id = useId();
  const addButtonId = `${id}-add`;
  const panelHeadingId = `${id}-editor-title`;
  const openerId = useRef<string>(null);
  const panelHeading = useRef<HTMLHeadingElement>(null);
  const resources = useAcademicQuery<AcademicPage<T>>(user, path, { page, limit: pageLimit });

  useLayoutEffect(() => {
    if (panel) {
      panelHeading.current?.focus();
    } else if (openerId.current) {
      (document.getElementById(openerId.current) ?? document.getElementById(addButtonId))?.focus();
      openerId.current = null;
    }
  }, [addButtonId, panel]);

  function openPanel(next: ResourcePanel<T>, trigger: HTMLButtonElement) {
    openerId.current = trigger.id;
    setPanel(next);
  }

  const actionColumns: ColumnDef<T>[] = editable || rowAction ? [...columns, {
    id: "actions",
    header: "Actions",
    cell: ({ row: { original: record } }) => {
      const label = rowAction?.label(record);
      return (
        <div className="flex flex-wrap gap-2">
          {editable && <Button id={`${id}-edit-${record.id}`} variant="outline"
            onClick={(event) => openPanel({ action: "edit", record }, event.currentTarget)}>Edit {singular}</Button>}
          {label && <Button id={`${id}-status-${record.id}`} variant="outline"
            onClick={(event) => openPanel({ action: "status", record }, event.currentTarget)}>{label}</Button>}
        </div>
      );
    },
  }] : columns;
  const cancel = () => setPanel(undefined);
  return (
    <section className="grid min-w-0 gap-4" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
        <Button id={addButtonId} className="gap-2" disabled={panel?.record === null}
          onClick={(event) => openPanel({ action: "edit", record: null }, event.currentTarget)}>
          <Plus size={16} aria-hidden="true" />Add {singular}
        </Button>
      </div>
      {panel && (
        <section aria-labelledby={panelHeadingId} className={`${panelClass} grid gap-4`} key={`${panel.action}:${panel.record?.id ?? "new"}`}>
          <h3 id={panelHeadingId} ref={panelHeading} tabIndex={-1} className="text-lg font-semibold">
            {panel.action === "edit" ? `${panel.record ? "Edit" : "Add"} ${singular}` : rowAction?.label(panel.record)}
          </h3>
          {panel.action === "edit" ? form(panel.record, cancel) : rowAction?.form(panel.record, cancel)}
        </section>
      )}
      <QueryContent query={resources} loading={`Loading ${title.toLowerCase()}…`} error={`${title} could not be loaded.`}>
        {(data) => <TablePage data={data} columns={actionColumns} label={title} empty={`No ${title.toLowerCase()} have been added.`} onPage={setPage} />}
      </QueryContent>
    </section>
  );
}

const termColumns: ColumnDef<AcademicTerm>[] = [
  { accessorKey: "name", header: "Term" },
  { header: "Start date", cell: ({ row }) => dateLabel(row.original.startsOn) },
  { header: "End date", cell: ({ row }) => dateLabel(row.original.endsOn) },
];

function Terms({ user }: PortalPageProps) {
  return (
    <ResourceScreen
      user={user} path="terms" title="Terms" singular="term" columns={termColumns} editable
      form={(term, cancel) => (
        <AcademicForm
          user={user} path={term ? `terms/${term.id}` : "terms"} method={term ? "PATCH" : "POST"} schema={termSchema}
          fields={[
            { name: "name", label: "Term name" },
            { name: "startsOn", label: "Start date", type: "date" },
            { name: "endsOn", label: "End date", type: "date" },
          ]}
          defaults={term ? { name: term.name, startsOn: term.startsOn, endsOn: term.endsOn } : undefined}
          submitLabel="Save term" successLabel="Term saved." onCancel={cancel}
        />
      )}
    />
  );
}

const batchColumns: ColumnDef<AcademicBatch>[] = [
  { accessorKey: "course", header: "Course" },
  { accessorKey: "year", header: "Year" },
  { accessorKey: "semester", header: "Semester" },
  { accessorKey: "section", header: "Section" },
];

function Batches({ user }: PortalPageProps) {
  return (
    <ResourceScreen
      user={user} path="batches" title="Batches" singular="batch" columns={batchColumns} editable
      form={(batch, cancel) => (
        <AcademicForm
          user={user} path={batch ? `batches/${batch.id}` : "batches"} method={batch ? "PATCH" : "POST"} schema={batchSchema}
          fields={[
            { name: "course", label: "Course" },
            { name: "year", label: "Year", type: "number" },
            { name: "semester", label: "Semester", type: "number" },
            { name: "section", label: "Section" },
          ]}
          defaults={batch ? { course: batch.course, year: batch.year, semester: batch.semester, section: batch.section } : undefined}
          submitLabel="Save batch" successLabel="Batch saved." onCancel={cancel}
        />
      )}
    />
  );
}

const subjectTypeLabel = (type: string) => type.charAt(0).toUpperCase() + type.slice(1);
const subjectColumns: ColumnDef<AcademicSubject>[] = [
  { accessorKey: "code", header: "Code" },
  { accessorKey: "name", header: "Subject" },
  { header: "Type", cell: ({ row }) => subjectTypeLabel(row.original.type) },
];

function Subjects({ user }: PortalPageProps) {
  return (
    <ResourceScreen
      user={user} path="subjects" title="Subjects" singular="subject" columns={subjectColumns} editable
      form={(subject, cancel) => (
        <AcademicForm
          user={user} path={subject ? `subjects/${subject.id}` : "subjects"} method={subject ? "PATCH" : "POST"} schema={subjectSchema}
          fields={[
            { name: "name", label: "Subject name" },
            { name: "code", label: "Subject code" },
            { name: "type", label: "Subject type", options: subjectTypes.map((type) => ({ value: type, label: subjectTypeLabel(type) })) },
          ]}
          defaults={subject ? { name: subject.name, code: subject.code, type: subject.type } : undefined}
          submitLabel="Save subject" successLabel="Subject saved." onCancel={cancel}
        />
      )}
    />
  );
}

const displayNameField: AcademicField = { name: "displayName", label: "Full name" };
const emailField: AcademicField = { name: "email", label: "Email", type: "email", optional: true };
const accountFields: AcademicField[] = [
  displayNameField,
  { name: "username", label: "Username" },
  emailField,
  { name: "password", label: "Temporary password", type: "password" },
];

const teacherColumns: ColumnDef<AcademicProfile>[] = [
  { accessorKey: "displayName", header: "Name" },
  { accessorKey: "username", header: "Username" },
  { header: "Email", cell: ({ row }) => row.original.email || "—" },
];
const studentColumns: ColumnDef<AcademicProfile>[] = [
  ...teacherColumns,
  { header: "Batch", cell: ({ row }) => row.original.batchName || "—" },
  { header: "Roll number", cell: ({ row }) => row.original.rollNo || "—" },
];

function accountOptions(profiles: AcademicProfile[]) {
  return profiles.map(({ id, displayName, username }) => ({ value: id, label: `${displayName} · ${username}` }));
}

function nameOptions(records: { id: string; name: string }[]): Option[] {
  return records.map(({ id, name }) => ({ value: id, label: name }));
}

function Teachers({ user }: PortalPageProps) {
  return (
    <ResourceScreen user={user} path="teachers" title="Teachers" singular="teacher" columns={teacherColumns}
      form={(_, cancel) => (
        <AcademicForm
          user={user} path="teachers" method="POST" schema={accountSchema} fields={accountFields}
          submitLabel="Create teacher account" successLabel="Teacher account created." onCancel={cancel}
        />
      )}
    />
  );
}

const studentDetailsFields = [
  { name: "admissionNo", label: "Admission number" },
  { name: "rollNo", label: "Roll number" },
  { name: "enrollmentId", label: "Enrollment ID" },
  { name: "dob", label: "Date of birth", type: "date" },
  { name: "mobile", label: "Mobile phone", type: "tel" },
  { name: "address", label: "Address" },
  { name: "fatherName", label: "Father’s name" },
  { name: "motherName", label: "Mother’s name" },
  { name: "guardianName", label: "Guardian’s name" },
  { name: "guardianMobile", label: "Guardian mobile phone", type: "tel" },
] as const;

function StudentForm({ user, student, cancel }: { user: PortalPageProps["user"]; student: AcademicProfile | null; cancel: () => void }) {
  const batches = useCatalog<AcademicBatch>(user, "batches");
  const optionalDetails = { optional: true, emptyAsNull: Boolean(student) };
  const fields: AcademicField[] = [
    ...(student ? [displayNameField, { ...emailField, ...optionalDetails }] : accountFields),
    { name: "batchId", label: "Batch", options: nameOptions(batches.data ?? []), ...optionalDetails },
    ...studentDetailsFields.map((field) => ({ ...field, ...optionalDetails })),
  ];
  const initial = student ? {
    displayName: student.displayName,
    email: student.email,
    batchId: student.batchId,
    ...Object.fromEntries(studentDetailsFields.map(({ name }) => [name, student[name]])),
  } : undefined;
  return (
    <QueryContent query={batches} loading="Loading batches…" error="Batches could not be loaded.">
      {() => (
        <AcademicForm
          user={user} path={student ? `students/${student.id}` : "students"} method={student ? "PATCH" : "POST"}
          schema={student ? studentUpdateSchema : studentCreateSchema} fields={fields} defaults={initial}
          submitLabel={student ? "Save student profile" : "Create student account"}
          successLabel={student ? "Student profile saved." : "Student account created."} onCancel={cancel}
        />
      )}
    </QueryContent>
  );
}

function Students({ user }: PortalPageProps) {
  return (
    <ResourceScreen user={user} path="students" title="Students" singular="student" columns={studentColumns} editable
      form={(student, cancel) => <StudentForm user={user} student={student} cancel={cancel} />}
    />
  );
}

const enrollmentColumns: ColumnDef<AcademicEnrollment>[] = [
  { accessorKey: "studentName", header: "Student" },
  { accessorKey: "termName", header: "Term" },
  { accessorKey: "batchName", header: "Batch" },
  { accessorKey: "subjectName", header: "Subject" },
  { header: "Start date", cell: ({ row }) => row.original.activeFrom ? dateLabel(row.original.activeFrom) : "Term start" },
  { header: "Status", cell: ({ row: { original: enrollment } }) => {
    if (enrollment.inactiveFrom) return `Inactive from ${dateLabel(enrollment.inactiveFrom)}`;
    return enrollment.activeFrom && enrollment.activeFrom > localDate() ? "Scheduled" : "Active";
  } },
];

function InactiveDateForm({ user, path, details, label, activeFrom, inactiveFrom, startsOn, endsOn, cancel }: {
  user: PortalPageProps["user"];
  path: string;
  details: string;
  label: string;
  activeFrom?: string;
  inactiveFrom?: string;
  startsOn?: string;
  endsOn?: string;
  cancel: () => void;
}) {
  const [savedDate, setSavedDate] = useState(inactiveFrom ?? null);
  const [date, setDate] = useState(inactiveFrom ?? "");
  const [dateError, setDateError] = useState<string>();
  const write = useAcademicWrite<{ inactiveFrom: string | null }>(user, path, "PATCH");

  function save(value: string | null) {
    write.reset();
    setDateError(undefined);
    const parsed = academicEndSchema.safeParse({ inactiveFrom: value });
    if (!parsed.success) {
      setDateError(parsed.error.issues[0]?.message);
      return;
    }
    if (value && ((startsOn && value < startsOn) || (endsOn && value > endsOn))) {
      setDateError("Choose a date within the academic term.");
      return;
    }
    if (value && activeFrom && value < activeFrom) {
      setDateError(`Choose a date on or after ${dateLabel(activeFrom)}.`);
      return;
    }
    write.mutate(parsed.data, {
      onSuccess: () => { setSavedDate(value); setDate(value ?? ""); },
    });
  }

  return (
    <form className="grid gap-4" noValidate onSubmit={(event) => { event.preventDefault(); save(date); }}>
      <div>
        <p className="text-sm font-medium">{details}</p>
        <p className="mt-1 text-sm text-muted-foreground">Choose the first day this {label} should be inactive.</p>
      </div>
      <div className="max-w-xs">
        <InputField label="First inactive day" type="date" min={activeFrom ?? startsOn} max={endsOn} value={date} error={dateError} required
          disabled={write.isPending} onChange={(event) => { setDate(event.target.value); setDateError(undefined); write.reset(); }} />
      </div>
      {write.isError && <ErrorNotice>{errorMessage(write.error, "Changes could not be saved. Try again.")}</ErrorNotice>}
      {write.isSuccess && <StatusNotice>{savedDate ? "Effective date saved." : "Record restored."}</StatusNotice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={write.isPending}>{write.isPending ? "Saving…" : "Save effective date"}</Button>
        {savedDate && <Button variant="outline" disabled={write.isPending} onClick={() => save(null)}>Restore {label}</Button>}
        <Button variant="outline" disabled={write.isPending} onClick={cancel}>{write.isSuccess ? "Close" : "Cancel"}</Button>
      </div>
    </form>
  );
}

function EnrollmentEndForm({ user, enrollment, cancel }: {
  user: PortalPageProps["user"];
  enrollment: AcademicEnrollment;
  cancel: () => void;
}) {
  const terms = useCatalog<AcademicTerm>(user, "terms");
  const term = terms.data?.find(({ id }) => id === enrollment.termId);
  return (
    <>
      <QueryContent query={terms} loading="Loading terms…" error="Terms could not be loaded.">
        {() => <InactiveDateForm user={user} path={`enrollments/${enrollment.id}/end`} label="enrollment"
          details={`${enrollment.studentName} · ${enrollment.subjectName} · ${enrollment.batchName} · ${enrollment.termName}`}
          activeFrom={enrollment.activeFrom} inactiveFrom={enrollment.inactiveFrom} startsOn={term?.startsOn} endsOn={term?.endsOn} cancel={cancel} />}
      </QueryContent>
      {!terms.data && <Button className="w-fit" variant="outline" onClick={cancel}>Cancel</Button>}
    </>
  );
}

function AssignmentForm({ user, slot, enrollment, cancel }: {
  user: PortalPageProps["user"];
  slot?: AcademicSlot | null;
  enrollment?: boolean;
  cancel: () => void;
}) {
  const terms = useCatalog<AcademicTerm>(user, "terms");
  const batches = useCatalog<AcademicBatch>(user, "batches");
  const subjects = useCatalog<AcademicSubject>(user, "subjects");
  const profiles = useCatalog<AcademicProfile>(user, enrollment ? "students" : "teachers");
  const actor = enrollment ? "Student" : "Teacher";
  const acceptsStartDate = !slot?.extraDate;
  const fields: AcademicField[] = [
    { name: "termId", label: "Term", options: nameOptions(terms.data ?? []) },
    { name: "batchId", label: "Batch", options: nameOptions(batches.data ?? []) },
    { name: "subjectId", label: "Subject", options: (subjects.data ?? []).map(({ id, name, code }) => ({ value: id, label: `${code} · ${name}` })) },
    { name: enrollment ? "studentId" : "teacherId", label: actor, options: accountOptions(profiles.data ?? []) },
  ];
  if (!enrollment) fields.push(
    { name: "weekday", label: "Day of week", numeric: true, readOnly: Boolean(slot?.extraDate), options: weekdays.map((label, index) => ({ value: index + 1, label })) },
    { name: "startTime", label: "Start time", type: "time" },
    { name: "endTime", label: "End time", type: "time" },
    { name: "room", label: "Room", optional: true },
  );
  if (acceptsStartDate) fields.push({ name: "activeFrom", label: "Start date", type: "date", optional: true, emptyAsNull: Boolean(slot) });
  const catalogs = [
    { query: terms, label: "terms" },
    { query: batches, label: "batches" },
    { query: subjects, label: "subjects" },
    { query: profiles, label: enrollment ? "students" : "teachers" },
  ];
  const unavailable = catalogs.filter(({ query }) => query.isSuccess && query.data.length === 0).map(({ label }) => label);
  const waiting = catalogs.filter(({ query }) => query.isPending || query.isError);
  if (waiting.length || unavailable.length) {
    return (
      <>
        {waiting.map(({ query, label }) => (
          <QueryContent query={query as ReturnType<typeof useCatalog<unknown>>} key={label} loading={`Loading ${label}…`} error={`${label[0]?.toUpperCase()}${label.slice(1)} could not be loaded.`}>
            {() => null}
          </QueryContent>
        ))}
        {unavailable.length > 0 && <StatusNotice>Add ${unavailable.join(", ")} before using this form.</StatusNotice>}
        <Button className="w-fit" variant="outline" onClick={cancel}>Cancel</Button>
      </>
    );
  }
  return (
    <AcademicForm
      user={user} path={enrollment ? "enrollments" : slot ? `slots/${slot.id}` : "slots"}
      method={slot ? "PATCH" : "POST"} schema={enrollment ? enrollmentSchema : slot ? slotUpdateSchema : slotSchema}
      fields={fields}
      defaults={slot ? {
        termId: slot.termId, batchId: slot.batchId, subjectId: slot.subjectId, teacherId: slot.teacherId,
        weekday: slot.weekday, startTime: slot.startTime, endTime: slot.endTime, room: slot.room, activeFrom: slot.activeFrom,
      } : undefined}
      submitLabel={enrollment ? "Save enrollment" : "Save timetable slot"}
      successLabel={enrollment ? "Student enrolled." : "Timetable slot saved."}
      onCancel={cancel}
    >
      {acceptsStartDate && <p className="text-sm text-muted-foreground">Leave the start date blank to use the first day of the term.</p>}
    </AcademicForm>
  );
}

function Enrollments({ user }: PortalPageProps) {
  return (
    <ResourceScreen user={user} path="enrollments" title="Enrollments" singular="enrollment" columns={enrollmentColumns}
      form={(_, cancel) => <AssignmentForm user={user} enrollment cancel={cancel} />}
      rowAction={{
        label: (enrollment) => enrollment.inactiveFrom ? "Change end date" : "End enrollment",
        form: (enrollment, cancel) => <EnrollmentEndForm user={user} enrollment={enrollment} cancel={cancel} />,
      }}
    />
  );
}

const slotColumns: ColumnDef<AcademicSlot>[] = [
  { header: "Subject", cell: ({ row }) => `${row.original.subjectCode} · ${row.original.subjectName}` },
  { accessorKey: "batchName", header: "Batch" },
  { accessorKey: "teacherName", header: "Teacher" },
  { header: "Term", cell: ({ row }) => row.original.termName || "—" },
  { header: "Day", cell: ({ row }) => row.original.extraDate ? `${dateLabel(row.original.extraDate)} (extra)` : weekdays[row.original.weekday - 1] },
  { header: "Time", cell: ({ row }) => `${row.original.startTime}–${row.original.endTime}` },
  { header: "Room", cell: ({ row }) => row.original.room || "—" },
  { header: "Start date", cell: ({ row: { original: slot } }) => {
    if (slot.extraDate) return "—";
    return slot.activeFrom ? dateLabel(slot.activeFrom) : "Term start";
  } },
  { header: "Status", cell: ({ row: { original: slot } }) => {
    if (slot.extraDate) return "—";
    if (slot.inactiveFrom) return retirementLabel(slot.inactiveFrom);
    return slot.activeFrom && slot.activeFrom > localDate() ? "Scheduled" : "Active";
  } },
];

function Timetable({ user }: PortalPageProps) {
  return (
    <ResourceScreen user={user} path="slots" title="Timetable" singular="timetable slot" columns={slotColumns}
      editable
      form={(slot, cancel) => <AssignmentForm user={user} slot={slot} cancel={cancel} />}
      rowAction={{
        label: (slot) => slot.extraDate ? undefined : slot.inactiveFrom ? "Change retirement date" : "Retire timetable slot",
        form: (slot, cancel) => <InactiveDateForm user={user} path={`slots/${slot.id}/retirement`} label="timetable slot"
          details={[slot.subjectName, slot.batchName, slot.termName, weekdays[slot.weekday - 1], slot.startTime].filter(Boolean).join(" · ")}
          activeFrom={slot.activeFrom} inactiveFrom={slot.inactiveFrom} startsOn={slot.termStartsOn} endsOn={slot.termEndsOn} cancel={cancel} />,
      }}
    />
  );
}
