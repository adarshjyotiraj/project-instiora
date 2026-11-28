import { Button, ErrorNotice, InputField, StatusNotice } from "@instiora/portal-ui";
import type { IdentityPolicy } from "@instiora/shared";
import { useState } from "react";
import { inviteProviderOptions, type Delivery, type DeliveryChannel, type InviteProvider } from "./identity-admin-data";
import { SelectField } from "./staff-ui";

export function ProviderField({ policy, value, onChange }: {
  policy: IdentityPolicy;
  value: InviteProvider;
  onChange: (provider: InviteProvider) => void;
}) {
  return <SelectField label="Sign-in provider" value={value} options={inviteProviderOptions(policy)}
    onChange={(event) => onChange(event.target.value as InviteProvider)} />;
}

export function DeliveryField({ value, allowEmail = true, onChange }: {
  value: DeliveryChannel;
  allowEmail?: boolean;
  onChange: (delivery: DeliveryChannel) => void;
}) {
  return <SelectField label="Invite delivery" value={value} onChange={(event) => onChange(event.target.value as DeliveryChannel)}
    options={[
      { value: "print", label: "Print or share link" },
      ...(allowEmail ? [{ value: "email", label: "Email" }] : []),
      { value: "sms", label: "SMS" },
    ]} />;
}

export function PhoneField({ value, onChange, label = "Recipient phone number" }: {
  value: string;
  onChange: (phone: string) => void;
  label?: string;
}) {
  return <InputField label={label} type="tel" autoComplete="tel" placeholder="+919876543210" required
    pattern="\+[1-9][0-9]{6,14}" value={value} onChange={(event) => onChange(event.target.value)} />;
}

export function CopyValue({ label, value }: { label: string; value: string }) {
  const [message, setMessage] = useState("");
  return (
    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
      <InputField label={label} value={value} readOnly spellCheck={false} onFocus={(event) => event.target.select()} />
      <Button variant="outline" onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setMessage("Copied.");
        } catch {
          setMessage("Select and copy the value from the field.");
        }
      }}>Copy {label.toLowerCase()}</Button>
      {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
    </div>
  );
}

export function InviteDelivery({ delivery }: { delivery: Delivery }) {
  if (delivery.status === "sent") return <StatusNotice>Invitation sent by {delivery.channel === "sms" ? "SMS" : "email"}.</StatusNotice>;
  if (delivery.status === "failed") return <ErrorNotice>Delivery failed. Open Invitations to reissue the invitation.</ErrorNotice>;
  return (
    <div className="grid gap-3">
      <StatusNotice>Invitation ready. Share it with the intended recipient.</StatusNotice>
      {delivery.url && <CopyValue label="Invite link" value={delivery.url} />}
      {delivery.code && <CopyValue label="Invite code" value={delivery.code} />}
    </div>
  );
}
