import { zodResolver } from "@hookform/resolvers/zod";
import { academicRequest, Button, ErrorNotice, errorMessage, InputField, SelectField, StatusNotice, type SelectOption as Option } from "@instiora/portal-ui";
import type { AcademicPage, AuthUser } from "@instiora/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useForm } from "react-hook-form";
import type { ZodType } from "zod";

export { Metric, SelectField, TablePage } from "@instiora/portal-ui";
export type { SelectOption as Option } from "@instiora/portal-ui";

export const pageLimit = 25;
export const panelClass = "portal-card p-4 sm:p-5";

type Params = Record<string, string | number | undefined>;
const academicKey = (user: AuthUser, ...parts: unknown[]) => ["portal", user.id, "academics", ...parts];

function academicUrl(path: string, params?: Params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  return `/api/academics/${path}${search.size ? `?${search}` : ""}`;
}

export function useAcademicQuery<T>(user: AuthUser, path: string, params?: Params) {
  return useQuery({
    queryKey: academicKey(user, path, params ?? {}),
    queryFn: ({ signal }) => academicRequest<T>(user, academicUrl(path, params), { signal }),
  });
}

export function useCatalog<T>(user: AuthUser, path: string, params?: Params, enabled = true) {
  return useQuery({
    queryKey: academicKey(user, path, "catalog", params ?? {}),
    enabled,
    queryFn: async ({ signal }) => {
      const limit = 100;
      const first = await academicRequest<AcademicPage<T>>(user, academicUrl(path, { ...params, page: 1, limit }), { signal });
      const items = [...first.items];
      for (let page = 2; page <= Math.min(10_000, Math.ceil(first.total / limit)); page++) {
        const next = await academicRequest<AcademicPage<T>>(user, academicUrl(path, { ...params, page, limit }), { signal });
        items.push(...next.items);
      }
      return items;
    },
  });
}

export function useAcademicWrite<T extends object = object>(user: AuthUser, path: string, method: "POST" | "PATCH" | "PUT") {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: T) => academicRequest<unknown>(user, academicUrl(path), { method, body }),
    onSuccess: () => client.invalidateQueries({ queryKey: academicKey(user) }),
  });
}

export function QueryContent<T>({ query, loading, error, children }: {
  query: UseQueryResult<T>;
  loading: string;
  error: string;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return <StatusNotice loading>{loading}</StatusNotice>;
  if (query.isError && query.data === undefined) return <QueryError error={query.error} fallback={error} retry={() => void query.refetch()} />;
  if (query.data === undefined) return null;
  return (
    <>
      {query.isError && <QueryError error={query.error} fallback={error} retry={() => void query.refetch()} />}
      {children(query.data)}
    </>
  );
}

export function QueryError({ error, fallback, retry }: { error: unknown; fallback: string; retry: () => void }) {
  return (
    <ErrorNotice>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span>{errorMessage(error, fallback)}</span>
        <Button variant="outline" onClick={retry}>Retry</Button>
      </div>
    </ErrorNotice>
  );
}

export interface AcademicField {
  name: string;
  label: string;
  type?: "text" | "date" | "time" | "email" | "password" | "tel" | "number";
  options?: Option[];
  optional?: boolean;
  emptyAsNull?: boolean;
  numeric?: boolean;
  step?: string;
  readOnly?: boolean;
  min?: string;
  max?: string;
  onChange?: (value: string, resetField: (name: string) => void) => void;
}

export function AcademicForm({ user, path, method, fields, schema, defaults, submitLabel, successLabel, onCancel, submitDisabled, children }: {
  user: AuthUser;
  path: string;
  method: "POST" | "PATCH" | "PUT";
  fields: AcademicField[];
  schema: ZodType<Record<string, unknown>>;
  defaults?: Record<string, unknown>;
  submitLabel: string;
  successLabel: string;
  onCancel?: () => void;
  submitDisabled?: boolean;
  children?: ReactNode;
}) {
  const form = useForm({ defaultValues: defaults, resolver: zodResolver(schema) });
  const write = useAcademicWrite<Record<string, unknown>>(user, path, method);
  const submit = form.handleSubmit((values) => write.mutate(values, {
    onSuccess: () => { if (method === "POST") form.reset(); },
  }));
  const errors = form.formState.errors;
  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      if (submitDisabled || write.isPending) return;
      write.reset();
      void submit(event);
    }} className="grid gap-4" noValidate autoComplete="off">
      <fieldset disabled={write.isPending} className="grid min-w-0 gap-4 sm:grid-cols-2">
        {fields.map((field) => {
          const registration = form.register(field.name, {
            onChange: field.onChange ? (event) => field.onChange?.(event.target.value, form.resetField) : undefined,
            setValueAs: (value: string) => {
              if (field.optional && !value.trim()) return field.emptyAsNull ? null : undefined;
              return (field.numeric || field.type === "number") && value !== "" ? Number(value) : value;
            },
          });
          const label = field.optional ? `${field.label} (optional)` : field.label;
          const error = errors[field.name]?.message?.toString();
          return field.options
            ? <SelectField key={field.name} label={label} error={error} options={field.options} placeholder="Select an option" required={!field.optional} disabled={field.readOnly} {...registration} />
            : <InputField key={field.name} label={label} error={error} type={field.type ?? "text"} step={field.step} readOnly={field.readOnly} min={field.min} max={field.max}
                autoComplete={field.type === "password" ? "new-password" : undefined} required={!field.optional} {...registration} />;
        })}
      </fieldset>
      {children}
      {write.isError && <ErrorNotice>{errorMessage(write.error, "Changes could not be saved. Try again.")}</ErrorNotice>}
      {write.isSuccess && <StatusNotice>{successLabel}</StatusNotice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={write.isPending || submitDisabled}>{write.isPending ? "Saving…" : submitLabel}</Button>
        {onCancel && <Button variant="outline" disabled={write.isPending} onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}

export const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function dateLabel(date: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${date}T00:00Z`));
}

export function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function retirementLabel(inactiveFrom: string) {
  return `${inactiveFrom <= localDate() ? "Retired" : "Retires"} on ${dateLabel(inactiveFrom)}`;
}

export function startLabel(activeFrom: string) {
  return `${activeFrom <= localDate() ? "Started" : "Starts"} on ${dateLabel(activeFrom)}`;
}
