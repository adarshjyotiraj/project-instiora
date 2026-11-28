import { Inbox, LifeBuoy } from "lucide-react";
import { NavLink } from "react-router-dom";
import { HelpDesk } from "./help-desk";
import { SupportInbox } from "./support-inbox";
import { useSupportQuery } from "./support-ui";
import type { PortalPage, PortalPageProps } from "./workspace";

const shortcutClass = "relative grid size-11 place-items-center rounded-md text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-muted";

function InboxShortcut({ user }: PortalPageProps) {
  const count = useSupportQuery<{ unreadCount: number }>(user, "/inbox/unread-count", 30_000).data?.unreadCount ?? 0;
  return (
    <NavLink to="/inbox" aria-label={count ? `Inbox, ${count} unread` : "Inbox"} title="Inbox" className={shortcutClass}>
      <Inbox size={20} aria-hidden="true" />
      {count > 0 && <span className="absolute right-0 top-0 min-w-5 rounded-full bg-primary px-1 text-center text-[0.65rem] font-semibold leading-5 text-primary-foreground"
        aria-hidden="true">{count > 99 ? "99+" : count}</span>}
    </NavLink>
  );
}

function HelpDeskShortcut() {
  return (
    <NavLink to="/help-desk" aria-label="Help desk" title="Help desk" className={shortcutClass}>
      <LifeBuoy size={20} aria-hidden="true" />
    </NavLink>
  );
}

export const inboxPage: PortalPage = { path: "inbox", label: "Inbox", icon: Inbox, Component: SupportInbox, Shortcut: InboxShortcut };
export const helpDeskPage: PortalPage = {
  path: "help-desk", label: "Help desk", icon: LifeBuoy, Component: HelpDesk, Shortcut: HelpDeskShortcut, roles: ["student", "teacher", "admin"],
};
