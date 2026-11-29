import * as Dialog from "@radix-ui/react-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import * as Toast from "@radix-ui/react-toast";
import * as Tooltip from "@radix-ui/react-tooltip";
import { X } from "lucide-react";
import type { ComponentProps, ReactElement, ReactNode } from "react";

export function Avatar({ name }: { name: string }) {
  const words = name.trim().split(/\s+/);
  const initials = [words[0], ...(words.length > 1 ? [words[words.length - 1]] : [])]
    .map((word) => word?.slice(0, 1)).join("").toUpperCase();
  return <span className="portal-avatar" aria-hidden="true">{initials}</span>;
}

export function ProgressBar({ label, tone = "primary", ...props }: Omit<ComponentProps<"progress">, "children" | "className"> & {
  label: string;
  tone?: "primary" | "low" | "inverse";
}) {
  return <progress {...props} aria-label={label} data-tone={tone} className="portal-progress" />;
}

export function PillTabs({ label, tabs, ...props }: ComponentProps<typeof Tabs.Root> & {
  label: string;
  tabs: readonly { value: string; label: string; content: ReactNode; disabled?: boolean }[];
}) {
  return (
    <Tabs.Root {...props}>
      <Tabs.List aria-label={label} className="portal-tabs">
        {tabs.map(({ value, label: tabLabel, disabled }) => (
          <Tabs.Trigger key={value} value={value} disabled={disabled} className="portal-tab">{tabLabel}</Tabs.Trigger>
        ))}
      </Tabs.List>
      {tabs.map(({ value, content }) => <Tabs.Content key={value} value={value} className="portal-tab-panel">{content}</Tabs.Content>)}
    </Tabs.Root>
  );
}

export function PortalDialog({ title, description, trigger, children, placement = "center", ...props }: ComponentProps<typeof Dialog.Root> & {
  title: string;
  description?: string;
  trigger: ReactElement;
  placement?: "center" | "right";
}) {
  return (
    <Dialog.Root {...props}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="portal-dialog-overlay" />
        <Dialog.Content className="portal-dialog" data-placement={placement}
          {...(description ? {} : { "aria-describedby": undefined })}>
          <header className="portal-dialog-heading">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close type="button" className="portal-icon-button" aria-label="Close"><X aria-hidden="true" /></Dialog.Close>
          </header>
          {description && <Dialog.Description className="portal-dialog-description">{description}</Dialog.Description>}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export const TooltipProvider = Tooltip.Provider;

export function PortalTooltip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content sideOffset={6} collisionPadding={8} className="portal-tooltip">{label}</Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  return (
    <Toast.Provider label="Status">
      {children}
      <Toast.Viewport className="portal-toasts" />
    </Toast.Provider>
  );
}

export function PortalToast({ children, ...props }: ComponentProps<typeof Toast.Root>) {
  return (
    <Toast.Root {...props} className="portal-toast">
      <Toast.Description>{children}</Toast.Description>
      <Toast.Close type="button" className="portal-icon-button" aria-label="Dismiss message"><X aria-hidden="true" /></Toast.Close>
    </Toast.Root>
  );
}
