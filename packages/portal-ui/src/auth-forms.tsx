import { zodResolver } from "@hookform/resolvers/zod";
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  oidcProviderNames,
  resetPasswordSchema,
  type AuthUser,
  type OidcProviderName,
} from "@instiora/shared";
import { useMutation, type UseQueryResult } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Ticket } from "lucide-react";
import { useId, useState } from "react";
import { useForm } from "react-hook-form";
import { Link, useLocation } from "react-router-dom";
import type { z } from "zod";
import { ApiError, authApi, errorMessage, restoreSession, type Portal } from "./auth-api";
import { Button, ErrorNotice, InputField, linkClass, StatusNotice } from "./controls";
import { methodLabels, startProvider, type IdentityOptions } from "./identity-api";

const formClass = "grid gap-4";

export function PanelTitle({ children }: { children: string }) {
  return <h2 className="portal-panel-title">{children}</h2>;
}

export function portalAllowsUser(portal: Portal, user: AuthUser) {
  return portal === "student"
    ? user.role === "student"
    : user.role === "teacher" || user.role === "admin" || user.role === "staff";
}

export function SignIn({
  portal,
  options,
  invite,
  otherPortalSession,
  onSession,
  onReturnToPortal,
}: {
  portal: Portal;
  options: UseQueryResult<IdentityOptions>;
  invite: { code: string; setCode: (code: string) => void };
  otherPortalSession: boolean;
  onSession: (user: AuthUser) => void;
  onReturnToPortal?: () => void;
}) {
  const { search } = useLocation();
  const callback = new URLSearchParams(search).get("oidc");
  const [enterInvite, setEnterInvite] = useState(false);
  const inviteField = useId();
  const showInvite = enterInvite || Boolean(invite.code);
  const form = useForm<z.input<typeof loginSchema>>({
    resolver: zodResolver(loginSchema),
    defaultValues: { identifier: "", password: "" },
  });
  const mutation = useMutation({
    mutationFn: async (formData: z.input<typeof loginSchema>) => {
      const { user } = await authApi.login({ ...formData, portal });
      if (!portalAllowsUser(portal, user)) {
        throw new ApiError(403, { message: "This account cannot access this portal." });
      }
      return user;
    },
    onSuccess: onSession,
    onError: (error) => {
      if (error instanceof ApiError && error.details?.code === "PASSWORD_LOGIN_DISABLED") {
        void options.refetch();
      }
    },
  });
  const providerStart = useMutation({
    mutationFn: (provider: OidcProviderName) => startProvider(provider, {
      portal,
      ...(invite.code.trim() ? { inviteCode: invite.code.trim() } : {}),
    }),
  });
  const { errors } = form.formState;
  const checking = options.isPending || options.isFetching;
  const available = checking || options.isError ? undefined : options.data;
  const providers = oidcProviderNames.filter((provider) => available?.[`${provider}Enabled`]);
  const busy = mutation.isPending || providerStart.isPending;
  const showPassword = available?.passwordLoginEnabled && !onReturnToPortal;

  return (
    <>
      <header className="portal-login-heading">
        <PanelTitle>Sign in</PanelTitle>
        <p className="portal-login-note">{portal === "student" ? "A new day to learn something great." : "Sign in to manage your college day."}</p>
      </header>
      {checking && <StatusNotice loading>Checking sign-in availability…</StatusNotice>}
      {!checking && options.isError && (
        <ErrorNotice>
          <p>Sign-in options could not be loaded.</p>
          <button className={`${linkClass} mt-2`} type="button" onClick={() => void options.refetch()}>Try again</button>
        </ErrorNotice>
      )}
      {available && !available.passwordLoginEnabled && !providers.length && (
        <StatusNotice>No sign-in methods are currently available.</StatusNotice>
      )}
      {callback === "failed" && <ErrorNotice>Not registered. Contact your admin or use your invite link.</ErrorNotice>}
      {(callback === "signed-in" || providerStart.isError) && (
        <ErrorNotice>Provider sign-in could not be completed. Try again.</ErrorNotice>
      )}
      {mutation.isError && <ErrorNotice>{errorMessage(mutation.error, "Sign-in failed. Try again.")}</ErrorNotice>}
      {!mutation.isError && !callback && otherPortalSession && <ErrorNotice>This account cannot access this portal.</ErrorNotice>}
      {providers.length > 0 && (
        <div className="portal-providers">
          <div id={inviteField} hidden={!showInvite}>
            {showInvite && <InputField label="Invite code" name="inviteCode" value={invite.code} onChange={(event) => {
              setEnterInvite(true);
              invite.setCode(event.target.value);
            }} placeholder="Optional" autoFocus={enterInvite} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy} />}
          </div>
          {providers.map((provider) => (
            <Button key={provider} variant="outline" className="portal-provider" disabled={busy} onClick={() => providerStart.mutate(provider)}>
              <span className="portal-provider-logo" data-provider={provider} aria-hidden="true" />
              {providerStart.isPending && providerStart.variables === provider
                ? `Opening ${methodLabels[provider]}…`
                : `Continue with ${methodLabels[provider]}`}
            </Button>
          ))}
        </div>
      )}
      {showPassword && providers.length > 0 && <p className="portal-method-divider">or</p>}
      {showPassword && (
        <form className={formClass} noValidate onSubmit={form.handleSubmit((values) => {
          if (!busy) mutation.mutate(values);
        })}>
          <InputField
            {...form.register("identifier")}
            label="Username or email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            disabled={busy}
            error={errors.identifier?.message}
            required
          />
          <InputField
            {...form.register("password")}
            label="Password"
            type="password"
            autoComplete="current-password"
            disabled={busy}
            error={errors.password?.message}
            required
          />
          <Button className="portal-sign-in" type="submit" disabled={busy}>
            {mutation.isPending ? "Signing in…" : "Sign in"}<ArrowRight aria-hidden="true" />
          </Button>
          <Link to="/forgot-password" className={linkClass}>Forgot password?</Link>
        </form>
      )}
      {providers.length > 0 && !showInvite && (
        <button className={`portal-invite-link ${linkClass}`} type="button" aria-expanded={showInvite} aria-controls={inviteField}
          onClick={() => setEnterInvite(true)}><Ticket aria-hidden="true" />I have an invite</button>
      )}
      {onReturnToPortal && <Button variant="outline" disabled={busy} onClick={onReturnToPortal}>Return to portal</Button>}
    </>
  );
}

