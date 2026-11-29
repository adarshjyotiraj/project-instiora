import {
  learningAssignmentWriteSchema, learningContentWriteSchema, learningLessonPlanWriteSchema, learningMaterialWriteSchema,
  type AcademicPage, type AuthUser, type LearningAssignment, type LearningClass, type LearningContent, type LearningLessonPlan,
  type LearningAttachment, type LearningMaterial,
} from "@instiora/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BookOpen, BookOpenCheck, CalendarDays, ChevronDown, ChevronRight, ClipboardList, Download, FolderOpen, GraduationCap, Layers, Search } from "lucide-react";
import { Suspense, lazy, useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { formatDate, LoadState, PageHeading, Pagination } from "./academic-ui";
import { errorMessage } from "./auth-api";
import { Button, EmptyState, ErrorNotice, InputField, linkClass, StatusNotice } from "./controls";
import { learningKey, learningRequest, saveLearningFiles, useLearningQuery, usePendingLearning } from "./learning-api";
import type { PortalPageProps } from "./workspace";

const AssignmentDetails = lazy(() => import("./learning-assignment"));
const screens = {
  assignments: { label: "Assignments", singular: "assignment", kind: "assignment", schema: learningAssignmentWriteSchema },
  materials: { label: "Study material", singular: "study material", kind: "material", schema: learningMaterialWriteSchema },
  "lesson-plans": { label: "Lesson plans", singular: "lesson plan", kind: "lesson_plan", schema: learningLessonPlanWriteSchema },
  content: { label: "LMS content", singular: "LMS content", kind: "lms_content", schema: learningContentWriteSchema },
} as const;
const resourceIcons = { assignments: ClipboardList, materials: FolderOpen, "lesson-plans": BookOpenCheck, content: Layers };

type Screen = keyof typeof screens;
type Resource = LearningAssignment | LearningLessonPlan | LearningContent | LearningMaterial;
const field = "min-h-11 w-full rounded-md border border-border bg-card px-3 py-2 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function LearningText({ label, name, value, maxLength = 8000 }: {
  label: string; name: string; value?: string; maxLength?: number;
}) {
  return <label className="grid gap-2 text-sm font-medium">
    {label}<textarea className={field} name={name} defaultValue={value} maxLength={maxLength} rows={4} />
  </label>;
}

export function LearningFiles({ attachments, retained, onRetain }: {
  attachments: LearningAttachment[]; retained: string[]; onRetain: (ids: string[]) => void;
}) {
  return <div className="grid gap-2">
    {attachments.map(({ id, filename }) => (
      <label key={id} className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={retained.includes(id)} onChange={(event) =>
          onRetain(event.target.checked ? [...retained, id] : retained.filter((item) => item !== id))} />
        Keep {filename}
      </label>
    ))}
    <InputField name="files" label="Attachments (up to 25 MB each)" type="file" multiple />
  </div>;
}

export function selectedFiles(data: FormData) {
  return data.getAll("files").filter((entry): entry is File => entry instanceof File && Boolean(entry.name));
}

export function writeError(error: unknown, fallback: string) {
  return errorMessage(error, error instanceof Error && error.name === "Error" ? error.message : fallback);
}

export function LearningDownloads({ user, path, attachments }: {
  user: AuthUser; path: string; attachments: LearningAttachment[];
}) {
  const [pendingId, setPendingId] = useState<string>();
  const download = useMutation({
    mutationFn: (id: string) => learningRequest<{ url: string }>(user, `${path}/attachments/${id}/download`),
    onSuccess: ({ url }) => {
      const link = document.createElement("a");
      link.href = url;
      link.referrerPolicy = "no-referrer";
      link.click();
    },
  });
  if (!attachments.length) return null;
  return <div className="grid gap-2">
    {download.isError && <ErrorNotice>{errorMessage(download.error, "The attachment could not be downloaded.")}</ErrorNotice>}
    <ul className={user.role === "student" ? "flex flex-wrap gap-2 student-learning-downloads" : "flex flex-wrap gap-2"} aria-label="Attachments">
      {attachments.map(({ id, filename }) => (
        <li key={id}><Button variant="outline" disabled={download.isPending} onClick={() => { setPendingId(id); download.mutate(id); }}>
          {user.role === "student" && <Download className="size-4 shrink-0" aria-hidden="true" />}
          <span>{download.isPending && pendingId === id ? "Preparing download…" : `Download ${filename}`}</span>
        </Button></li>
      ))}
    </ul>
  </div>;
}

