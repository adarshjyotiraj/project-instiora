import { cva, type VariantProps } from "class-variance-authority";
import { clsx, type ClassValue } from "clsx";
import { CircleAlert, Inbox, Info, type LucideIcon } from "lucide-react";
import { forwardRef, useId, type ComponentProps, type ReactNode } from "react";
import { twMerge } from "tailwind-merge";

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const buttonVariants = cva(
  "portal-button inline-flex min-h-11 items-center justify-center gap-2 rounded-control px-4 py-2 text-sm font-bold",
  {
    variants: {
      variant: {
        primary: "bg-primary text-primary-foreground enabled:hover:bg-primary-pressed",
        outline: "border border-control bg-card text-foreground enabled:hover:bg-tile",
        ghost: "bg-transparent text-primary enabled:hover:bg-tile",
        danger: "bg-destructive text-destructive-foreground enabled:hover:bg-destructive-pressed",
      },
    },
    defaultVariants: { variant: "primary" },
  },
);

export function Button({
  className,
  variant,
  type = "button",
  ...props
}: ComponentProps<"button"> & VariantProps<typeof buttonVariants>) {
  return <button className={cn(buttonVariants({ variant }), className)} type={type} {...props} />;
}

type FieldProps = { label: string; error?: string };

function FieldFrame({ label, id, error, children }: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-2">
      <label className="text-sm font-semibold text-foreground" htmlFor={id}>
        {label}
      </label>
      {children}
      {error && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function useFieldAttributes({ id, error, "aria-describedby": description, "aria-invalid": invalid }:
  Pick<ComponentProps<"input">, "id" | "aria-describedby" | "aria-invalid"> & { error?: string }) {
  const generated = useId();
  const fieldId = id ?? generated;
  return {
    id: fieldId,
    "aria-invalid": error ? true : invalid,
    "aria-describedby": [description, error && `${fieldId}-error`].filter(Boolean).join(" ") || undefined,
  };
}

export const InputField = forwardRef<HTMLInputElement, ComponentProps<"input"> & FieldProps>(
  function InputField({ label, error, className, ...props }, ref) {
    const field = useFieldAttributes({ ...props, error });
    return (
      <FieldFrame id={field.id} label={label} error={error}>
        <input {...props} {...field} ref={ref} className={cn("academic-input", className)} />
      </FieldFrame>
    );
  },
);

export const TextAreaField = forwardRef<HTMLTextAreaElement, ComponentProps<"textarea"> & FieldProps>(
  function TextAreaField({ label, error, className, rows = 4, ...props }, ref) {
    const field = useFieldAttributes({ ...props, error });
    return (
      <FieldFrame id={field.id} label={label} error={error}>
        <textarea {...props} {...field} ref={ref} rows={rows} className={cn("academic-input resize-y", className)} />
      </FieldFrame>
    );
  },
);

export interface SelectOption {
  value: string | number;
  label: string;
}

export const SelectField = forwardRef<HTMLSelectElement, ComponentProps<"select"> & FieldProps & {
  options: readonly SelectOption[];
  placeholder?: string;
}>(function SelectField({ label, error, options, placeholder, className, ...props }, ref) {
  const field = useFieldAttributes({ ...props, error });
  return (
    <FieldFrame id={field.id} label={label} error={error}>
      <select {...props} {...field} ref={ref} className={cn("academic-input", className)}>
        {placeholder && <option value="">{placeholder}</option>}
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </FieldFrame>
  );
});

export function ErrorNotice({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="portal-notice portal-error">
      <CircleAlert aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

export function StatusNotice({ children, loading = false }: { children: ReactNode; loading?: boolean }) {
  return (
    <div role="status" className="portal-notice portal-status" data-loading={loading || undefined}>
      <Info aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

export function EmptyState({ children, icon: Icon = Inbox }: { children: ReactNode; icon?: LucideIcon }) {
  return (
    <div role="status" className="portal-empty">
      <span className="portal-icon-tile"><Icon aria-hidden="true" /></span>
      <div>{children}</div>
    </div>
  );
}

export function StatusChip({ status, children }: { status: string; children?: ReactNode }) {
  return <span className="academic-tag" data-status={status}>{children ?? status}</span>;
}

export function Card({ className, ...props }: ComponentProps<"div">) {
  return <div {...props} className={cn("portal-card", className)} />;
}

export function Metric({ label, value, detail, icon: Icon }: {
  label: string; value: ReactNode; detail?: ReactNode; icon?: LucideIcon;
}) {
  return (
    <Card className="relative p-4 sm:p-5">
      <dt className={cn("text-sm font-medium text-muted-foreground", Icon && "pl-14")}>
        {Icon && <span className="portal-icon-tile absolute left-4 top-4 sm:left-5 sm:top-5"><Icon aria-hidden="true" /></span>}
        {label}
      </dt>
      <dd className={cn("mt-2 text-3xl font-bold tabular-nums tracking-tight", Icon && "pl-14")}>{value}</dd>
      {detail && <dd className={cn("mt-1 text-sm text-muted-foreground", Icon && "mt-2 pl-14")}>{detail}</dd>}
    </Card>
  );
}

export const linkClass = "w-fit rounded-sm text-sm font-semibold text-primary underline-offset-4 hover:text-primary-pressed hover:underline";
