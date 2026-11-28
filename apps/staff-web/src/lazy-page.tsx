import { Button, ErrorNotice, StatusNotice } from "@instiora/portal-ui";
import type { PortalPageProps } from "@instiora/portal-ui";
import { Component, lazy, Suspense } from "react";
import type { ComponentType, ReactNode } from "react";

class StaffPageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="grid gap-3">
        <ErrorNotice>This staff page could not load.</ErrorNotice>
        <Button className="w-fit" variant="outline" onClick={() => window.location.reload()}>Reload page</Button>
      </div>
    );
  }
}

export function lazyStaffPage(load: () => Promise<{ default: ComponentType<PortalPageProps> }>) {
  const Page = lazy(load);

  return function LazyStaffPage(props: PortalPageProps) {
    return (
      <StaffPageBoundary>
        <Suspense fallback={<StatusNotice>Loading staff page…</StatusNotice>}>
          <Page {...props} />
        </Suspense>
      </StaffPageBoundary>
    );
  };
}
