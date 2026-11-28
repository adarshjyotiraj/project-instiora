import { zodResolver } from "@hookform/resolvers/zod";
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  type AuthUser,
} from "@instiora/shared";
import { useMutation, type UseQueryResult } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { Link, useLocation } from "react-router-dom";
import type { z } from "zod";
import { ApiError, authApi, errorMessage, restoreSession, type AuthMethods, type Portal } from "./auth-api";
import { Button, ErrorNotice, InputField, linkClass, StatusNotice } from "./controls";

const formClass = "grid gap-4";

export function PanelTitle({ children }: { children: string }) {
  return <h2 className="text-3xl font-semibold tracking-tight text-foreground">{children}</h2>;
}

export function portalAllowsUser(portal: Portal, user: AuthUser) {
  return portal === "student"
    ? user.role === "student"
    : user.role === "teacher" || user.role === "admin" || user.role === "staff";
}

export function SignIn({
  portal,
  methods,
  otherPortalSession,
  onSession,
}: {
  portal: Portal;
  methods: UseQueryResult<AuthMethods>;
  otherPortalSession: boolean;
  onSession: (user: AuthUser) => void;
}) {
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
        void methods.refetch();
      }
    },
  });
  const { errors } = form.formState;
  const checking = methods.isPending || methods.isFetching;
  const passwordAvailable = !checking && !methods.isError && methods.data?.passwordLoginEnabled === true;

  return (
    <>
      <PanelTitle>Sign in</PanelTitle>
      <form
        className={formClass}
        noValidate
        onSubmit={form.handleSubmit((values) => {
          if (passwordAvailable && !mutation.isPending) {
            mutation.mutate(values);
          }
        })}
      >
        {checking && <StatusNotice>Checking sign-in availability…</StatusNotice>}
        {!checking && methods.isError && (
          <ErrorNotice>
            <p>Sign-in options could not be loaded.</p>
            <button className={`${linkClass} mt-2`} type="button" onClick={() => void methods.refetch()}>
              Try again
            </button>
          </ErrorNotice>
        )}
        {!checking && !methods.isError && !passwordAvailable && (
          <StatusNotice>Password sign-in is currently disabled.</StatusNotice>
        )}
        {mutation.isError && (
          <ErrorNotice>{errorMessage(mutation.error, "Sign-in failed. Try again.")}</ErrorNotice>
        )}
        {!mutation.isError && otherPortalSession && (
          <ErrorNotice>This account cannot access this portal.</ErrorNotice>
        )}
        <InputField
          {...form.register("identifier")}
          label="Username or email"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          disabled={!passwordAvailable || mutation.isPending}
          error={errors.identifier?.message}
          required
        />
        <InputField
          {...form.register("password")}
          label="Password"
          type="password"
          autoComplete="current-password"
          disabled={!passwordAvailable || mutation.isPending}
          error={errors.password?.message}
          required
        />
        <Button type="submit" disabled={!passwordAvailable || mutation.isPending}>
          {mutation.isPending ? "Signing in…" : "Sign in"}
        </Button>
        {passwordAvailable && (
          <Link to="/forgot-password" className={linkClass}>Forgot password?</Link>
        )}
      </form>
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
      <Link to="/" className={linkClass}>Back to sign in</Link>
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
      <Link to="/" className={linkClass}>Back to sign in</Link>
    </>
  );
}
