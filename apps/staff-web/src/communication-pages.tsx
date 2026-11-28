import { Button, ErrorNotice, errorMessage, InputField, StatusNotice, type PortalPageProps } from "@instiora/portal-ui";
import {
  CampusCalendarPage, campusLabels, CampusNoticesPage, CampusSelect, CampusTextArea, LeaveCard, LeaveStatusFilter,
  LoadState, PageHeading, Pagination, PublicationCard, publicationKinds, SyllabusCard, useCommunicationQuery, useCommunicationWrite,
} from "@instiora/portal-ui/communication";
import {
  campusAudiences, campusLeaveReviewSchema, campusPublicationWriteSchema, campusSyllabusUpdateSchema, campusSyllabusWriteSchema,
} from "@instiora/shared";
import type {
  AcademicBatch, AcademicPage, AcademicSubject, AuthUser, CampusLeaveRequest, CampusLeaveReview, CampusLeaveStatus,
  CampusPublication, CampusPublicationWrite, CampusSyllabus, CampusSyllabusWrite,
} from "@instiora/shared";
import { useState } from "react";

type Section = keyof typeof publicationKinds;

function PublicationEditor({ user, section, draft, onCancel, onSaved }: {
  user: AuthUser;
  section: Section;
  draft?: CampusPublication;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [kind, setKind] = useState<CampusPublicationWrite["kind"]>(draft?.kind ?? (section === "calendar" ? "event" : "circular"));
  const [validation, setValidation] = useState("");
  const write = useCommunicationWrite<CampusPublicationWrite>(
    user, draft ? `publications/${draft.id}` : "publications", draft ? "PATCH" : "POST", onSaved,
  );
  const hasDates = kind === "event" || kind === "holiday" || kind === "exam";
  return (
    <form className="academic-card" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const values = campusPublicationWriteSchema.safeParse({
        kind, title: form.get("title"), body: form.get("body"), audience: form.get("audience"),
        ...(hasDates && { startsOn: form.get("startsOn"), endsOn: form.get("endsOn") }),
      });
      if (!values.success) { setValidation(values.error.issues[0]?.message ?? "Check the draft details."); return; }
      setValidation("");
      write.mutate(values.data);
    }}>
      <h2>{draft ? "Edit draft" : "New draft"}</h2>
      <fieldset className="grid min-w-0 gap-4 sm:grid-cols-2" disabled={write.isPending}>
        <CampusSelect label="Category" value={kind} onChange={(event) => {
          const next = publicationKinds[section].find((value) => value === event.target.value);
          if (next) setKind(next);
        }}>
          {publicationKinds[section].map((value) => <option key={value} value={value}>{campusLabels[value]}</option>)}
        </CampusSelect>
        <CampusSelect label="Audience" name="audience" defaultValue={draft?.audience ?? "all"}>
          {campusAudiences.map((value) => <option key={value} value={value}>{campusLabels[value]}</option>)}
        </CampusSelect>
        {hasDates && (
          <>
            <InputField label="Start date" name="startsOn" type="date" required defaultValue={draft && "startsOn" in draft ? draft.startsOn : undefined} />
            <InputField label="End date" name="endsOn" type="date" required defaultValue={draft && "endsOn" in draft ? draft.endsOn : undefined} />
          </>
        )}
        <div className="sm:col-span-2"><InputField label="Title" name="title" defaultValue={draft?.title} required maxLength={120} /></div>
        <div className="sm:col-span-2"><CampusTextArea label="Details" name="body" defaultValue={draft?.body} required maxLength={8_000} /></div>
      </fieldset>
      {validation && <ErrorNotice>{validation}</ErrorNotice>}
      {write.isError && <ErrorNotice>{errorMessage(write.error, "Could not save the draft.")}</ErrorNotice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={write.isPending}>{write.isPending ? "Saving…" : "Save draft"}</Button>
        <Button variant="outline" onClick={onCancel} disabled={write.isPending}>Cancel</Button>
      </div>
    </form>
  );
}

