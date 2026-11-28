import {
  learningGradeWriteSchema, learningSubmissionWriteSchema, objectIdSchema,
  type AcademicPage, type AuthUser, type LearningAssignment, type LearningSubmission,
} from "@instiora/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { formatDate, LoadState, Pagination } from "./academic-ui";
import { Button, ErrorNotice, InputField, linkClass, StatusNotice } from "./controls";
import { learningKey, learningRequest, saveLearningFiles, useLearningQuery } from "./learning-api";
import { LearningDownloads, LearningFiles, LearningText, selectedFiles, writeError } from "./learning-pages";

function SubmissionForm({ user, assignment }: { user: AuthUser; assignment: LearningAssignment }) {
  const query = useQueryClient();
  const submitted = assignment.submission;
  const attachments = submitted?.attachments ?? [];
  const [removed, setRemoved] = useState<string[]>([]);
  const retained = attachments.map(({ id }) => id).filter((id) => !removed.includes(id));
  const [validation, setValidation] = useState("");
  const save = useMutation({
    mutationFn: async ({ body, files }: { body: string; files: File[] }) => {
      const { id, termId, batchId, subjectId } = assignment;
      const attachmentIds = await saveLearningFiles(user, { kind: "submission", assignmentId: id, termId, batchId, subjectId },
        attachments.filter((item) => retained.includes(item.id)), files);
      await learningRequest(user, `assignments/${id}/submission`, {
        method: "PUT", body: learningSubmissionWriteSchema.parse({ body, attachmentIds }),
      });
    },
    onSuccess: async () => { await query.invalidateQueries({ queryKey: learningKey(user) }); },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    save.reset();
    setValidation("");
    const data = new FormData(form);
    const body = String(data.get("body") ?? "");
    const files = selectedFiles(data);
    if (!body.trim() && !retained.length && !files.length) {
      setValidation("Enter an answer or attach a file.");
      return;
    }
    save.mutate({ body, files }, {
      onSuccess: () => {
        setRemoved([]);
        const input = form.querySelector<HTMLInputElement>('input[name="files"]');
        if (input) input.value = "";
      },
    });
  }

  return <form onSubmit={submit}>
    <fieldset className="grid max-w-xl gap-4" disabled={save.isPending}>
      <LearningText label="Your work" name="body" value={submitted?.body} />
      <LearningFiles attachments={attachments} retained={retained} onRetain={(ids) => {
        save.reset();
        setRemoved(attachments.map(({ id }) => id).filter((id) => !ids.includes(id)));
      }} />
      {validation && <ErrorNotice>{validation}</ErrorNotice>}
      {save.isError && <ErrorNotice>{writeError(save.error, "Your submission could not be saved.")}</ErrorNotice>}
      {save.isSuccess && <StatusNotice>Submission saved.</StatusNotice>}
      <Button type="submit" className="w-fit">{save.isPending ? "Saving…" : "Save submission"}</Button>
    </fieldset>
  </form>;
}

function StudentSubmission({ user, assignment }: { user: AuthUser; assignment: LearningAssignment }) {
  const submitted = assignment.submission;
  return <section className="academic-card">
    <h2>Your submission</h2>
    {submitted && <>
      <p>Submitted {new Date(submitted.submittedAt).toLocaleString()}{submitted.late ? " · Late" : ""}</p>
      <LearningDownloads user={user} path={`assignments/${assignment.id}/submissions/${submitted.id}`} attachments={submitted.attachments} />
    </>}
    {submitted?.grade ? <>
      <p className="whitespace-pre-wrap break-words">{submitted.body}</p>
      <p className="font-semibold">{submitted.grade.score} / {assignment.maxScore}</p>
      {submitted.grade.feedback && <p className="whitespace-pre-wrap break-words">{submitted.grade.feedback}</p>}
    </> : <SubmissionForm user={user} assignment={assignment} />}
  </section>;
}

function GradeForm({ user, assignment, submission }: {
  user: AuthUser; assignment: LearningAssignment; submission: LearningSubmission;
}) {
  const query = useQueryClient();
  const [validation, setValidation] = useState("");
  const save = useMutation({
    mutationFn: (body: { score: number; feedback?: string }) => learningRequest(user,
      `assignments/${assignment.id}/submissions/${submission.id}/grade`, { method: "PUT", body }),
    onSuccess: async () => { await query.invalidateQueries({ queryKey: learningKey(user) }); },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save.reset();
    const data = new FormData(event.currentTarget);
    const parsed = learningGradeWriteSchema.safeParse({ score: Number(data.get("score")), feedback: data.get("feedback") });
    if (!parsed.success || parsed.data.score > assignment.maxScore) {
      setValidation(`Enter a valid score from 0 to ${assignment.maxScore}.`);
      return;
    }
    setValidation("");
    save.mutate(parsed.data);
  }

  return <form onSubmit={submit}>
    <fieldset className="grid max-w-xl gap-4" disabled={save.isPending}>
      <InputField label="Score" name="score" type="number" min={0} max={assignment.maxScore} step="0.01" required defaultValue={submission.grade?.score} />
      <LearningText label="Feedback" name="feedback" value={submission.grade?.feedback} maxLength={2000} />
      {validation && <ErrorNotice>{validation}</ErrorNotice>}
      {save.isError && <ErrorNotice>{writeError(save.error, "The grade could not be saved.")}</ErrorNotice>}
      {save.isSuccess && <StatusNotice>Grade saved.</StatusNotice>}
      <Button type="submit" className="w-fit">{save.isPending ? "Saving…" : "Save grade"}</Button>
    </fieldset>
  </form>;
}

function StaffSubmissions({ user, assignment, submissionId }: {
  user: AuthUser; assignment: LearningAssignment; submissionId: string | null;
}) {
  const [searchParams] = useSearchParams();
  const view = searchParams.get("view");
  const [page, setPage] = useState(1);
  const path = `assignments/${assignment.id}/submissions`;
  const list = useLearningQuery<AcademicPage<LearningSubmission>>(user, `${path}?page=${page}`, !submissionId);
  const valid = objectIdSchema.safeParse(submissionId).success;
  const detail = useLearningQuery<LearningSubmission>(user, `${path}/${submissionId}`, valid);
  return <section className="academic-card">
    <h2>{submissionId ? "Grade submission" : "Submissions"}</h2>
    {!submissionId && <>
      <LoadState busy={list.isPending} error={list.error} onRetry={() => void list.refetch()} label="submissions" />
      {list.data && <>
        {!list.data.items.length && <p className="academic-empty">No students have submitted work for this assignment.</p>}
        <ul className="grid gap-3">{list.data.items.map((item) => (
          <li key={item.id}>
            <Link className={linkClass} to={`?assignment=${assignment.id}&submission=${item.id}`}>{item.studentName}</Link>
            <span className="ml-3 text-sm text-muted-foreground">{item.grade ? `${item.grade.score} / ${assignment.maxScore}` : "Needs grading"}</span>
          </li>
        ))}</ul>
        <Pagination result={list.data} onPage={setPage} label="submissions" />
      </>}
    </>}
    {submissionId && <>
      <Link className={linkClass} to={view === "pending" ? "?view=pending" : `?assignment=${assignment.id}`}>
        {view === "pending" ? "Back to pending submissions" : "Back to submissions"}
      </Link>
      {!valid && <ErrorNotice>This submission link is invalid.</ErrorNotice>}
      {valid && <LoadState busy={detail.isPending} error={detail.error} onRetry={() => void detail.refetch()} label="submission" />}
      {detail.data && <>
        <h3 className="font-semibold">{detail.data.studentName}{detail.data.late ? " · Late" : ""}</h3>
        <p className="whitespace-pre-wrap break-words">{detail.data.body}</p>
        <LearningDownloads user={user} path={`${path}/${detail.data.id}`} attachments={detail.data.attachments} />
        <GradeForm user={user} assignment={assignment} submission={detail.data} />
      </>}
    </>}
  </section>;
}

export default function AssignmentDetails({ user, assignmentId, submissionId }: {
  user: AuthUser; assignmentId: string; submissionId: string | null;
}) {
  const valid = objectIdSchema.safeParse(assignmentId).success;
  const path = `assignments/${assignmentId}`;
  const assignment = useLearningQuery<LearningAssignment>(user, path, valid);
  if (!valid) return <ErrorNotice>This assignment link is invalid.</ErrorNotice>;
  const item = assignment.data;
  return <>
    <LoadState busy={assignment.isPending} error={assignment.error} onRetry={() => void assignment.refetch()} label="assignment" />
    {item && <>
      <article className="academic-card">
        <h2>{item.title}</h2>
        <p>{item.subjectName} · Due {formatDate(item.dueOn)} · {item.maxScore} points</p>
        {item.body && <p className="whitespace-pre-wrap break-words">{item.body}</p>}
        <LearningDownloads user={user} path={path} attachments={item.attachments} />
      </article>
      {user.role === "student" ? <StudentSubmission user={user} assignment={item} /> : (
        <StaffSubmissions user={user} assignment={item} submissionId={submissionId} />
      )}
    </>}
  </>;
}
