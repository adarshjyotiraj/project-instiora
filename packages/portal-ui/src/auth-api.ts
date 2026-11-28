import type { AuthUser } from "@instiora/shared";

export type Portal = "student" | "staff";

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

export interface ApiRequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: object;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

async function apiResponse(
  path: string,
  { method = "GET", body, signal, headers }: ApiRequestOptions = {},
): Promise<Response> {
  const response = await fetch(path, {
    method,
    signal,
    credentials: "same-origin",
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as ErrorResponse | null;
    throw new ApiError(response.status, payload?.error);
  }

  return response;
}

export async function apiRequest<T>(path: string, options?: ApiRequestOptions): Promise<T> {
  const response = await apiResponse(path, options);
  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

function authRequest<T>(path: string, method: "GET" | "POST", body?: object): Promise<T> {
  return apiRequest<T>(`/api/auth/${path}`, { method, body });
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.details?.message ? error.details.message : fallback;
}

export const authApi = {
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

export const academicSessionChangeEvent = "instiora-academic-session-changed";

async function sendAcademicRequest<T>(user: AuthUser, request: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (!(error instanceof ApiError) || error.details?.code !== "UNAUTHENTICATED") throw error;
    signal?.throwIfAborted();
    const restored = await restoreSession();
    if (restored?.id !== user.id || restored.role !== user.role || restored.mustChangePassword) throw error;
    return request();
  }
}

async function authenticatedRequest<T>(
  user: AuthUser, options: ApiRequestOptions | undefined, request: (options: ApiRequestOptions) => Promise<T>,
): Promise<T> {
  const actorOptions = { ...options, headers: { ...options?.headers, "X-Instiora-Actor": `${user.id}:${user.role}` } };
  try {
    return await sendAcademicRequest(user, () => request(actorOptions), options?.signal);
  } catch (error) {
    if (error instanceof ApiError && ["SESSION_CHANGED", "UNAUTHENTICATED", "PASSWORD_CHANGE_REQUIRED"].includes(error.details?.code ?? "")) {
      window.dispatchEvent(new Event(academicSessionChangeEvent));
    }
    throw error;
  }
}

export function academicRequest<T>(user: AuthUser, path: string, options?: ApiRequestOptions): Promise<T> {
  return authenticatedRequest(user, options, (actorOptions) => apiRequest<T>(path, actorOptions));
}

export async function academicDownload(user: AuthUser, path: string, filename: string) {
  const response = await authenticatedRequest(user, undefined, (options) => apiResponse(path, options));
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
