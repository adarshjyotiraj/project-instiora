import { LifeBuoy, Mail } from "lucide-react";
import { NavLink } from "react-router-dom";
import { HelpDesk } from "./help-desk";
import { PortalTooltip } from "./primitives";
import { SupportInbox } from "./support-inbox";
import { useSupportQuery } from "./support-ui";
import type { PortalPage, PortalPageProps } from "./workspace";

function InboxShortcut({ user }: PortalPageProps) {
  const count = useSupportQuery<{ unreadCount: number }>(user, "/inbox/unread-count", 30_000).data?.unreadCount ?? 0;
  return (
    <PortalTooltip label="Inbox">
      <NavLink to="/inbox" aria-label={count ? `Inbox, ${count} unread` : "Inbox"} className="portal-shortcut">
        <Mail aria-hidden="true" />
        {count > 0 && <span className="portal-unread-badge"
          aria-hidden="true">{count > 99 ? "99+" : count}</span>}
      </NavLink>
    </PortalTooltip>
  );
}

function HelpDeskShortcut() {
  return (
    <PortalTooltip label="Help desk">
      <NavLink to="/help-desk" aria-label="Help desk" className="portal-shortcut">
        <LifeBuoy aria-hidden="true" />
      </NavLink>
    </PortalTooltip>
  );
}

export const inboxPage: PortalPage = { path: "inbox", label: "Inbox", icon: Mail, Component: SupportInbox, Shortcut: InboxShortcut };
export const helpDeskPage: PortalPage = {
  path: "help-desk", label: "Help desk", icon: LifeBuoy, Component: HelpDesk, Shortcut: HelpDeskShortcut, roles: ["student", "teacher", "admin"],
};
