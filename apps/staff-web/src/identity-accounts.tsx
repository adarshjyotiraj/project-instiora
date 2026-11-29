import { ApiError, Button, ErrorNotice, errorMessage, InputField, methodLabels, StatusNotice, type LinkedMethods } from "@instiora/portal-ui";
import { normalizedEmailSchema, roleChangeSchema, type AcademicPage, type AuthUser, type IdentityPolicy, type SignInMethodName } from "@instiora/shared";
import { useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { z } from "zod";
import { CopyValue, DeliveryField, InviteDelivery, PhoneField, ProviderField } from "./identity-admin-controls";
import {
  identityAdminKey, inviteProviderOptions, roleLabel, useIdentityAdminQuery, writeIdentityAdmin,
  type BulkInviteResult, type DeliveryChannel, type IdentityAccount, type InviteProvider, type IssuedInvite,
} from "./identity-admin-data";
import { panelClass, QueryContent, SelectField, TablePage } from "./staff-ui";

interface IdentityAdminProps { user: AuthUser; policy: IdentityPolicy }

const roleOptions = roleChangeSchema.shape.role.options.map((value) => ({ value, label: roleLabel[value] }));

function AccountMethods({ user, account, query }: { user: AuthUser; account: IdentityAccount; query: UseQueryResult<LinkedMethods> }) {
  const path = `admin/users/${account.id}/methods`;
  const [selected, setSelected] = useState<SignInMethodName>();
  const unlink = useMutation({
    mutationFn: (provider: SignInMethodName) => writeIdentityAdmin<void>(user, `${path}/${provider}`, "DELETE"),
    onSuccess: async () => {
      setSelected(undefined);
      await query.refetch();
    },
    onError: () => { void query.refetch(); },
  });

  return (
    <div className="grid gap-3">
      <h3 className="font-semibold">Linked sign-in methods</h3>
      <QueryContent query={query} loading="Loading linked methods…" error="Linked methods could not be loaded.">
        {({ methods, reauthenticated }) => (
          <>
            {methods.length ? (
              <ul className="divide-y divide-border">
                {methods.map(({ provider, enabled, email }) => (
                  <li key={provider} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div><span className="font-medium">{methodLabels[provider]}</span>{" "}
                      <span className="text-sm text-muted-foreground">{enabled ? "Enabled" : "Disabled"}</span>
                      {email && <p className="break-words text-sm text-muted-foreground">{email}</p>}</div>
                    {methods.some((method) => method.enabled && method.provider !== provider) && (
                      <Button variant="outline" disabled={unlink.isPending || !reauthenticated} onClick={() => {
                        unlink.reset();
                        setSelected(provider);
                      }}>Remove {methodLabels[provider]}</Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : <StatusNotice>No sign-in methods linked.</StatusNotice>}
            {!reauthenticated && <Link to="/profile" className="w-fit text-sm font-medium text-primary underline underline-offset-4">Verify your sign-in in Profile &amp; settings to remove a method</Link>}
            {selected && reauthenticated && (
              <div className="grid gap-2 rounded-md border border-border p-3">
                <p>Remove {methodLabels[selected]} from {account.username}?</p>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={unlink.isPending} onClick={() => unlink.mutate(selected)}>Confirm removal</Button>
                  <Button variant="outline" disabled={unlink.isPending} onClick={() => setSelected(undefined)}>Cancel</Button>
                </div>
              </div>
            )}
            {unlink.isError && <ErrorNotice>{errorMessage(unlink.error, "The sign-in method could not be removed.")}</ErrorNotice>}
            {unlink.isSuccess && <StatusNotice>Sign-in method removed.</StatusNotice>}
          </>
        )}
      </QueryContent>
    </div>
  );
}

function AccountEditor({ user, policy, account, onClose, onRoleChanged }: IdentityAdminProps & {
  account: IdentityAccount;
  onClose: () => void;
  onRoleChanged: (updated: IdentityAccount) => void;
}) {
  const client = useQueryClient();
  const methods = useIdentityAdminQuery<LinkedMethods>(user, `admin/users/${account.id}/methods`);
  const [email, setEmail] = useState(account.email ?? "");
  const [emailError, setEmailError] = useState<string>();
  const [role, setRole] = useState<string>(account.role);
  const [roleError, setRoleError] = useState<string>();
  const [confirmPassword, setConfirmPassword] = useState(false);
  const [provider, setProvider] = useState<InviteProvider>("any");
  const [delivery, setDelivery] = useState<DeliveryChannel>("print");
  const [phone, setPhone] = useState("");
  const refreshAdmin = () => client.invalidateQueries({ queryKey: identityAdminKey(user) });
  const issue = useMutation({
    mutationFn: () => writeIdentityAdmin<IssuedInvite>(user, "admin/invites", "POST", {
      userId: account.id, provider, delivery, ...(delivery === "sms" ? { phone: phone.trim() } : {}),
    }),
    onSuccess: refreshAdmin,
  });
  const roleWrite = useMutation({
    mutationFn: (input: z.infer<typeof roleChangeSchema>) =>
      writeIdentityAdmin<{ user: IdentityAccount }>(user, `admin/users/${account.id}/role`, "PATCH", input),
    onSuccess: async ({ user: updated }) => {
      issue.reset();
      setRole(updated.role);
      onRoleChanged(updated);
      await refreshAdmin();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.details?.code === "REAUTHENTICATION_REQUIRED") void methods.refetch();
    },
  });
  const emailWrite = useMutation({
    mutationFn: (value: string) => writeIdentityAdmin<{ user: IdentityAccount }>(user, `admin/users/${account.id}/email`, "PATCH", { email: value }),
    onSuccess: async ({ user: updated }) => {
      setEmail(updated.email ?? "");
      await refreshAdmin();
    },
  });
  const reset = useMutation({
    mutationFn: () => writeIdentityAdmin<{ temporaryPassword: string }>(user, `admin/users/${account.id}/reset-password`, "POST", {}),
    onSuccess: async () => {
      setConfirmPassword(false);
      await refreshAdmin();
    },
  });
  const savedEmail = emailWrite.data?.user.email ?? account.email;
  const issueDisabled = roleWrite.isPending || issue.isPending;
  const roleDisabled = issueDisabled || !methods.data?.reauthenticated || methods.isFetching || methods.isError;

  function submitRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (roleDisabled || role === account.role) return;

    const result = roleChangeSchema.safeParse({ role });
    if (!result.success) {
      setRoleError("Select a valid account role.");
      return;
    }
    setRoleError(undefined);
    roleWrite.mutate(result.data);
  }

  function submitEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = normalizedEmailSchema.safeParse(email);
    if (!result.success) {
      setEmailError("Enter a valid email address.");
      return;
    }
    setEmailError(undefined);
    emailWrite.mutate(result.data);
  }

  return (
    <section className={`${panelClass} grid gap-4`} aria-label={`Manage ${account.username}`}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><h3 className="text-lg font-semibold">{account.displayName}</h3><p className="text-sm text-muted-foreground">{account.username} · {roleLabel[account.role]}</p></div>
        <Button variant="outline" disabled={issueDisabled || emailWrite.isPending || reset.isPending} onClick={onClose}>Close account</Button>
      </header>
      <AccountMethods user={user} account={account} query={methods} />
      {account.active && account.role !== "student" && account.id !== user.id && (
        <form className="grid gap-3 border-t border-border pt-4" onSubmit={submitRole}>
          <h3 className="font-semibold">Change role</h3>
          <p className="text-sm text-muted-foreground">Changing this account’s role ends its existing sessions and revokes any pending invitations.</p>
          <SelectField label="Account role" options={roleOptions} value={role} error={roleError} disabled={roleDisabled} onChange={(event) => {
            setRole(event.target.value);
            setRoleError(undefined);
            roleWrite.reset();
          }} />
          {methods.data && !methods.data.reauthenticated && (
            <Link to="/profile" className="w-fit text-sm font-medium text-primary underline underline-offset-4">
              Verify your sign-in in Profile &amp; settings to change roles
            </Link>
          )}
          {roleWrite.isError && <ErrorNotice>{errorMessage(roleWrite.error, "The account role could not be updated.")}</ErrorNotice>}
          {roleWrite.isSuccess && <StatusNotice>Account role updated.</StatusNotice>}
          <Button className="w-fit" type="submit" disabled={roleDisabled || role === account.role}>
            {roleWrite.isPending ? "Saving role…" : "Save role"}
          </Button>
        </form>
      )}
      {account.active && account.role === "student" && (
        <form className="grid gap-3 border-t border-border pt-4" onSubmit={submitEmail}>
          <InputField label="Student email address" type="email" value={email} error={emailError} required
            onChange={(event) => setEmail(event.target.value)} disabled={emailWrite.isPending} />
          {emailWrite.isError && <ErrorNotice>{errorMessage(emailWrite.error, "The email could not be updated.")}</ErrorNotice>}
          {emailWrite.isSuccess && <StatusNotice>Student email updated.</StatusNotice>}
          <Button className="w-fit" type="submit" disabled={emailWrite.isPending || email.trim() === (savedEmail ?? "")}>Save student email</Button>
        </form>
      )}
      {account.active && policy.passwordLoginEnabled && account.id !== user.id && (
        <div className="grid gap-3 border-t border-border pt-4">
          {confirmPassword ? (
            <>
              <p>Reset the password for {account.username}? Their existing sessions will end.</p>
              <div className="flex flex-wrap gap-2">
                <Button disabled={reset.isPending} onClick={() => reset.mutate()}>Confirm password reset</Button>
                <Button variant="outline" disabled={reset.isPending} onClick={() => setConfirmPassword(false)}>Cancel</Button>
              </div>
            </>
          ) : <Button className="w-fit" variant="outline" onClick={() => { reset.reset(); setConfirmPassword(true); }}>Reset password</Button>}
          {reset.isError && <ErrorNotice>{errorMessage(reset.error, "The password could not be reset.")}</ErrorNotice>}
          {reset.data && <CopyValue label="Temporary password" value={reset.data.temporaryPassword} />}
        </div>
      )}
      {account.active && inviteProviderOptions(policy).length > 0 && (
        <form className="grid gap-3 border-t border-border pt-4" onSubmit={(event) => {
          event.preventDefault();
          if (!issueDisabled) issue.mutate();
        }}>
          <h3 className="font-semibold">Issue invitation</h3>
          <fieldset className="grid gap-3 sm:grid-cols-2" disabled={issueDisabled}>
            <ProviderField policy={policy} value={provider} onChange={setProvider} />
            <DeliveryField allowEmail={Boolean(savedEmail)} value={delivery} onChange={setDelivery} />
            {delivery === "sms" && <PhoneField value={phone} onChange={setPhone} />}
          </fieldset>
          {issue.isError && <ErrorNotice>{errorMessage(issue.error, "The invitation could not be issued.")}</ErrorNotice>}
          {issue.data && !roleWrite.isPending && <InviteDelivery delivery={issue.data.delivery} />}
          <Button className="w-fit" type="submit" disabled={issueDisabled}>
            {issue.isPending ? "Issuing invitation…" : "Issue invitation"}
          </Button>
        </form>
      )}
    </section>
  );
}

function BulkInviteForm({ user, policy, accounts }: IdentityAdminProps & { accounts: IdentityAccount[] }) {
  const client = useQueryClient();
  const [provider, setProvider] = useState<InviteProvider>("any");
  const [delivery, setDelivery] = useState<DeliveryChannel>("print");
  const [phones, setPhones] = useState<Record<string, string>>({});
  const allowEmail = accounts.every(({ email }) => email);
  const channel = delivery === "email" && !allowEmail ? "print" : delivery;
  const issue = useMutation({
    mutationFn: (recipients: IdentityAccount[]) => writeIdentityAdmin<{ results: BulkInviteResult[] }>(user, "admin/invites/bulk", "POST", {
      invites: recipients.map(({ id }) => ({ userId: id, provider, delivery: channel, ...(channel === "sms" ? { phone: phones[id]?.trim() } : {}) })),
    }),
    onSuccess: () => client.invalidateQueries({ queryKey: identityAdminKey(user) }),
  });

  return (
    <form className={`${panelClass} grid gap-3`} onSubmit={(event) => { event.preventDefault(); issue.mutate(accounts); }}>
      <h3 className="font-semibold">Invite selected accounts ({accounts.length})</h3>
      <fieldset className="grid gap-3 sm:grid-cols-2" disabled={issue.isPending}>
        <ProviderField policy={policy} value={provider} onChange={setProvider} />
        <DeliveryField allowEmail={allowEmail} value={channel} onChange={setDelivery} />
        {channel === "sms" && accounts.map(({ id, username }) => <PhoneField key={id} label={`Phone number for ${username}`}
          value={phones[id] ?? ""} onChange={(value) => setPhones({ ...phones, [id]: value })} />)}
      </fieldset>
      {issue.isError && <ErrorNotice>{errorMessage(issue.error, "Invitations could not be issued.")}</ErrorNotice>}
      {issue.data && <ul className="grid gap-3" aria-label="Bulk invite results">
        {issue.data.results.map((result) => <li key={result.index} className="grid gap-2 border-t border-border pt-2">
          <span className="font-medium">{issue.variables?.[result.index]?.username ?? `Invitation ${result.index + 1}`}</span>
          {result.status === "issued" ? <InviteDelivery delivery={result.delivery} /> : <ErrorNotice>{result.error.message}</ErrorNotice>}
        </li>)}
      </ul>}
      <Button className="w-fit" type="submit" disabled={issue.isPending}>Issue selected invitations</Button>
    </form>
  );
}

export function IdentityAccounts({ user, policy }: IdentityAdminProps) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [account, setAccount] = useState<IdentityAccount>();
  const [selected, setSelected] = useState<IdentityAccount[]>([]);
  const query = useIdentityAdminQuery<AcademicPage<IdentityAccount>>(user, `admin/users?${new URLSearchParams({ page: String(page), limit: "25", search })}`);
  const invitesAvailable = inviteProviderOptions(policy).length > 0;
  const columns: ColumnDef<IdentityAccount>[] = [
    { accessorKey: "displayName", header: "Name", cell: ({ row }) => <div><p className="font-medium">{row.original.displayName}</p><p className="text-muted-foreground">{row.original.username}</p></div> },
    { accessorKey: "email", header: "Email", cell: ({ row }) => row.original.email ?? "—" },
    { accessorKey: "role", header: "Role", cell: ({ row }) => roleLabel[row.original.role] },
    { accessorKey: "active", header: "Status", cell: ({ row }) => row.original.active ? "Active" : "Inactive" },
    { id: "manage", header: "Account actions", cell: ({ row }) => <Button variant="outline" onClick={() => setAccount(row.original)}
      aria-label={`Manage ${row.original.username}`}>Manage</Button> },
  ];
  if (invitesAvailable) columns.unshift({ id: "select", header: "Select to invite", cell: ({ row }) => {
    const target = row.original;
    const checked = selected.some(({ id }) => id === target.id);
    return <input className="size-5 accent-primary" type="checkbox" checked={checked} aria-label={`Select ${target.username} for invitation`}
      disabled={!target.active || (!checked && selected.length >= 100)} onChange={(event) => {
        setSelected(event.target.checked ? [...selected, target] : selected.filter(({ id }) => id !== target.id));
      }} />;
  } });

  return (
    <div className="grid gap-4">
      <section className={`${panelClass} grid gap-4`} aria-labelledby="identity-accounts-heading">
        <h2 className="text-lg font-semibold" id="identity-accounts-heading">Accounts</h2>
        <div className="max-w-xl"><InputField label="Search by name, username, or email" type="search" value={search} maxLength={100}
          onChange={(event) => { setSearch(event.target.value); setPage(1); }} /></div>
        <QueryContent query={query} loading="Loading accounts…" error="Accounts could not be loaded.">
          {(data) => <TablePage data={data} columns={columns} label="Identity accounts" empty="No accounts match your search." onPage={setPage} />}
        </QueryContent>
      </section>
      {account && <AccountEditor key={account.id} user={user} policy={policy} account={account} onClose={() => setAccount(undefined)}
        onRoleChanged={(updated) => setAccount((current) => current?.id === updated.id ? updated : current)} />}
      {selected.length > 0 && invitesAvailable && <BulkInviteForm user={user} policy={policy} accounts={selected} />}
    </div>
  );
}
