import type { AcademicPage, AuthUser } from "@instiora/shared";
import { useQuery } from "@tanstack/react-query";
import { academicRequest, type ApiRequestOptions } from "./auth-api";

export interface PortalNotification {
  id: string;
  kind: "low_attendance" | "installment_upcoming" | "installment_overdue" | "campus_publication";
  title: string;
  body?: string;
  href: string;
  createdAt: string;
  readAt: string | null;
}

export type NotificationPage = AcademicPage<PortalNotification> & { unreadCount: number };

export interface NotificationSettings {
  emailEnabled: boolean;
  pushAvailable: boolean;
  vapidPublicKey: string | null;
  pushSubscribed: boolean;
}

export const notificationKey = (user: AuthUser) => ["notifications", user.id] as const;

export function notificationRequest<T>(user: AuthUser, path = "", options?: ApiRequestOptions) {
  return academicRequest<T>(user, `/api/v1/notifications${path}`, options);
}

export function useNotifications(user: AuthUser, page: number, limit: number) {
  return useQuery({
    queryKey: [...notificationKey(user), "list", page, limit],
    queryFn: ({ signal }) => notificationRequest<NotificationPage>(user, `?page=${page}&limit=${limit}`, { signal }),
    refetchInterval: 30_000,
    staleTime: 10_000,
  });
}
