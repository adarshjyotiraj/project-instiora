import type { ReactNode } from "react";

export const linkButtonClass = "inline-flex min-h-11 w-fit items-center rounded-md border border-border bg-card px-4 py-2 text-sm font-semibold text-primary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="grid gap-1.5">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
      {children && <p className="max-w-2xl text-sm text-muted-foreground sm:text-base">{children}</p>}
    </header>
  );
}
