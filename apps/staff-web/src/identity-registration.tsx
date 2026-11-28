import { Button, ErrorNotice, errorMessage, InputField, StatusNotice } from "@instiora/portal-ui";
import type { AuthUser, IdentityPolicy } from "@instiora/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { CopyValue, DeliveryField, InviteDelivery, ProviderField } from "./identity-admin-controls";
import { identityAdminKey, inviteProviderOptions, writeIdentityAdmin, type DeliveryChannel, type InviteProvider, type RegistrationResult } from "./identity-admin-data";
import { panelClass, SelectField } from "./staff-ui";

type Credentials = "none" | "temporary_password" | "invite";

export function IdentityRegistration({ user, policy }: { user: AuthUser; policy: IdentityPolicy }) {
  const client = useQueryClient();
  const csvId = useId();
  const [csv, setCsv] = useState("");
  const [fileError, setFileError] = useState<string>();
  const [credentials, setCredentials] = useState<Credentials>("none");
  const [provider, setProvider] = useState<InviteProvider>("any");
  const [delivery, setDelivery] = useState<DeliveryChannel>("print");
  const registration = useMutation({
    mutationFn: () => writeIdentityAdmin<{ results: RegistrationResult[] }>(user, "admin/registration/csv", "POST", {
      csv,
      credentials,
      ...(credentials === "invite" ? { provider, delivery } : {}),
    }),
    onSuccess: () => client.invalidateQueries({ queryKey: identityAdminKey(user) }),
  });
  const results = registration.data?.results;
  const registered = results?.filter((result) => result.status === "registered").length ?? 0;

  async function readFile(file: File) {
    setFileError(undefined);
    if (file.size > 200_000) {
      setFileError("Choose a CSV file no larger than 200 KB.");
      return;
    }
    try { setCsv(await file.text()); }
    catch { setFileError("The file could not be read."); }
  }

  return (
    <section className={`${panelClass} grid gap-4`} aria-labelledby="identity-registration-heading">
      <div className="grid gap-1">
        <h2 id="identity-registration-heading" className="text-lg font-semibold">Register accounts by CSV</h2>
        <p className="text-sm text-muted-foreground">Register up to 100 accounts at a time. Include <code>username</code> and <code>displayName</code> in the header.</p>
        <p className="text-sm text-muted-foreground">Optional columns are <code>email</code>, <code>role</code>, <code>admissionNumber</code>, <code>batchId</code>, and <code>phone</code>. A blank role defaults to student.</p>
      </div>
      <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); registration.mutate(); }}>
        <fieldset className="grid gap-4" disabled={registration.isPending}>
          <InputField label="Upload a CSV file" type="file" accept=".csv,text/csv" error={fileError} onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void readFile(file);
          }} />
          <div className="grid gap-2">
            <label htmlFor={csvId} className="text-sm font-medium">CSV data</label>
            <textarea id={csvId} className="min-h-28 w-full rounded-md border border-border bg-card p-3 font-mono text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              value={csv} maxLength={200_000} placeholder="username,displayName,email" onChange={(event) => setCsv(event.target.value)} required />
          </div>
          <SelectField label="Credentials" value={credentials} onChange={(event) => setCredentials(event.target.value as Credentials)} options={[
            { value: "none", label: "Register without credentials" },
            ...(policy.passwordLoginEnabled ? [{ value: "temporary_password", label: "Generate temporary passwords" }] : []),
            ...(inviteProviderOptions(policy).length ? [{ value: "invite", label: "Issue invitations" }] : []),
          ]} />
          {credentials === "invite" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <ProviderField policy={policy} value={provider} onChange={setProvider} />
              <DeliveryField value={delivery} onChange={setDelivery} />
              {delivery === "email" && <p className="text-sm text-muted-foreground">Include an email for each recipient.</p>}
              {delivery === "sms" && <p className="text-sm text-muted-foreground">Include each recipient’s international phone number in the phone column.</p>}
            </div>
          )}
        </fieldset>
        {registration.isError && <ErrorNotice>{errorMessage(registration.error, "Accounts could not be registered.")}</ErrorNotice>}
        <Button type="submit" className="w-fit" disabled={registration.isPending || !csv.trim()}>{registration.isPending ? "Registering…" : "Register accounts"}</Button>
      </form>
      {results && (
        <div className="grid gap-3">
          <StatusNotice>{registered} registered. {results.length - registered} failed.</StatusNotice>
          <ul className="grid gap-3" aria-label="CSV registration results">
            {results.map((result) => <li key={result.row} className="grid gap-2 border-t border-border pt-2">
              <span className="font-medium">Row {result.row}{result.status === "registered" && ` · ${result.username}`}</span>
              {result.status === "failed" ? <ErrorNotice>{result.error.message}</ErrorNotice> : <>
                {result.temporaryPassword && <CopyValue label="Temporary password" value={result.temporaryPassword} />}
                {result.delivery && <InviteDelivery delivery={result.delivery} />}
              </>}
            </li>)}
          </ul>
        </div>
      )}
    </section>
  );
}
