import { identityRequest } from "@instiora/portal-ui";
import type { ApiRequestOptions } from "@instiora/portal-ui";
import type { AuthUser, IdentityPolicy, OidcProviderName, Role } from "@instiora/shared";
import { useQuery } from "@tanstack/react-query";

export type InviteProvider = OidcProviderName | "any";
export type DeliveryChannel = "print" | "email" | "sms";

export interface IdentityAccount {
  id: string;
  username: string;
  displayName: string;
  email?: string;
  role: Role;
  active: boolean;
}

export interface Invite {
  id: string;
  userId: string;
  username: string;
  email?: string;
  provider: InviteProvider;
  status: "pending" | "consumed" | "revoked" | "expired";
  expiresAt: string;
}

export interface Delivery {
  channel: DeliveryChannel;
  status: "ready" | "sent" | "failed";
  code?: string;
  url?: string;
}

export type InviteInput = { provider?: InviteProvider; delivery: DeliveryChannel; phone?: string };
export type IssuedInvite = { invite: Invite; delivery: Delivery };
type FailedRow = { status: "failed"; error: { code: string; message: string } };
export type BulkInviteResult = { index: number } & (FailedRow | ({ status: "issued" } & IssuedInvite));
export type RegistrationResult = { row: number } & (FailedRow | {
  status: "registered";
  username: string;
  temporaryPassword?: string;
  delivery?: Delivery;
});

export const identityAdminKey = (user: AuthUser) => ["identity", user.id, "admin"] as const;

export function useIdentityAdminQuery<T>(user: AuthUser, path: string) {
  return useQuery({
    queryKey: [...identityAdminKey(user), path],
    queryFn: ({ signal }) => identityRequest<T>(user, path, { signal }),
  });
}

export function writeIdentityAdmin<T>(user: AuthUser, path: string, method: ApiRequestOptions["method"], body?: object) {
  return identityRequest<T>(user, path, { method, body });
}

export const providerLabel = { any: "Any enabled provider", google: "Google", microsoft: "Microsoft" };
export const roleLabel: Record<Role, string> = { admin: "Admin", staff: "Staff", teacher: "Teacher", student: "Student" };

export function inviteProviderOptions(policy: IdentityPolicy) {
  const providers: InviteProvider[] = [];
  if (policy.google.enabled || policy.microsoft.enabled) providers.push("any");
  if (policy.google.enabled) providers.push("google");
  if (policy.microsoft.enabled) providers.push("microsoft");
  return providers.map((value) => ({ value, label: providerLabel[value] }));
}