function ManagedPublication({ user, item, onEdit, onPublished }: {
  user: AuthUser;
  item: CampusPublication;
  onEdit: () => void;
  onPublished: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const publish = useCommunicationWrite(user, `publications/${item.id}/publish`, "POST", () => {
    onPublished();
    setConfirming(false);
  });
  return (
    <div className="grid gap-2">
      <PublicationCard item={item} actions={item.publishedAt
        ? <p>Published · {campusLabels[item.audience]}</p>
        : <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={onEdit} disabled={publish.isPending}>Edit draft</Button>
            <Button onClick={() => setConfirming(true)} disabled={confirming || publish.isPending}>Publish</Button>
          </div>}
      />
      {confirming && (
        <div className="grid gap-3 rounded-lg border border-border bg-card p-4">
          <p className="text-sm">Publish “{item.title}” and notify its audience?</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={publish.isPending} onClick={() => publish.mutate({})}>{publish.isPending ? "Publishing…" : "Confirm publish"}</Button>
            <Button variant="outline" disabled={publish.isPending} onClick={() => { setConfirming(false); publish.reset(); }}>Cancel</Button>
          </div>
        </div>
      )}
      {publish.isError && <ErrorNotice>{errorMessage(publish.error, "Could not publish this draft.")}</ErrorNotice>}
    </div>
  );
}

function PublicationManager({ user, section, onBack }: { user: AuthUser; section: Section; onBack: () => void }) {
  const [status, setStatus] = useState("draft");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<CampusPublication | "new">();
  const [message, setMessage] = useState("");
  const publications = useCommunicationQuery<AcademicPage<CampusPublication>>(user, "publications", { section, state: status, page });
  function edit(item: CampusPublication | "new") {
    setMessage("");
    setEditing(item);
  }
  return (
    <section className="academic-page">
      <PageHeading title={section === "notices" ? "Manage notices" : "Manage calendar"}
        action={<Button variant="outline" onClick={onBack}>Back to {section}</Button>} />
      {message && <StatusNotice>{message}</StatusNotice>}
      {editing && (
        <PublicationEditor key={editing === "new" ? editing : editing.id} user={user} section={section}
          draft={editing === "new" ? undefined : editing} onCancel={() => setEditing(undefined)}
          onSaved={() => {
            setMessage("Draft saved.");
            setEditing(undefined);
            setPage(1);
            setStatus("draft");
          }}
        />
      )}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <CampusSelect label="Publication status" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
          <option value="draft">Drafts</option>
          <option value="published">Published</option>
          <option value="">All publications</option>
        </CampusSelect>
        {!editing && <Button onClick={() => edit("new")}>New draft</Button>}
      </div>
      <LoadState busy={publications.isPending} error={publications.error} onRetry={() => void publications.refetch()} label="publications" />
      {publications.data && (
        <>
          {publications.data.items.length === 0 && <StatusNotice>No publications match this status.</StatusNotice>}
          {publications.data.items.map((item) => (
            <ManagedPublication key={item.id} user={user} item={item} onEdit={() => edit(item)}
              onPublished={() => {
                if (editing !== "new" && editing?.id === item.id) setEditing(undefined);
                setPage(1);
                setMessage("Publication sent to its audience.");
              }} />
          ))}
          <Pagination result={publications.data} onPage={setPage} label="publications" />
        </>
      )}
    </section>
  );
}

function StaffPublicationPage({ section, ...props }: PortalPageProps & { section: Section }) {
  const [managing, setManaging] = useState(false);
  if (props.user.role === "admin" && managing) return <PublicationManager user={props.user} section={section} onBack={() => setManaging(false)} />;
  const action = props.user.role === "admin" && <Button onClick={() => setManaging(true)}>Manage {section}</Button>;
  const Reader = section === "calendar" ? CampusCalendarPage : CampusNoticesPage;
  return <Reader {...props} action={action} />;
}

export function StaffNoticesPage(props: PortalPageProps) {
  return <StaffPublicationPage {...props} section="notices" />;
}

export function StaffCalendarPage(props: PortalPageProps) {
  return <StaffPublicationPage {...props} section="calendar" />;
}

function LeaveReview({ user, item, onSaved }: { user: AuthUser; item: CampusLeaveRequest; onSaved: () => void }) {
  const [note, setNote] = useState("");
  const [validation, setValidation] = useState("");
  const write = useCommunicationWrite<CampusLeaveReview>(user, `leaves/${item.id}/review`, "POST", onSaved);

  function review(status: CampusLeaveReview["status"]) {
    const input = campusLeaveReviewSchema.safeParse({ status, note: note.trim() || undefined });
    if (!input.success) { setValidation(input.error.issues[0]?.message ?? "Check the review note."); return; }
    setValidation("");
    write.mutate(input.data);
  }

  return (
    <fieldset className="grid min-w-0 gap-3" disabled={write.isPending}>
      <CampusTextArea label="Review note (optional)" maxLength={1_000} value={note} onChange={(event) => setNote(event.target.value)} />
      {validation && <ErrorNotice>{validation}</ErrorNotice>}
      {write.isError && <ErrorNotice>{errorMessage(write.error, "Could not save the leave decision.")}</ErrorNotice>}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => review("approved")}>Approve</Button>
        <Button variant="outline" onClick={() => review("rejected")}>Reject</Button>
      </div>
      {write.isPending && <StatusNotice>Saving decision…</StatusNotice>}
    </fieldset>
  );
}

