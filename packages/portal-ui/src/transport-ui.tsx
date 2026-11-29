import type { AcademicPage, AuthUser } from "@instiora/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { LoadState, Pagination } from "./academic-ui";
import { academicRequest, errorMessage } from "./auth-api";
import { CampusSelect } from "./communication-pages";
import { Button, ErrorNotice, StatusNotice } from "./controls";

const transportKey = (user: AuthUser) => ["portal", user.id, user.role, "transport"] as const;
const base = "/api/v1/campus/transport";

export function useTransportQuery<T>(user: AuthUser, resource: string, params: Record<string, string | number> = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== "") query.set(key, String(value));
  }
  const path = `${base}/${resource}${query.size ? `?${query}` : ""}`;
  return useQuery({ queryKey: [...transportKey(user), path], queryFn: ({ signal }) => academicRequest<T>(user, path, { signal }) });
}

export function useTransportWrite(user: AuthUser, path: string, method: "POST" | "PATCH" | "PUT", onSaved: () => void) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (body: object) => academicRequest(user, `${base}/${path}`, { body, method }),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: transportKey(user) });
      onSaved();
    },
  });
}

export function TransportList<Row extends { id: string }>({ user, resource, search, singular, empty, render }: {
  user: AuthUser; resource: string; search?: string; singular: string; empty: string; render: (row: Row) => ReactNode;
}) {
  const [page, setPage] = useState(1);
  const query = useTransportQuery<AcademicPage<Row>>(user, resource, { page, q: search ?? "" });
  return (
    <>
      <LoadState busy={query.isPending} error={query.error} label={singular} onRetry={() => void query.refetch()} />
      {query.data && (
        <>
          {query.data.items.length > 0 ? <ul className="grid gap-3">{query.data.items.map((row) => <li key={row.id}>{render(row)}</li>)}</ul>
            : <StatusNotice>{empty}</StatusNotice>}
          <Pagination result={query.data} onPage={setPage} label={singular} />
        </>
      )}
    </>
  );
}

export function TransportRecordPicker<Row extends { id: string; active: boolean }>({ user, resource, label, value, onChange, format, current, error }: {
  user: AuthUser; resource: string; label: string; value: string; onChange: (value: string) => void;
  format: (row: Row) => string; current?: string; error?: string;
}) {
  const [page, setPage] = useState(1);
  const query = useTransportQuery<AcademicPage<Row>>(user, resource, { page });
  const choices = query.data?.items.filter(({ active }) => active) ?? [];
  return (
    <div className="grid gap-2">
      <CampusSelect label={label} value={value} onChange={(event) => onChange(event.currentTarget.value)} aria-invalid={Boolean(error)}>
        <option value="">Choose {label.toLowerCase()}</option>
        {value && !choices.some(({ id }) => id === value) && <option value={value}>{current ?? `Selected ${label.toLowerCase()}`}</option>}
        {choices.map((row) => <option value={row.id} key={row.id}>{format(row)}</option>)}
      </CampusSelect>
      {error && <ErrorNotice>{error}</ErrorNotice>}
      <LoadState busy={query.isPending} error={query.error} label={label.toLowerCase()} onRetry={() => void query.refetch()} />
      {query.data && choices.length === 0 && <StatusNotice>No active {label.toLowerCase()} options on this page.</StatusNotice>}
      {query.data && <Pagination result={query.data} onPage={setPage} label={`${label.toLowerCase()} options`} />}
    </div>
  );
}

export function TransportFormActions({ label, busy, error, onCancel, disabled }: {
  label: string; busy: boolean; error: unknown; onCancel: () => void; disabled?: boolean;
}) {
  return (
    <>
      {error != null && <ErrorNotice>{errorMessage(error, "Could not save transport changes.")}</ErrorNotice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || disabled}>{busy ? "Saving…" : label}</Button>
        <Button variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
      </div>
    </>
  );
}
