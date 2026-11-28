import { Button, type PortalPageProps } from "@instiora/portal-ui";
import type { IdentityPolicy } from "@instiora/shared";
import { useSearchParams } from "react-router-dom";
import { IdentityAccounts } from "./identity-accounts";
import { useIdentityAdminQuery } from "./identity-admin-data";
import { IdentityInvitations } from "./identity-invitations";
import { PolicyForm } from "./identity-policy";
import { IdentityRegistration } from "./identity-registration";
import { PageHeader } from "./staff-layout";
import { QueryContent } from "./staff-ui";

const sections = [
  { id: "accounts", label: "Accounts", Component: IdentityAccounts },
  { id: "registration", label: "CSV registration", Component: IdentityRegistration },
  { id: "invitations", label: "Invitations", Component: IdentityInvitations },
  { id: "policy", label: "Sign-in policy", Component: PolicyForm },
] as const;

export default function AdminIdentity({ user }: PortalPageProps) {
  const [search, setSearch] = useSearchParams();
  const { id, Component } = sections.find((section) => section.id === search.get("section")) ?? sections[0];
  const policy = useIdentityAdminQuery<IdentityPolicy>(user, "policy");

  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title="Identity" />
      <nav aria-label="Identity settings" className="flex flex-wrap gap-2">
        {sections.map((section) => <Button key={section.id} variant={id === section.id ? "primary" : "outline"}
          aria-current={id === section.id ? "page" : undefined} onClick={() => setSearch({ section: section.id })}>{section.label}</Button>)}
      </nav>
      <QueryContent query={policy} loading="Loading identity settings…" error="Identity settings could not be loaded.">
        {(data) => <Component user={user} policy={data} />}
      </QueryContent>
    </div>
  );
}
