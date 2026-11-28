import { supportBodyLimit, supportSubjectLimit, type AcademicPage, type AuthUser, type SupportActor, type SupportReply } from "@instiora/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useId, useState, type FormEvent, type ReactNode } from "react";
import { LoadState, Pagination } from "./academic-ui";
import { academicRequest, errorMessage, type ApiRequestOptions } from "./auth-api";
import { Button, ErrorNotice, InputField } from "./controls";

export const supportKey = (user: AuthUser) => ["support", user.id, user.role] as const;

export function supportRequest<T>(user: AuthUser, path: string, options?: ApiRequestOptions) {
  return academicRequest<T>(user, `/api/v1/support${path}`, options);
}

export function useSupportQuery<T>(user: AuthUser, path: string, refresh?: number) {
  return useQuery({
    queryKey: [...supportKey(user), path],
    queryFn: ({ signal }) => supportRequest<T>(user, path, { signal }),
    refetchInterval: refresh,
  });
}

export function useSupportMutation<TInput, TResult>(user: AuthUser, mutate: (input: TInput) => Promise<TResult>) {
  const cache = useQueryClient();
  return useMutation({ mutationFn: mutate, onSuccess: () => cache.invalidateQueries({ queryKey: supportKey(user) }) });
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function SupportTime({ value }: { value: string }) {
  return <time dateTime={value} className="text-xs text-muted-foreground">{dateTime.format(new Date(value))}</time>;
}

export function ThreadBody({ children }: { children: string }) {
  return <p className="whitespace-pre-wrap break-words">{children}</p>;
}

export function ThreadForm({ children, submitLabel, busy, error, disabled, onSubmit, onCancel }: {
  children?: ReactNode;
  submitLabel: string;
  busy: boolean;
  error?: unknown;
  disabled?: boolean;
  onSubmit: (value: { subject: string; body: string }) => void;
  onCancel: () => void;
}) {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (subject.trim() && body.trim() && !busy && !disabled) onSubmit({ subject: subject.trim(), body: body.trim() });
  }

  return (
    <form className="grid gap-4" onSubmit={submit}>
      {children}
      <InputField label="Subject" value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={supportSubjectLimit} required />
      <SupportTextarea label="Message" value={body} onChange={setBody} />
      {error != null && <ErrorNotice>{errorMessage(error, "Could not submit your message.")}</ErrorNotice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || disabled || !subject.trim() || !body.trim()}>{submitLabel}</Button>
        <Button variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
      </div>
    </form>
  );
}

function SupportTextarea({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="grid gap-2">
      <label className="text-sm font-medium" htmlFor={id}>{label}</label>
      <textarea id={id} className="academic-input min-h-28 w-full" rows={4} maxLength={supportBodyLimit} required
        value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}

export function SupportDirectory({ user, endpoint, label, value, onChange, allowClear }: {
  user: AuthUser;
  endpoint: "/messages/recipients" | "/grievances/assignees";
  label: string;
  value: SupportActor | null;
  onChange: (value: SupportActor | null) => void;
  allowClear?: boolean;
}) {
  const id = useId();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const deferredSearch = useDeferredValue(search.trim());
  const params = new URLSearchParams({ page: String(page), limit: "10", q: deferredSearch });
  const directory = useSupportQuery<AcademicPage<SupportActor>>(user, `${endpoint}?${params.toString()}`);
  const people = directory.data?.items ?? [];
  const choices = value && !people.some((person) => person.id === value.id) ? [value, ...people] : people;

  return (
    <div className="grid gap-2">
      <InputField label={`Search ${label.toLowerCase()} by name`} value={search} maxLength={80} onChange={(event) => {
        setSearch(event.target.value);
        setPage(1);
      }} />
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      <select id={id} className="academic-input w-full" value={value?.id ?? ""} onChange={(event) => {
        onChange(choices.find(({ id: choice }) => choice === event.target.value) ?? null);
      }}>
        <option value="" disabled={!allowClear}>{allowClear ? "Unassigned" : "Choose a recipient"}</option>
        {choices.map((person) => <option key={person.id} value={person.id}>{person.displayName} · {person.role}</option>)}
      </select>
      <LoadState busy={directory.isPending} error={directory.error} onRetry={() => void directory.refetch()} label="people" />
      {directory.data && directory.data.items.length === 0 && <p className="text-sm text-muted-foreground">No matching people.</p>}
      {directory.data && <Pagination result={directory.data} onPage={setPage} label={label.toLowerCase()} />}
    </div>
  );
}

export function ThreadReplies({ user, endpoint, replies, canReply, onPage }: {
  user: AuthUser;
  endpoint: string;
  replies: AcademicPage<SupportReply>;
  canReply: boolean;
  onPage: (page: number) => void;
}) {
  const [body, setBody] = useState("");
  const reply = useSupportMutation(user, (message: string) => supportRequest<SupportReply>(user, endpoint, {
    method: "POST", body: { body: message },
  }));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!body.trim() || reply.isPending) return;
    reply.mutate(body.trim(), { onSuccess: () => { setBody(""); onPage(1); } });
  }

  return (
    <section className="academic-card" aria-label="Replies">
      <h2 className="text-lg font-semibold">Replies</h2>
      {replies.items.length === 0 ? <p className="academic-empty">No replies yet.</p> : (
        <ul className="divide-y divide-border">
          {replies.items.map(({ id, author, body: message, createdAt }) => (
            <li key={id} className="grid gap-2 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="break-words text-sm font-semibold">{author.displayName}</span>
                <SupportTime value={createdAt} />
              </div>
              <ThreadBody>{message}</ThreadBody>
            </li>
          ))}
        </ul>
      )}
      <Pagination result={replies} onPage={onPage} label="replies" />
      {canReply && (
        <form className="mt-4 grid gap-3" onSubmit={submit}>
          <SupportTextarea label="Reply" value={body} onChange={setBody} />
          {reply.isError && <ErrorNotice>{errorMessage(reply.error, "Could not send your reply.")}</ErrorNotice>}
          <Button className="w-fit" type="submit" disabled={reply.isPending || !body.trim()}>Send reply</Button>
        </form>
      )}
    </section>
  );
}