export function ChangePassword({
  user,
  onSession,
}: {
  user: AuthUser;
  onSession: (user: AuthUser) => void;
}) {
  const form = useForm<z.input<typeof changePasswordSchema>>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: "", newPassword: "" },
  });
  const mutation = useMutation({
    mutationFn: async (values: z.input<typeof changePasswordSchema>) => {
      try {
        return (await authApi.changePassword(values)).user;
      } catch (error) {
        if (!(error instanceof ApiError) || error.details?.code !== "UNAUTHENTICATED") {
          throw error;
        }

        const refreshedUser = await restoreSession();
        if (refreshedUser?.id !== user.id) {
          throw new ApiError(401, { message: "Your session changed. Sign in again to continue." });
        }
        return (await authApi.changePassword(values)).user;
      }
    },
    onSuccess: (nextUser) => {
      form.reset();
      onSession(nextUser);
    },
  });
  const { errors } = form.formState;

  return (
    <>
      <PanelTitle>Change your password</PanelTitle>
      {user.mustChangePassword && (
        <p className="text-sm text-muted-foreground">Set a new password to continue to your portal.</p>
      )}
      <form className={formClass} noValidate onSubmit={form.handleSubmit((values) => mutation.mutate(values))}>
        {mutation.isError && (
          <ErrorNotice>{errorMessage(mutation.error, "Your password could not be changed. Try again.")}</ErrorNotice>
        )}
        {mutation.isSuccess && <StatusNotice>Your password was updated.</StatusNotice>}
        <InputField
          {...form.register("currentPassword")}
          label="Current password"
          type="password"
          autoComplete="current-password"
          error={errors.currentPassword?.message}
          required
        />
        <InputField
          {...form.register("newPassword")}
          label="New password"
          type="password"
          autoComplete="new-password"
          error={errors.newPassword?.message}
          required
        />
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? "Changing password…" : "Change password"}
        </Button>
      </form>
    </>
  );
}