export function StaffLeavePage({ user }: PortalPageProps) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<CampusLeaveStatus | "">("pending");
  const [message, setMessage] = useState("");
  const leaves = useCommunicationQuery<AcademicPage<CampusLeaveRequest>>(user, "leaves", { page, status });
  return (
    <section className="academic-page">
      <PageHeading title="Leave requests" />
      <LeaveStatusFilter status={status} onStatus={(next) => { setPage(1); setStatus(next); setMessage(""); }} />
      {message && <StatusNotice>{message}</StatusNotice>}
      <LoadState busy={leaves.isPending} error={leaves.error} onRetry={() => void leaves.refetch()} label="leave requests" />
      {leaves.data && (
        <>
          {leaves.data.items.length === 0 && <StatusNotice>No leave requests match this status.</StatusNotice>}
          {leaves.data.items.map((item) => (
            <LeaveCard key={item.id} item={item} showStudent>
              {user.role === "teacher" && item.status === "pending" && (
                <LeaveReview user={user} item={item} onSaved={() => { setPage(1); setMessage(`Leave decision saved for ${item.studentName}.`); }} />
              )}
            </LeaveCard>
          ))}
          <Pagination result={leaves.data} onPage={setPage} label="leave requests" />
        </>
      )}
    </section>
  );
}

