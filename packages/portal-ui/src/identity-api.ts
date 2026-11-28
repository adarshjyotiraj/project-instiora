import type { AuthUser, OidcProviderName, SignInMethodName } from "@instiora/shared";
import { academicRequest, apiRequest, type ApiRequestOptions, type Portal } from "./auth-api";

export interface IdentityOptions {
  instituteName: string;
  passwordLoginEnabled: boolean;
  googleEnabled: boolean;
  microsoftEnabled: boolean;
}

export interface LinkedMethod {
  provider: SignInMethodName;
  email?: string;
  linkedAt?: string;
  enabled: boolean;
}

export interface LinkedMethods {
  methods: LinkedMethod[];
  reauthenticated: boolean;
}

export const methodLabels: Record<SignInMethodName, string> = {
  password: "Password",
  google: "Google",
  microsoft: "Microsoft",
};

const identityBase = "/api/v1/identity";
export const identityOptionsKey = ["identity", "options"] as const;
export const getIdentityOptions = ({ signal }: { signal: AbortSignal }) =>
  apiRequest<IdentityOptions>(`${identityBase}/options`, { signal });

export function identityRequest<T>(user: AuthUser, path: string, options?: ApiRequestOptions) {
  return academicRequest<T>(user, `${identityBase}/${path}`, options);
}

type StartOptions = { portal: Portal } & (
  { inviteCode?: string; link?: never; reauth?: never } |
  { link: true; inviteCode?: never; reauth?: never } |
  { reauth: true; inviteCode?: never; link?: never }
);

export async function startProvider(provider: OidcProviderName, body: StartOptions, user?: AuthUser) {
  const path = `oidc/${provider}/start`;
  const options = { method: "POST", body } as const;
  const result = user
    ? await identityRequest<{ authorizationUrl: string }>(user, path, options)
    : await apiRequest<{ authorizationUrl: string }>(`${identityBase}/${path}`, options);
  window.location.assign(result.authorizationUrl);
}
