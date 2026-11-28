import { Button, ErrorNotice, errorMessage, identityOptionsKey, InputField, StatusNotice } from "@instiora/portal-ui";
import { identityPolicySchema, roles, type AuthUser, type IdentityPolicy, type Role } from "@instiora/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ComponentProps, type FormEvent } from "react";
import { identityAdminKey, roleLabel, writeIdentityAdmin } from "./identity-admin-data";
import { panelClass } from "./staff-ui";

function Choice({ label, ...props }: ComponentProps<"input"> & { label: string }) {
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
      <input {...props} type="checkbox" className="size-4 accent-primary" />{label}
    </label>
  );
}

function toList(value: FormDataEntryValue | null) {
  return String(value ?? "").split(/[,\s]+/).filter(Boolean);
}

export function PolicyForm({ user, policy }: { user: AuthUser; policy: IdentityPolicy }) {
  const client = useQueryClient();
  const [validationError, setValidationError] = useState<string>();
  const save = useMutation({
    mutationFn: (body: IdentityPolicy) => writeIdentityAdmin<IdentityPolicy>(user, "policy", "PUT", body),
    onSuccess: (updated) => {
      client.setQueryData([...identityAdminKey(user), "policy"], updated);
      return client.invalidateQueries({ queryKey: identityOptionsKey });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const candidate = identityPolicySchema.safeParse({
      passwordLoginEnabled: form.has("password"),
      google: { enabled: form.has("google") },
      microsoft: { enabled: form.has("microsoft"), allowedTenantIds: toList(form.get("tenants")) },
      allowedEmailDomains: toList(form.get("domains")),
      personalEmailRoles: form.getAll("personalEmailRoles"),
      inviteTtlDays: Number(form.get("inviteTtlDays")),
    });
    save.reset();
    if (!candidate.success) {
      const issue = candidate.error.issues[0];
      const label = issue?.path.includes("allowedTenantIds") ? "Microsoft tenant IDs" : issue?.path[0] === "allowedEmailDomains" ? "Allowed email domains" : "Sign-in policy";
      setValidationError(`${label}. ${issue?.message ?? "Check the values and try again."}`);
      return;
    }
    setValidationError(undefined);
    save.mutate(candidate.data);
  }

  return (
    <section className={`${panelClass} grid gap-4`} aria-labelledby="identity-policy-heading">
      <h2 id="identity-policy-heading" className="text-lg font-semibold">Sign-in policy</h2>
      <form className="grid gap-4" onSubmit={submit}>
        <fieldset disabled={save.isPending} className="grid gap-4">
          <fieldset>
            <legend className="text-sm font-semibold">Enabled sign-in methods</legend>
            <div className="flex flex-wrap gap-x-5">
              <Choice name="password" label="Password" defaultChecked={policy.passwordLoginEnabled} />
              <Choice name="google" label="Google" defaultChecked={policy.google.enabled} />
              <Choice name="microsoft" label="Microsoft" defaultChecked={policy.microsoft.enabled} />
            </div>
          </fieldset>
          <InputField label="Microsoft tenant IDs" name="tenants" defaultValue={policy.microsoft.allowedTenantIds.join(", ")}
            placeholder="Separate tenant IDs with commas" autoCapitalize="none" spellCheck={false} />
          <InputField label="Allowed email domains" name="domains" defaultValue={policy.allowedEmailDomains.join(", ")}
            placeholder="college.edu, alumni.college.edu" autoCapitalize="none" spellCheck={false} />
          <fieldset>
            <legend className="text-sm font-semibold">Roles allowed to use other email domains</legend>
            <div className="flex flex-wrap gap-x-5">
              {roles.map((role: Role) => <Choice key={role} name="personalEmailRoles" value={role} label={roleLabel[role]}
                defaultChecked={policy.personalEmailRoles.includes(role)} />)}
            </div>
          </fieldset>
          <InputField label="Invite lifetime in days" name="inviteTtlDays" type="number" min={1} max={30} required defaultValue={policy.inviteTtlDays} />
        </fieldset>
        {validationError && <ErrorNotice>{validationError}</ErrorNotice>}
        {save.isError && <ErrorNotice>{errorMessage(save.error, "The sign-in policy could not be saved.")}</ErrorNotice>}
        {save.isSuccess && <StatusNotice>Sign-in policy saved.</StatusNotice>}
        <Button type="submit" className="w-fit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save sign-in policy"}</Button>
      </form>
    </section>
  );
}
