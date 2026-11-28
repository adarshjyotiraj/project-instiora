import type { AuthUser } from "@instiora/shared";

export type Portal = "student" | "staff";

export interface AuthMethods {
  instituteName: string;
  passwordLoginEnabled: boolean;
}

interface Session {
  user: AuthUser;
}

interface ErrorResponse {
  error?: { code?: string; message?: string; requestId?: string };
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly details?: ErrorResponse["error"],
  ) {
    super(details?.message || "The request could not be completed.");
    this.name = "ApiError";
  }
}

async function authRequest<T>(
  path: string,
  method: "GET" | "POST",
  body?: object,
): Promise<T> {
  const response = await fetch(`/api/auth/${path}`, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as ErrorResponse | null;
    throw new ApiError(response.status, payload?.error);
  }

  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.details?.message ? error.details.message : fallback;
}

export const authApi = {
  methods: () => authRequest<AuthMethods>("methods", "GET"),
  me: () => authRequest<Session>("me", "GET"),
  refresh: () => authRequest<Session>("refresh", "POST"),
  login: (body: { identifier: string; password: string; portal: Portal }) =>
    authRequest<Session>("login", "POST", body),
  logout: () => authRequest<void>("logout", "POST"),
  changePassword: (body: { currentPassword: string; newPassword: string }) =>
    authRequest<Session>("change-password", "POST", body),
  forgotPassword: (body: { email: string }) =>
    authRequest<void>("forgot-password", "POST", body),
  resetPassword: (body: { token: string; newPassword: string }) =>
    authRequest<void>("reset-password", "POST", body),
};

async function readSession(): Promise<AuthUser | null> {
  try {
    return (await authApi.me()).user;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return null;
    }
    throw error;
  }
}

async function refreshSession(): Promise<AuthUser> {
  return (await authApi.refresh()).user;
}

export async function restoreSession(): Promise<AuthUser | null> {
  try {
    const currentUser = await readSession();
    if (currentUser) return currentUser;

    if (navigator.locks) {
      return await navigator.locks.request("instiora-auth-refresh", async () =>
        (await readSession()) ?? refreshSession(),
      );
    }
    return await refreshSession();
  } catch (error) {
    if (error instanceof ApiError && (
      error.status === 401 || (error.status === 403 && error.details?.code === "PASSWORD_LOGIN_DISABLED")
    )) {
      return null;
    }
    throw error;
  }
}
