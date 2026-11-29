import {
  libraryAuthorLimit, libraryBookWriteSchema, libraryCatalogCodeLimit, libraryCopyLimit, libraryReservationActions,
  libraryReservationStatuses, librarySearchLimit, libraryShelfLimit, libraryTitleLimit, type AcademicPage, type AuthUser,
  type LibraryBook, type LibraryBookStatus, type LibraryBookWrite, type LibraryReservation, type LibraryReservationAction,
} from "@instiora/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookMarked, BookOpen, LibraryBig, Search } from "lucide-react";
import { useState } from "react";
import { LoadState, PageHeading, Pagination } from "./academic-ui";
import { academicRequest, ApiError, errorMessage } from "./auth-api";
import { CampusSelect } from "./communication-pages";
import { Button, EmptyState, ErrorNotice, InputField, StatusChip, StatusNotice } from "./controls";
import type { PortalPage, PortalPageProps } from "./workspace";

const libraryKey = (user: AuthUser) => ["portal", user.id, "library"];
const path = "/api/v1/campus/library";
const reservationLabels = { reserved: "Reserved", collected: "Collected", returned: "Returned", cancelled: "Cancelled" } as const;
const actionLabels = { collected: "Mark collected", returned: "Mark returned", cancelled: "Cancel reservation" } as const;

function useLibraryQuery<T>(user: AuthUser, resource: string, params: Record<string, string | number | undefined>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  return useQuery({
    queryKey: [...libraryKey(user), resource, params],
    queryFn: ({ signal }) => academicRequest<AcademicPage<T>>(user, `${path}/${resource}?${query}`, { signal }),
  });
}

function useLibraryWrite(user: AuthUser) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: libraryKey(user) });
  return useMutation({
    mutationFn: (input: { resource: string; method: "POST" | "PATCH"; body: object }) =>
      academicRequest<unknown>(user, `${path}/${input.resource}`, { method: input.method, body: input.body }),
    onSuccess: refresh,
    onError: (error) => { if (error instanceof ApiError && error.status === 409) void refresh(); },
  });
}

function LibraryAvailability({ error }: { error: ApiError }) {
  if (error.details?.code === "CAMPUS_MODULE_DISABLED") return <EmptyState icon={LibraryBig}>The library is currently unavailable.</EmptyState>;
  return <ErrorNotice>Your library service is inactive. Contact the library for help.</ErrorNotice>;
}

function isAvailabilityError(error: unknown): error is ApiError {
  return error instanceof ApiError && ["CAMPUS_MODULE_DISABLED", "SERVICE_INACTIVE"].includes(error.details?.code ?? "");
}

function LibrarySearch({ label, onSearch }: { label: string; onSearch: (value: string) => void }) {
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        onSearch(String(form.get("q") ?? "").trim());
      }}
    >
      <InputField label={label} name="q" type="search" maxLength={librarySearchLimit} />
      <Button type="submit" className="min-h-12" variant="outline"><Search aria-hidden="true" className="size-4" />Search</Button>
    </form>
  );
}