function SyllabusTarget({ user, onChange }: {
  user: AuthUser;
  onChange: (batchId: string, subjectId: string) => void;
}) {
  const [batch, setBatch] = useState<AcademicBatch>();
  const [subject, setSubject] = useState<AcademicSubject>();
  const [batchPage, setBatchPage] = useState(1);
  const [subjectPage, setSubjectPage] = useState(1);
  const batches = useCommunicationQuery<AcademicPage<AcademicBatch>>(user, "syllabus/batches", { page: batchPage });
  const subjects = useCommunicationQuery<AcademicPage<AcademicSubject>>(user, "syllabus/subjects", {
    batchId: batch?.id, page: subjectPage,
  }, Boolean(batch));
  const batchOptions = batches.data?.items ?? [];
  const subjectOptions = subjects.data?.items ?? [];
  const visibleBatches = batch && !batchOptions.some(({ id }) => id === batch.id) ? [batch, ...batchOptions] : batchOptions;
  const visibleSubjects = subject && !subjectOptions.some(({ id }) => id === subject.id) ? [subject, ...subjectOptions] : subjectOptions;
  return (
    <div className="grid min-w-0 gap-4 sm:grid-cols-2">
      <div className="grid min-w-0 content-start gap-3">
        <CampusSelect label="Batch" value={batch?.id ?? ""} disabled={visibleBatches.length === 0} required
          onChange={(event) => {
            const next = visibleBatches.find(({ id }) => id === event.target.value);
            setBatch(next);
            setSubject(undefined);
            setSubjectPage(1);
            onChange(next?.id ?? "", "");
          }}>
          <option value="">Choose a batch</option>
          {visibleBatches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </CampusSelect>
        <LoadState busy={batches.isPending} error={batches.error} onRetry={() => void batches.refetch()} label="batches" />
        {batches.data?.total === 0 && <StatusNotice>No batches are available for authoring.</StatusNotice>}
        {batches.data && <Pagination result={batches.data} onPage={setBatchPage} label="batches" />}
      </div>
      <div className="grid min-w-0 content-start gap-3">
        <CampusSelect label="Subject" value={subject?.id ?? ""} disabled={visibleSubjects.length === 0} required
          onChange={(event) => {
            const next = visibleSubjects.find(({ id }) => id === event.target.value);
            setSubject(next);
            onChange(batch?.id ?? "", next?.id ?? "");
          }}>
          <option value="">{batch ? "Choose a subject" : "Choose a batch first"}</option>
          {visibleSubjects.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}
        </CampusSelect>
        {batch && <LoadState busy={subjects.isPending} error={subjects.error} onRetry={() => void subjects.refetch()} label="subjects" />}
        {subjects.data?.total === 0 && <StatusNotice>No subjects are available for this batch.</StatusNotice>}
        {subjects.data && <Pagination result={subjects.data} onPage={setSubjectPage} label="subjects" />}
      </div>
    </div>
  );
}

function SyllabusEditor({ user, item, onCancel, onSaved }: { user: AuthUser; item?: CampusSyllabus; onCancel: () => void; onSaved: () => void }) {
  const [target, setTarget] = useState({ batchId: "", subjectId: "" });
  const [validation, setValidation] = useState("");
  const write = useCommunicationWrite<CampusSyllabusWrite | Pick<CampusSyllabusWrite, "title" | "body">>(
    user, item ? `syllabus/${item.id}` : "syllabus", item ? "PATCH" : "POST", onSaved,
  );
  return (
    <form className="academic-card" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const text = { title: form.get("title"), body: form.get("body") };
      const values = item ? campusSyllabusUpdateSchema.safeParse(text) : campusSyllabusWriteSchema.safeParse({ ...text, ...target });
      if (!values.success) { setValidation(values.error.issues[0]?.message ?? "Check the syllabus details."); return; }
      setValidation("");
      write.mutate(values.data);
    }}>
      <h2>{item ? "Edit syllabus entry" : "New syllabus entry"}</h2>
      {item && <p className="text-sm text-muted-foreground">{item.course} · {item.subjectName}</p>}
      <fieldset className="grid min-w-0 gap-4" disabled={write.isPending}>
        {!item && <SyllabusTarget user={user} onChange={(batchId, subjectId) => setTarget({ batchId, subjectId })} />}
        <InputField label="Title" name="title" defaultValue={item?.title} required maxLength={120} />
        <CampusTextArea label="Syllabus details" name="body" defaultValue={item?.body} required maxLength={8_000} />
      </fieldset>
      {validation && <ErrorNotice>{validation}</ErrorNotice>}
      {write.isError && <ErrorNotice>{errorMessage(write.error, "Could not save the syllabus entry.")}</ErrorNotice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={write.isPending || (!item && !target.subjectId)}>{write.isPending ? "Saving…" : "Save syllabus"}</Button>
        <Button variant="outline" disabled={write.isPending} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

export function StaffSyllabusPage({ user }: PortalPageProps) {
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<CampusSyllabus | "new">();
  const [message, setMessage] = useState("");
  const syllabus = useCommunicationQuery<AcademicPage<CampusSyllabus>>(user, "syllabus", { page });
  const author = user.role === "admin" || user.role === "teacher";
  function edit(item: CampusSyllabus | "new") {
    setMessage("");
    setEditing(item);
  }
  return (
    <section className="academic-page">
      <PageHeading title="Syllabus" action={author && !editing && <Button onClick={() => edit("new")}>New syllabus entry</Button>} />
      {message && <StatusNotice>{message}</StatusNotice>}
      {editing && (
        <SyllabusEditor key={editing === "new" ? editing : editing.id} user={user}
          item={editing === "new" ? undefined : editing} onCancel={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            setPage(1);
            setMessage("Syllabus entry saved.");
          }}
        />
      )}
      <LoadState busy={syllabus.isPending} error={syllabus.error} onRetry={() => void syllabus.refetch()} label="syllabus" />
      {syllabus.data && (
        <>
          {syllabus.data.items.length === 0 && <StatusNotice>No syllabus entries are available.</StatusNotice>}
          {syllabus.data.items.map((item) => (
            <SyllabusCard key={item.id} item={item}
              actions={(user.role === "admin" || item.editable) && <Button variant="outline" onClick={() => edit(item)}>Edit</Button>} />
          ))}
          <Pagination result={syllabus.data} onPage={setPage} label="syllabus" />
        </>
      )}
    </section>
  );
}
