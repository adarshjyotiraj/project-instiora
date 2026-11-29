import type { AcademicPage, AcademicTerm, AuthUser } from "@instiora/shared";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { academicRequest, errorMessage } from "./auth-api";
import { Button, ErrorNotice, StatusNotice } from "./controls";

type AcademicQuery = Record<string, string | number | undefined>;

export function useAcademicQuery<T>(user: AuthUser, resource: string, params: AcademicQuery = {}, enabled = true) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const query = search.toString();
  return useQuery({
    queryKey: ["portal", user.id, resource, params],
    queryFn: ({ signal }) => academicRequest<T>(user, `/api/academics/${resource}${query ? `?${query}` : ""}`, { signal }),
    enabled,
    staleTime: 30_000,
  });
}

export function PageHeading({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <header className="academic-page-heading">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {action}
    </header>
  );
}

export function LoadState({ busy, error, onRetry, label }: {
  busy: boolean;
  error: unknown;
  onRetry: () => void;
  label: string;
}) {
  if (busy) return <StatusNotice loading>Loading {label}…</StatusNotice>;
  if (!error) return null;
  return (
    <ErrorNotice>
      <p>{errorMessage(error, `Could not load ${label}.`)}</p>
      <Button className="mt-2" variant="outline" onClick={onRetry}>Try again</Button>
    </ErrorNotice>
  );
}

export function Pagination({ result: { page, limit, total }, onPage, label }: {
  result: Pick<AcademicPage<unknown>, "page" | "limit" | "total">;
  onPage: (page: number) => void;
  label: string;
}) {
  const lastPage = Math.max(1, Math.ceil(total / limit));
  if (lastPage === 1 && page === 1) return null;
  return (
    <nav className="academic-pagination" aria-label={`${label} pagination`}>
      <Button variant="outline" onClick={() => onPage(page - 1)} disabled={page === 1} aria-label={`Previous ${label} page`}>
        <ChevronLeft size={16} aria-hidden="true" /> Previous
      </Button>
      <span>Page {page} of {Math.max(page, lastPage)}</span>
      <Button variant="outline" onClick={() => onPage(page + 1)} disabled={page >= lastPage} aria-label={`Next ${label} page`}>
        Next <ChevronRight size={16} aria-hidden="true" />
      </Button>
    </nav>
  );
}

export function TermFilter({ user, term, termId, onTerm }: {
  user: AuthUser; term?: AcademicTerm; termId?: string; onTerm: (term?: AcademicTerm) => void;
}) {
  const id = useId();
  const [page, setPage] = useState(1);
  const terms = useAcademicQuery<AcademicPage<AcademicTerm>>(user, "student/terms", { page, limit: 25 });
  const items = terms.data?.items ?? [];
  const choices = term && !items.some(({ id }) => id === term.id) ? [term, ...items] : items;
  return (
    <div className="academic-filter">
      <label htmlFor={id}>Term</label>
      <select
        id={id}
        className="academic-input"
        value={termId ?? term?.id ?? ""}
        aria-describedby={terms.data?.total === 0 ? `${id}-empty` : undefined}
        onChange={(event) => onTerm(choices.find(({ id }) => id === event.target.value))}
      >
        <option value="">Current term</option>
        {termId && !choices.some((choice) => choice.id === termId) && <option value={termId}>Selected term</option>}
        {choices.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
      {terms.data?.total === 0 && <p id={`${id}-empty`} className="text-sm text-muted-foreground">No enrolled terms yet.</p>}
      {terms.data && <Pagination result={terms.data} onPage={setPage} label="terms" />}
      <LoadState busy={terms.isPending} error={terms.error} onRetry={() => void terms.refetch()} label="terms" />
    </div>
  );
}

export function useTermPage() {
  const [term, setTerm] = useState<AcademicTerm>();
  const [page, setPage] = useState(1);
  function selectTerm(next?: AcademicTerm) {
    setTerm(next);
    setPage(1);
  }
  return { term, selectTerm, page, setPage };
}

export function formatDate(date: string, options: Intl.DateTimeFormatOptions = { dateStyle: "medium" }) {
  return new Intl.DateTimeFormat(undefined, { ...options, timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}