function BookEditor({ book, busy, error, onCancel, onSave }: {
  book?: LibraryBook; busy: boolean; error: unknown; onCancel: () => void; onSave: (values: LibraryBookWrite) => void;
}) {
  const [validation, setValidation] = useState("");
  return (
    <form className="academic-card grid gap-4" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const values = libraryBookWriteSchema.safeParse({
        title: form.get("title"), author: form.get("author"), catalogCode: form.get("catalogCode"),
        totalCopies: Number(form.get("totalCopies")), shelfLocation: String(form.get("shelfLocation") ?? "").trim() || null,
      });
      if (!values.success) {
        setValidation(values.error.issues[0]?.message ?? "Enter the book details.");
        return;
      }
      setValidation("");
      onSave(values.data);
    }}>
      <h3 className="font-semibold">{book ? "Edit book" : "Add book"}</h3>
      {(validation || Boolean(error)) && <ErrorNotice>{validation || errorMessage(error, "Could not save the book.")}</ErrorNotice>}
      <div className="grid gap-4 sm:grid-cols-2">
        <InputField label="Book title" name="title" maxLength={libraryTitleLimit} defaultValue={book?.title} required disabled={busy} />
        <InputField label="Author" name="author" maxLength={libraryAuthorLimit} defaultValue={book?.author} required disabled={busy} />
        <InputField label="Catalog code" name="catalogCode" maxLength={libraryCatalogCodeLimit} defaultValue={book?.catalogCode} required disabled={busy} />
        <InputField label="Total copies" name="totalCopies" type="number" min={0} max={libraryCopyLimit} step={1} defaultValue={book?.totalCopies ?? 1} required disabled={busy} />
        <InputField label="Shelf location" name="shelfLocation" maxLength={libraryShelfLimit} defaultValue={book?.shelfLocation ?? ""} disabled={busy} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save book"}</Button>
        <Button variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function LibraryReservations({ user }: { user: AuthUser }) {
  const own = user.role === "student";
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [notice, setNotice] = useState("");
  const reservations = useLibraryQuery<LibraryReservation>(user, "reservations", { page, status, q: query });
  const write = useLibraryWrite(user);
  const update = (item: LibraryReservation, next: LibraryReservationAction) => {
    setNotice("");
    write.mutate({ resource: `reservations/${item.id}`, method: "PATCH", body: { status: next } }, {
      onSuccess: () => setNotice(`Reservation updated to ${reservationLabels[next].toLowerCase()}.`),
    });
  };
  return (
    <section className="library-section grid gap-4" aria-labelledby="library-reservations">
      <h2 id="library-reservations" className="text-xl font-semibold">{own ? "My reservations" : "Reservations"}</h2>
      {isAvailabilityError(reservations.error) ? <LibraryAvailability error={reservations.error} /> : <>
        <div className="flex flex-wrap items-end gap-3">
          <LibrarySearch label="Search reservations" onSearch={(value) => { setQuery(value); setPage(1); }} />
          <CampusSelect label="Reservation status" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
            <option value="">All reservations</option>
            {libraryReservationStatuses.map((value) => <option key={value} value={value}>{reservationLabels[value]}</option>)}
          </CampusSelect>
        </div>
        {notice && <StatusNotice>{notice}</StatusNotice>}
        {write.error && <ErrorNotice>{errorMessage(write.error, "Could not update the reservation.")}</ErrorNotice>}
        <LoadState busy={reservations.isPending} error={reservations.error} onRetry={() => void reservations.refetch()} label="library reservations" />
        {reservations.data?.items.length === 0 && <EmptyState icon={BookMarked}>No reservations match your filters.</EmptyState>}
        {Boolean(reservations.data?.items.length) && (
          <ul className="academic-grid" aria-label={own ? "My library reservations" : "Library reservations"}>
            {reservations.data?.items.map((item) => (
              <li key={item.id} className="academic-card">
                <h3 className="service-title break-words font-semibold">{own && <span className="portal-icon-tile"><BookMarked aria-hidden="true" /></span>}{item.bookTitle}</h3>
                <p className="break-words text-sm text-muted-foreground">{item.catalogCode}</p>
                {!own && <p className="break-words text-sm">{item.studentName}</p>}
                <StatusChip status={reservationLabels[item.status]} />
                <time className="text-sm text-muted-foreground" dateTime={item.createdAt}>
                  {new Date(item.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
                </time>
                <div className="flex flex-wrap gap-2">
                  {libraryReservationActions(item.status, own).map((next) => (
                    <Button key={next} variant="outline" disabled={write.isPending} onClick={() => update(item, next)}>{actionLabels[next]}</Button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
        {reservations.data && <Pagination result={reservations.data} onPage={setPage} label="reservations" />}
      </>}
    </section>
  );
}

function LibraryPage({ user }: PortalPageProps) {
  const manage = user.role !== "student";
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<LibraryBookStatus>("active");
  const [editor, setEditor] = useState<LibraryBook | "new" | null>(null);
  const [notice, setNotice] = useState("");
  const books = useLibraryQuery<LibraryBook>(user, "books", { page, q: query, status });
  const write = useLibraryWrite(user);
  function openEditor(value: LibraryBook | "new" | null) {
    setNotice("");
    write.reset();
    setEditor(value);
  }
  function submit(values: LibraryBookWrite) {
    if (!editor) return;
    write.mutate(editor === "new"
      ? { resource: "books", method: "POST", body: values }
      : { resource: `books/${editor.id}`, method: "PATCH", body: { ...values, revision: editor.revision } }, {
      onSuccess: () => { setEditor(null); setNotice("Book saved."); },
    });
  }
  function updateBook(book: LibraryBook) {
    setNotice("");
    write.mutate({
      resource: `books/${book.id}/status`, method: "PATCH", body: { archived: !book.archived, revision: book.revision },
    }, { onSuccess: () => setNotice(book.archived ? "Book restored." : "Book archived.") });
  }
  function reserve(book: LibraryBook) {
    setNotice("");
    write.mutate({ resource: "reservations", method: "POST", body: { bookId: book.id } }, {
      onSuccess: () => setNotice("Book reserved."),
    });
  }

  return (
    <section className="academic-page">
      <PageHeading title="Library" />
      {isAvailabilityError(books.error) ? <LibraryAvailability error={books.error} /> : (
        <>
          <section className="library-section grid gap-4" aria-labelledby="library-catalog">
            <header className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="library-catalog" className="text-xl font-semibold">Catalog</h2>
              {manage && books.data && !editor && <Button disabled={write.isPending} onClick={() => openEditor("new")}>Add book</Button>}
            </header>
            <div className="flex flex-wrap items-end gap-3">
              <LibrarySearch label="Search catalog" onSearch={(value) => { setQuery(value); setPage(1); }} />
              {manage && (
                <CampusSelect label="Catalog status" value={status} onChange={(event) => { setStatus(event.target.value as LibraryBookStatus); setPage(1); }}>
                  <option value="active">Active books</option>
                  <option value="archived">Archived books</option>
                  <option value="all">All books</option>
                </CampusSelect>
              )}
            </div>
            {editor && <BookEditor key={editor === "new" ? editor : editor.id} book={editor === "new" ? undefined : editor}
              busy={write.isPending} error={write.error} onCancel={() => openEditor(null)} onSave={submit} />}
            {notice && <StatusNotice>{notice}</StatusNotice>}
            {!editor && write.error && <ErrorNotice>{errorMessage(write.error, "Could not update the catalog.")}</ErrorNotice>}
            <LoadState busy={books.isPending} error={books.error} onRetry={() => void books.refetch()} label="the library catalog" />
            {books.data?.items.length === 0 && <EmptyState icon={LibraryBig}>{query || status !== "active" ? "No books match your filters." : "There are no books in the catalog yet."}</EmptyState>}
            {Boolean(books.data?.items.length) && (
              <ul className="academic-grid" aria-label="Catalog results">
                {books.data?.items.map((book) => (
                  <li key={book.id} className="academic-card">
                    <h3 className="service-title break-words font-semibold">{!manage && <span className="portal-icon-tile"><BookOpen aria-hidden="true" /></span>}{book.title}</h3>
                    <p className="break-words text-sm">{book.author}</p>
                    <p className="break-words text-sm text-muted-foreground">{book.catalogCode}{book.shelfLocation && ` · ${book.shelfLocation}`}</p>
                    <p className="library-copies text-sm font-medium">{book.archived ? "Archived" : `${book.availableCopies} of ${book.totalCopies} copies available`}</p>
                    <div className="flex flex-wrap gap-2">
                      {manage ? (
                        <>
                          <Button variant="outline" disabled={Boolean(editor) || write.isPending} onClick={() => openEditor(book)}>Edit</Button>
                          <Button variant="outline" disabled={Boolean(editor) || write.isPending} onClick={() => updateBook(book)}>
                            {book.archived ? "Restore" : "Archive"}
                          </Button>
                        </>
                      ) : (
                        <Button disabled={write.isPending || book.availableCopies === 0} onClick={() => reserve(book)}>Reserve</Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {books.data && <Pagination result={books.data} onPage={setPage} label="catalog" />}
          </section>
          <LibraryReservations user={user} />
        </>
      )}
    </section>
  );
}

export const libraryPage: PortalPage = {
  path: "library", label: "Library", icon: LibraryBig, roles: ["student", "staff", "admin"], Component: LibraryPage, module: "library",
};