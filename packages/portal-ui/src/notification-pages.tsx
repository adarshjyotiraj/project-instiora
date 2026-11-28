import type { AuthUser } from "@instiora/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bell, CircleAlert, Clock3, Megaphone, Wallet } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { LoadState, PageHeading, Pagination } from "./academic-ui";
import { errorMessage } from "./auth-api";
import { Button, ErrorNotice, linkClass } from "./controls";
import { notificationKey, notificationRequest, useNotifications } from "./notification-api";
import type { PortalPage, PortalPageProps } from "./workspace";

const kindIcon = { low_attendance: CircleAlert, installment_upcoming: Clock3, installment_overdue: Wallet, campus_publication: Megaphone };
const notificationDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function NotificationShortcut({ user }: { user: AuthUser }) {
  const data = useNotifications(user, 1, 1).data;
  const count = data?.unreadCount ?? 0;
  return (
    <Link to="/notifications" aria-label={count ? `Notifications, ${count} unread` : "Notifications"}
      className="relative grid size-11 place-items-center rounded-md text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Bell size={20} aria-hidden="true" />
      {count > 0 && <span className="absolute right-0 top-0 min-w-5 rounded-full bg-primary px-1 text-center text-[0.65rem] font-semibold leading-5 text-primary-foreground"
        aria-hidden="true">{count > 99 ? "99+" : count}</span>}
    </Link>
  );
}

function isLocalPage(href: string) {
  return /^\/(?![/\\])[^\\]*$/.test(href);
}

function NotificationCenter({ user }: PortalPageProps) {
  const [page, setPage] = useState(1);
  const notifications = useNotifications(user, page, 20);
  const cache = useQueryClient();
  const read = useMutation({
    mutationFn: (id?: string) => id
      ? notificationRequest(user, `/${id}/read`, { method: "PATCH" })
      : notificationRequest(user, "/read-all", { method: "POST" }),
    onSuccess: () => cache.invalidateQueries({ queryKey: notificationKey(user) }),
  });
  const result = notifications.data;
  return (
    <div className="academic-page">
      <PageHeading title="Notifications" action={(
        <Button variant="outline" disabled={!result?.unreadCount || read.isPending} onClick={() => read.mutate(undefined)}>
          Mark all as read
        </Button>
      )} />
      <LoadState busy={notifications.isPending} error={notifications.error}
        onRetry={() => void notifications.refetch()} label="notifications" />
      {read.isError && <ErrorNotice>{errorMessage(read.error, "Could not update notifications.")}</ErrorNotice>}
      {result && (
        <section className="academic-card" aria-label="Notification list">
          {result.items.length === 0 ? <p className="academic-empty">You have no notifications yet.</p> : (
            <ul className="divide-y divide-border">
              {result.items.map(({ id, kind, href, title, body, createdAt, readAt }) => {
                const Icon = kindIcon[kind] ?? Bell;
                return (
                  <li key={id} className="flex flex-wrap items-start gap-3 py-4">
                    <span className="academic-section-icon"><Icon size={19} aria-hidden="true" /></span>
                    <div className="min-w-48 flex-1">
                      <p className="break-words font-semibold">{title} {!readAt && <span className="academic-tag">Unread</span>}</p>
                      {body && <p className="mt-1 break-words text-sm text-muted-foreground">{body}</p>}
                      <time dateTime={createdAt} className="mt-1 block text-xs text-muted-foreground">{notificationDate.format(new Date(createdAt))}</time>
                      {isLocalPage(href) && <Link className={`${linkClass} academic-link mt-1`} to={href} onClick={() => {
                        if (!readAt && !read.isPending) read.mutate(id);
                      }}>View details<span className="sr-only"> for {title}</span></Link>}
                    </div>
                    {!readAt && <Button variant="outline" aria-label={`Mark ${title} as read`} disabled={read.isPending}
                      onClick={() => read.mutate(id)}>Mark as read</Button>}
                  </li>
                );
              })}
            </ul>
          )}
          <Pagination label="notifications" result={result} onPage={setPage} />
        </section>
      )}
    </div>
  );
}

export const notificationsPage: PortalPage = {
  path: "notifications", label: "Notifications", icon: Bell, Component: NotificationCenter, Shortcut: NotificationShortcut,
};
