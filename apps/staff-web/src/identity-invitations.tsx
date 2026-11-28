import { Button, ErrorNotice, errorMessage, StatusNotice } from "@instiora/portal-ui";
import type { AcademicPage, AuthUser, IdentityPolicy } from "@instiora/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useState } from "react";
import { DeliveryField, InviteDelivery, PhoneField, ProviderField } from "./identity-admin-controls";
import { identityAdminKey, inviteProviderOptions, providerLabel, useIdentityAdminQuery, writeIdentityAdmin,
  type DeliveryChannel, type Invite, type InviteProvider, type IssuedInvite,
} from "./identity-admin-data";
import { panelClass, QueryContent, TablePage } from "./staff-ui";

const statusLabel = { pending: "Pending", consumed: "Redeemed", revoked: "Revoked", expired: "Expired" };
const formatExpiry = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function InviteAction({ action, invite, user, policy, onClose }: {
  action: "reissue" | "revoke";
  invite: Invite;
  user: AuthUser;
  policy: IdentityPolicy;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const providers = inviteProviderOptions(policy);
  const [provider, setProvider] = useState<InviteProvider>(providers.some(({ value }) => value === invite.provider) ? invite.provider : "any");
  const [delivery, setDelivery] = useState<DeliveryChannel>("print");
  const [phone, setPhone] = useState("");
  const write = useMutation({
    mutationFn: () => writeIdentityAdmin<{ invite: Invite } | IssuedInvite>(user, `admin/invites/${invite.id}/${action}`, "POST", action === "revoke" ? {} : {
      provider, delivery, ...(delivery === "sms" ? { phone: phone.trim() } : {}),
    }),
    onSuccess: () => client.invalidateQueries({ queryKey: identityAdminKey(user) }),
  });

  return (
    <form className={`${panelClass} grid gap-3`} onSubmit={(event) => { event.preventDefault(); write.mutate(); }}>
      <h3 className="font-semibold">{action === "reissue" ? "Reissue" : "Revoke"} invitation for {invite.username}</h3>
      {action === "reissue" && !write.data && (
        <fieldset className="grid gap-3 sm:grid-cols-2" disabled={write.isPending}>
          <ProviderField policy={policy} value={provider} onChange={setProvider} />
          <DeliveryField allowEmail={Boolean(invite.email)} value={delivery} onChange={setDelivery} />
          {delivery === "sms" && <PhoneField value={phone} onChange={setPhone} />}
        </fieldset>
      )}
      {action === "revoke" && !write.data && <p className="text-sm text-muted-foreground">The recipient will need a new invitation to redeem a link.</p>}
      {write.isError && <ErrorNotice>{errorMessage(write.error, "The invitation could not be updated.")}</ErrorNotice>}
      {write.data && ("delivery" in write.data ? <InviteDelivery delivery={write.data.delivery} /> : <StatusNotice>Invitation revoked.</StatusNotice>)}
      <div className="flex flex-wrap gap-2">
        {!write.data && <Button type="submit" disabled={write.isPending || (action === "reissue" && providers.length === 0)}>
          {action === "reissue" ? "Send replacement invitation" : "Confirm revocation"}
        </Button>}
        <Button variant="outline" disabled={write.isPending} onClick={onClose}>{write.data ? "Done" : "Cancel"}</Button>
      </div>
    </form>
  );
}

export function IdentityInvitations({ user, policy }: { user: AuthUser; policy: IdentityPolicy }) {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<{ type: "reissue" | "revoke"; invite: Invite }>();
  const query = useIdentityAdminQuery<Omit<AcademicPage<Invite>, "items"> & { invites: Invite[] }>(user, `admin/invites?page=${page}&limit=25`);
  const canIssue = inviteProviderOptions(policy).length > 0;
  const columns: ColumnDef<Invite>[] = [
    { accessorKey: "username", header: "Account", cell: ({ row }) => <div><p className="font-medium">{row.original.username}</p>{row.original.email && <p className="text-muted-foreground">{row.original.email}</p>}</div> },
    { accessorKey: "provider", header: "Provider", cell: ({ row }) => providerLabel[row.original.provider] },
    { accessorKey: "status", header: "Status", cell: ({ row }) => statusLabel[row.original.status] },
    { accessorKey: "expiresAt", header: "Expires", cell: ({ row }) => formatExpiry.format(new Date(row.original.expiresAt)) },
    { id: "actions", header: "Actions", cell: ({ row }) => {
      const invite = row.original;
      return <div className="flex flex-wrap gap-2">
        {canIssue && (invite.status === "pending" || invite.status === "expired") && <Button variant="outline" onClick={() => setAction({ type: "reissue", invite })}>Reissue</Button>}
        {invite.status === "pending" && <Button variant="outline" onClick={() => setAction({ type: "revoke", invite })}>Revoke</Button>}
      </div>;
    } },
  ];

  return (
    <div className="grid gap-4">
      <section className={`${panelClass} grid gap-4`} aria-labelledby="identity-invites-heading">
        <h2 id="identity-invites-heading" className="text-lg font-semibold">Invitations</h2>
        <QueryContent query={query} loading="Loading invitations…" error="Invitations could not be loaded.">
          {({ invites, ...pagination }) => <TablePage data={{ ...pagination, items: invites }} columns={columns} label="Identity invitations" empty="No invitations have been issued." onPage={setPage} />}
        </QueryContent>
      </section>
      {action && <InviteAction key={`${action.type}:${action.invite.id}`} action={action.type} invite={action.invite} user={user} policy={policy} onClose={() => setAction(undefined)} />}
    </div>
  );
}