function scopeKey({ termId, batchId, subjectId }: LearningClass) {
  return [termId, batchId, subjectId].join(":");
}

function ClassPicker({ user }: { user: AuthUser }) {
  const [page, setPage] = useState(1);
  const data = useLearningQuery<AcademicPage<LearningClass>>(user, `classes?page=${page}&limit=50`);
  return <>
    <LoadState busy={data.isPending} error={data.error} onRetry={() => void data.refetch()} label="classes" />
    {data.data && <>
      <label className="grid gap-2 text-sm font-medium">
        Class
        <select className={field} name="class" required key={page}>
          <option value="">Choose a class</option>
          {data.data.items.map((item) => (
            <option key={scopeKey(item)} value={scopeKey(item)}>
              {item.termName} · {item.subjectCode} · {item.subjectName} · {item.batchName}
            </option>
          ))}
        </select>
      </label>
      {!data.data.items.length && <p className="academic-empty">You have no assigned classes.</p>}
      <Pagination result={data.data} onPage={setPage} label="learning classes" />
    </>}
  </>;
}

function ResourceForm({ user, screen, item, close }: {
  user: AuthUser; screen: Screen; item?: Resource; close: () => void;
}) {
  const query = useQueryClient();
  const config = screens[screen];
  const attachments = item?.attachments ?? [];
  const [retained, setRetained] = useState(attachments.map(({ id }) => id));
  const [validation, setValidation] = useState("");
  const save = useMutation({
    mutationFn: async ({ data, files }: { data: FormData; files: File[] }) => {
      const [termId, batchId, subjectId] = (item ? scopeKey(item) : String(data.get("class") ?? "")).split(":");
      const parsed = config.schema.safeParse({
        termId, batchId, subjectId, title: data.get("title"), body: data.get("body"),
        ...(screen === "assignments" && { dueOn: data.get("dueOn"), maxScore: Number(data.get("maxScore")) }),
        ...(screen === "lesson-plans" && { plannedOn: data.get("plannedOn") }),
        ...(screen === "content" && { module: data.get("module") }),
      });
      if (!parsed.success) {
        setValidation(parsed.error.issues[0]?.message ?? "Review the resource details.");
        return false;
      }
      const { termId: term, batchId: batch, subjectId: subject, ...fields } = parsed.data;
      const attachmentIds = await saveLearningFiles(user, { kind: config.kind, termId: term, batchId: batch, subjectId: subject },
        attachments.filter(({ id }) => retained.includes(id)), files);
      await learningRequest(user, item ? `${screen}/${item.id}` : screen, {
        method: item ? "PATCH" : "POST",
        body: { ...fields, attachmentIds, ...(!item && { termId: term, batchId: batch, subjectId: subject }) },
      });
      return true;
    },
    onSuccess: async (saved) => {
      if (!saved) return;
      await query.invalidateQueries({ queryKey: learningKey(user) });
      close();
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setValidation("");
    const data = new FormData(event.currentTarget);
    save.mutate({ data, files: selectedFiles(data) });
  }

  return <section className="academic-card">
    <h2>{item ? "Edit" : "New"} {config.singular}</h2>
    <form onSubmit={submit}>
      <fieldset className="grid max-w-xl gap-4" disabled={save.isPending}>
        {!item && <ClassPicker user={user} />}
        <InputField label="Title" name="title" required maxLength={120} defaultValue={item?.title} />
        <LearningText label={screen === "assignments" ? "Instructions" : "Content"} name="body" value={item?.body} />
        {screen === "assignments" && <>
          <InputField label="Due date" name="dueOn" type="date" required defaultValue={item && "dueOn" in item ? item.dueOn : undefined} />
          <InputField label="Maximum score" name="maxScore" type="number" min="0.01" max="100000" step="0.01" required
            defaultValue={item && "maxScore" in item ? item.maxScore : undefined} />
        </>}
        {screen === "lesson-plans" && <InputField label="Planned date" name="plannedOn" type="date" required
          defaultValue={item && "plannedOn" in item ? item.plannedOn : undefined} />}
        {screen === "content" && <InputField label="Module" name="module" maxLength={120} required
          defaultValue={item && "module" in item ? item.module : undefined} />}
        <LearningFiles attachments={attachments} retained={retained} onRetain={setRetained} />
        {validation && <ErrorNotice>{validation}</ErrorNotice>}
        {save.isError && <ErrorNotice>{writeError(save.error, "The learning resource could not be saved.")}</ErrorNotice>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit">{save.isPending ? "Saving…" : `Save ${config.singular}`}</Button>
          <Button variant="outline" onClick={close}>Cancel</Button>
        </div>
      </fieldset>
    </form>
  </section>;
}

function ResourceDetails({ user, screen, item }: { user: AuthUser; screen: Screen; item: Resource }) {
  const student = user.role === "student";
  const meta = student ? "student-resource-meta" : undefined;
  return <>
    {"dueOn" in item && <p className={meta}>{student && <CalendarDays aria-hidden="true" />}Due {formatDate(item.dueOn)} · {item.maxScore} points</p>}
    {"plannedOn" in item && <p className={meta}>{student && <CalendarDays aria-hidden="true" />}{formatDate(item.plannedOn)}</p>}
    {"module" in item && <p className={meta}>{student && <Layers aria-hidden="true" />}{item.module}</p>}
    {item.body && <p className="whitespace-pre-wrap break-words">{item.body}</p>}
    <LearningDownloads user={user} path={`${screen}/${item.id}`} attachments={item.attachments} />
  </>;
}

function StudentResourceCard({ user, screen, item }: { user: AuthUser; screen: Screen; item: Resource }) {
  const Icon = resourceIcons[screen];
  const heading = <>
    <span className="portal-icon-tile"><Icon aria-hidden="true" /></span>
    <span className="student-resource-title">{item.title}</span>
  </>;
  const details = <div className="student-resource-details">
    <p className="text-muted-foreground">{item.subjectName} · {item.batchName} · {item.termName}</p>
    <ResourceDetails user={user} screen={screen} item={item} />
  </div>;
  return <article className="academic-card student-resource">
    {screen === "assignments" ? <>
      <h2><Link className="student-resource-action" to={`?assignment=${item.id}`}>{heading}<ChevronRight aria-hidden="true" /></Link></h2>
      {details}
    </> : <details open>
      <summary><h2 className="student-resource-action">{heading}<ChevronDown aria-hidden="true" /></h2></summary>
      {details}
    </details>}
  </article>;
}

function LearningList({ user, screen }: { user: AuthUser; screen: Screen }) {
  const config = screens[screen];
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [month, setMonth] = useState("");
  const [editing, setEditing] = useState<Resource | "new">();
  const canWrite = user.role === "teacher" || user.role === "admin";
  const query = new URLSearchParams({ page: String(page), ...(search.trim() && { search: search.trim() }), ...(month && { month }) });
  const list = useLearningQuery<AcademicPage<Resource>>(user, `${screen}?${query}`);

  return <>
    <div className={user.role === "student" ? "student-learning-filters" : "flex flex-wrap items-end gap-3"}>
      <div className={user.role === "student" ? "student-learning-search" : undefined}>
        {user.role === "student" && <Search aria-hidden="true" />}
        <InputField label={screen === "assignments" ? "Search assignments" : `Search ${config.label.toLowerCase()}`} type="search"
          value={search} maxLength={120} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
      </div>
      {(screen === "assignments" || screen === "lesson-plans") &&
        <InputField type="month" label={screen === "assignments" ? "Due month" : "Planned month"} value={month}
          onChange={(event) => { setMonth(event.target.value); setPage(1); }} />}
      {canWrite && !editing && <Button onClick={() => setEditing("new")}>New {config.singular}</Button>}
    </div>
    {editing && <ResourceForm key={editing === "new" ? "new" : editing.id} user={user} screen={screen}
      item={editing === "new" ? undefined : editing} close={() => setEditing(undefined)} />}
    <LoadState busy={list.isPending} error={list.error} onRetry={() => void list.refetch()} label={config.label.toLowerCase()} />
    {list.data && <>
      {!list.data.items.length && <EmptyState icon={BookOpen}>Nothing matches your filters.</EmptyState>}
      {list.data.items.map((item) => user.role === "student"
        ? <StudentResourceCard key={item.id} user={user} screen={screen} item={item} />
        : (
        <article className="academic-card" key={item.id}>
          <div className="academic-card-heading">
            <div>
              <h2>{screen === "assignments" ? <Link className="text-primary underline underline-offset-4" to={`?assignment=${item.id}`}>{item.title}</Link> : item.title}</h2>
              <p>{item.subjectName} · {item.batchName} · {item.termName}</p>
            </div>
            {canWrite && <Button variant="outline" aria-label={`Edit ${item.title}`} onClick={() => setEditing(item)}>Edit</Button>}
          </div>
          <ResourceDetails user={user} screen={screen} item={item} />
        </article>
      ))}
      <Pagination result={list.data} onPage={setPage} label={config.label.toLowerCase()} />
    </>}
  </>;
}

function PendingList({ user }: { user: AuthUser }) {
  const [page, setPage] = useState(1);
  const pending = usePendingLearning(user, page);
  return <section className="academic-card">
    <h2>Pending submissions</h2>
    <LoadState busy={pending.isPending} error={pending.error} onRetry={() => void pending.refetch()} label="pending submissions" />
    {pending.data && <>
      {!pending.data.items.length && <p className="academic-empty">No submissions are awaiting a grade.</p>}
      <ul className="grid gap-3">{pending.data.items.map(({ assignment, submission }) => (
        <li key={submission.id}>
          <Link className={linkClass} to={`?assignment=${assignment.id}&submission=${submission.id}&view=pending`}>
            {assignment.title} · {submission.studentName}
          </Link>
        </li>
      ))}</ul>
      <Pagination result={pending.data} onPage={setPage} label="pending submissions" />
    </>}
  </section>;
}

function LearningPage({ user }: PortalPageProps) {
  const [params] = useSearchParams();
  const view = params.get("view") ?? "assignments";
  const assignment = params.get("assignment");
  const submission = params.get("submission");
  const canGrade = user.role === "teacher" || user.role === "admin";
  const screen = Object.hasOwn(screens, view) ? view as Screen : "assignments";
  let content: ReactNode = <LearningList key={screen} user={user} screen={screen} />;
  if (view === "pending" && canGrade) content = <PendingList user={user} />;
  if (assignment) content = <Suspense fallback={<StatusNotice loading>Loading assignment…</StatusNotice>}>
    <AssignmentDetails key={`${assignment}:${submission}`} user={user} assignmentId={assignment} submissionId={submission} />
  </Suspense>;
  return <div className="academic-page">
    <PageHeading title="Learning" />
    <nav aria-label="Learning sections" className={user.role === "student" ? "portal-tabs student-learning-nav" : "flex flex-wrap gap-x-5 gap-y-3"}>
      {Object.entries(screens).map(([key, { label }]) => (
        <Link key={key} className={user.role === "student" ? "portal-tab" : linkClass}
          data-state={user.role === "student" && key === view ? "active" : undefined} aria-current={!assignment && key === view ? "page" : undefined}
          to={key === "assignments" ? "/learning" : `?view=${key}`}>{label}</Link>
      ))}
      {canGrade && <Link className={linkClass} aria-current={view === "pending" ? "page" : undefined}
        to="?view=pending">Pending submissions</Link>}
    </nav>
    {content}
  </div>;
}

export const learningPage = {
  path: "learning", label: "Learning", icon: GraduationCap, Component: LearningPage, roles: ["student", "teacher", "admin"],
} as const;