export function ForgotPassword() {
  const form = useForm<z.input<typeof forgotPasswordSchema>>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: "" },
  });
  const mutation = useMutation({ mutationFn: authApi.forgotPassword });

  return (
    <>
      <PanelTitle>Reset your password</PanelTitle>
      {mutation.isSuccess ? (
        <StatusNotice>If an account exists for that email, a password reset link will be sent.</StatusNotice>
      ) : (
        <form className={formClass} noValidate onSubmit={form.handleSubmit((values) => mutation.mutate(values))}>
          {mutation.isError && (
            <ErrorNotice>{errorMessage(mutation.error, "The reset request could not be sent. Try again.")}</ErrorNotice>
          )}
          <InputField
            {...form.register("email")}
            label="Email address"
            type="email"
            autoComplete="email"
            error={form.formState.errors.email?.message}
            required
          />
          <Button type="submit" disabled={mutation.isPending}>
            {mutation.isPending ? "Sending…" : "Send reset link"}
          </Button>
        </form>
      )}
      <Link to="/" className={`portal-back-link ${linkClass}`}><ArrowLeft aria-hidden="true" />Back to sign in</Link>
    </>
  );
}

export function ResetPassword({ onReset }: { onReset: () => Promise<void> }) {
  const { hash } = useLocation();
  const token = new URLSearchParams(hash.slice(1)).get("token") ?? "";
  return <ResetPasswordForm key={token} token={token} onReset={onReset} />;
}

function ResetPasswordForm({ token, onReset }: { token: string; onReset: () => Promise<void> }) {
  const form = useForm<z.input<typeof resetPasswordSchema>>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { token, newPassword: "" },
  });
  const mutation = useMutation({ mutationFn: authApi.resetPassword, onSuccess: onReset });
  const { errors } = form.formState;
  const invalidLink = !token || Boolean(errors.token) ||
    (mutation.error instanceof ApiError && mutation.error.details?.code === "INVALID_RESET_TOKEN");

  return (
    <>
      <PanelTitle>Set a new password</PanelTitle>
      {mutation.isSuccess && <StatusNotice>Your password was updated. You can sign in now.</StatusNotice>}
      {invalidLink && (
        <>
          <ErrorNotice>This password reset link is invalid or expired.</ErrorNotice>
          <Link to="/forgot-password" className={linkClass}>Request a new link</Link>
        </>
      )}
      {!invalidLink && !mutation.isSuccess && (
        <form className={formClass} noValidate onSubmit={form.handleSubmit((values) => mutation.mutate(values))}>
          {mutation.isError && (
            <ErrorNotice>{errorMessage(mutation.error, "Your password could not be reset. Try again.")}</ErrorNotice>
          )}
          <InputField
            {...form.register("newPassword")}
            label="New password"
            type="password"
            autoComplete="new-password"
            error={errors.newPassword?.message}
            required
          />
          <Button type="submit" disabled={mutation.isPending}>
            {mutation.isPending ? "Resetting password…" : "Reset password"}
          </Button>
        </form>
      )}
      <Link to="/" className={`portal-back-link ${linkClass}`}><ArrowLeft aria-hidden="true" />Back to sign in</Link>
    </>
  );
}
