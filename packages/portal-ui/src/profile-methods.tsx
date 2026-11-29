import { zodResolver } from "@hookform/resolvers/zod";
import {
  oidcProviderNames, reauthenticatePasswordSchema, type AuthUser, type OidcProviderName, type SignInMethodName,
} from "@instiora/shared";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fingerprint, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { useLocation, useNavigate } from "react-router-dom";
import { LoadState } from "./academic-ui";
import { ApiError, errorMessage, type Portal } from "./auth-api";
import { ChangePassword } from "./auth-forms";
import { Button, ErrorNotice, InputField, StatusNotice } from "./controls";
import { getIdentityOptions, identityOptionsKey, identityRequest, methodLabels, startProvider, type LinkedMethods } from "./identity-api";

type Verification = { password: string } | { provider: OidcProviderName; action: "link" | "reauth" };

const callbackMessages = {
  linked: "Your sign-in method was linked.",
  reauthenticated: "Your sign-in was verified.",
  failed: "The provider could not complete your request. Try again.",
};

export function linkedMethodsOptions(user: AuthUser) {
  return queryOptions({
    queryKey: ["identity", user.id, "methods"] as const,
    queryFn: ({ signal }) => identityRequest<LinkedMethods>(user, "methods", { signal }),
  });
}

export function ProfileMethods({ portal, user, onSession }: { portal: Portal; user: AuthUser; onSession: (user: AuthUser) => void }) {
  const client = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const [callback, setCallback] = useState<keyof typeof callbackMessages>();
  const [selected, setSelected] = useState<SignInMethodName>();
  const methodOptions = linkedMethodsOptions(user);
  const methods = useQuery(methodOptions);
  const options = useQuery({ queryKey: identityOptionsKey, queryFn: getIdentityOptions });
  const passwordForm = useForm({ resolver: zodResolver(reauthenticatePasswordSchema), defaultValues: { password: "" } });

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const outcome = params.get("oidc");
    if (outcome !== "linked" && outcome !== "reauthenticated" && outcome !== "failed") return;
    setCallback(outcome);
    params.delete("oidc");
    void navigate({ pathname: location.pathname, search: params.size ? `?${params}` : "", hash: location.hash }, { replace: true });
  }, [location, navigate]);

  const refreshMethods = () => client.invalidateQueries({ queryKey: methodOptions.queryKey });
  function updateExpiredProof(error: unknown) {
    if (error instanceof ApiError && error.details?.code === "REAUTHENTICATION_REQUIRED") void refreshMethods();
  }

  const verify = useMutation({
    mutationFn: (input: Verification) => {
      if ("password" in input) return identityRequest<void>(user, "reauth/password", { method: "POST", body: input });
      return startProvider(input.provider, input.action === "link" ? { portal, link: true } : { portal, reauth: true }, user);
    },
    onSuccess: async (_, input) => {
      if ("password" in input) {
        passwordForm.reset();
        await refreshMethods();
      }
    },
    onError: updateExpiredProof,
  });
  const remove = useMutation({
    mutationFn: (provider: SignInMethodName) => identityRequest<void>(user, `methods/${provider}`, { method: "DELETE" }),
    onSuccess: async () => {
      setSelected(undefined);
      await refreshMethods();
    },
    onError: updateExpiredProof,
  });

  const data = methods.data;
  const busy = verify.isPending || remove.isPending;
  const password = data?.methods.find(({ provider }) => provider === "password");
  const linkedProviders = oidcProviderNames.filter((provider) => data?.methods.some((method) => method.provider === provider && method.enabled));
  const availableProviders = oidcProviderNames.filter((provider) => options.data?.[`${provider}Enabled`] &&
    !data?.methods.some((method) => method.provider === provider));
  const canRemove = (provider: SignInMethodName) => data?.methods.some((method) => method.provider !== provider && method.enabled);

  return (
    <>
      <section className="academic-card" aria-labelledby="sign-in-methods-heading">
        <h2 id="sign-in-methods-heading" tabIndex={-1} className="campus-card-title">
          {portal === "student" && <span className="portal-icon-tile"><Fingerprint aria-hidden="true" /></span>}Sign-in methods
        </h2>
        {callback === "failed" && <ErrorNotice>{callbackMessages.failed}</ErrorNotice>}
        {callback && callback !== "failed" && <StatusNotice>{callbackMessages[callback]}</StatusNotice>}
        <LoadState busy={methods.isPending} error={methods.error} onRetry={() => void methods.refetch()} label="your sign-in methods" />
        <LoadState busy={options.isPending} error={options.error} onRetry={() => void options.refetch()} label="available providers" />
        {data && (
          <>
            <ul className="campus-sign-in-methods divide-y divide-border" aria-label="Linked sign-in methods">
              {data.methods.map(({ provider, email, enabled }) => (
                <li key={provider} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="campus-method-details min-w-0">
                    {portal === "student" && <span className="portal-icon-tile" aria-hidden="true">
                      {provider === "password" ? <KeyRound /> : <span className="portal-provider-logo" data-provider={provider} />}
                    </span>}
                    <div className="min-w-0">
                      <span className="font-medium">{methodLabels[provider]}</span>
                      <span className="campus-method-status ml-2 text-sm text-muted-foreground" data-enabled={enabled}>{enabled ? "Enabled" : "Disabled"}</span>
                      {email && <p className="break-words text-sm text-muted-foreground">{email}</p>}
                    </div>
                  </div>
                  {canRemove(provider) && (
                    <Button variant="outline" disabled={busy || !data.reauthenticated} onClick={() => {
                      remove.reset();
                      setSelected(provider);
                    }}>Remove {methodLabels[provider]}</Button>
                  )}
                </li>
              ))}
            </ul>
            {selected && data.reauthenticated && (
              <div className="grid gap-2 rounded-md border border-border p-3">
                <p>Remove {methodLabels[selected]} from your sign-in methods?</p>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busy} onClick={() => remove.mutate(selected)}>Confirm removal</Button>
                  <Button variant="outline" disabled={busy} onClick={() => setSelected(undefined)}>Cancel</Button>
                </div>
              </div>
            )}
            {remove.isError && <ErrorNotice>{errorMessage(remove.error, "The sign-in method could not be removed.")}</ErrorNotice>}
            {remove.isSuccess && <StatusNotice>Sign-in method removed.</StatusNotice>}
            {!data.reauthenticated && (user.role === "admin" || availableProviders.length > 0 || data.methods.some(({ provider }) => canRemove(provider))) && (
              <div className="grid gap-3 border-t border-border pt-4">
                <h3 className="font-semibold">Verify your sign-in</h3>
                <p className="text-sm text-muted-foreground">Verify your identity to add or remove sign-in methods.</p>
                {password?.enabled && (
                  <form className="grid gap-2" onSubmit={passwordForm.handleSubmit((values) => { if (!busy) verify.mutate(values); })}>
                    <InputField {...passwordForm.register("password")} label="Verify with your password" type="password" required
                      autoComplete="current-password" disabled={busy} error={passwordForm.formState.errors.password?.message} />
                    <Button className="w-fit" type="submit" disabled={busy}>Verify password</Button>
                  </form>
                )}
                {linkedProviders.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {linkedProviders.map((provider) => (
                      <Button key={provider} variant="outline" disabled={busy} onClick={() => verify.mutate({ provider, action: "reauth" })}>
                        Verify with {methodLabels[provider]}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {verify.isError && <ErrorNotice>{errorMessage(verify.error, "The verification request could not be completed.")}</ErrorNotice>}
            {verify.isSuccess && "password" in verify.variables && data.reauthenticated && <StatusNotice>Your sign-in was verified.</StatusNotice>}
            {availableProviders.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {availableProviders.map((provider) => (
                  <Button key={provider} variant="outline" disabled={busy || !data.reauthenticated} onClick={() => verify.mutate({ provider, action: "link" })}>
                    Link {methodLabels[provider]}
                  </Button>
                ))}
              </div>
            )}
          </>
        )}
      </section>
      {password?.enabled && (
        <section className="academic-card" id="profile-password" tabIndex={-1} aria-label="Password">
          <ChangePassword user={user} onSession={onSession} />
        </section>
      )}
    </>
  );
}
