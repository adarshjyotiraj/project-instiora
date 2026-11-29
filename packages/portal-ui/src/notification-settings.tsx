import type { AuthUser } from "@instiora/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Mail, MonitorSmartphone } from "lucide-react";
import { useHref } from "react-router-dom";
import { LoadState } from "./academic-ui";
import { errorMessage } from "./auth-api";
import { Button, ErrorNotice } from "./controls";
import { notificationKey, notificationRequest, type NotificationSettings } from "./notification-api";

async function getLocalPush(scope: string) {
  if (!window.isSecureContext || !("PushManager" in window) || !("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration(scope);
  if (registration?.scope !== scope || !registration.active) return null;
  return { registration, subscription: await registration.pushManager.getSubscription() };
}

async function endpointHash(endpoint: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

function keyBytes(key: string) {
  const base64 = key.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(key.length / 4) * 4, "=");
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

export function NotificationPreferences({ user }: { user: AuthUser }) {
  const client = useQueryClient();
  const portalPath = useHref("/").replace(/\/?$/, "/");
  const scope = new URL(portalPath, window.location.origin).href;
  const queryKey = [...notificationKey(user), "settings"];
  const settings = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const localPush = await getLocalPush(scope);
      const params = localPush?.subscription ? `?endpointHash=${await endpointHash(localPush.subscription.endpoint)}` : "";
      const remote = await notificationRequest<NotificationSettings>(user, `/settings${params}`, { signal });
      return { ...remote, browserAvailable: Boolean(localPush) };
    },
  });
  const update = useMutation({
    mutationFn: async (action: "email" | "push") => {
      if (!settings.data) return;
      if (action === "email") {
        await notificationRequest(user, "/settings", { method: "PATCH", body: { emailEnabled: !settings.data.emailEnabled } });
        return;
      }
      const localPush = await getLocalPush(scope);
      if (!localPush || !settings.data.vapidPublicKey) throw new Error("Push is unavailable in this browser.");
      if (settings.data.pushSubscribed && localPush.subscription) {
        await notificationRequest(user, "/push-subscription", { method: "DELETE", body: { endpoint: localPush.subscription.endpoint } });
        await localPush.subscription.unsubscribe();
        return;
      }
      if (await Notification.requestPermission() !== "granted") throw new Error("Allow notifications in your browser settings to enable push.");
      // A shared browser may still have a subscription from the previous account.
      await localPush.subscription?.unsubscribe();
      const subscription = await localPush.registration.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: keyBytes(settings.data.vapidPublicKey),
      });
      const { endpoint, expirationTime, keys } = subscription.toJSON();
      if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error("The browser returned an incomplete push subscription.");
      await notificationRequest(user, "/push-subscription", { method: "PUT", body: { endpoint, expirationTime: expirationTime ?? null, keys } });
    },
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  return (
    <section className="academic-card" aria-labelledby="notification-preferences">
      <h2 id="notification-preferences" tabIndex={-1} className="campus-card-title">
        {user.role === "student" && <span className="portal-icon-tile"><BellRing aria-hidden="true" /></span>}Notification settings
      </h2>
      <LoadState busy={settings.isPending} error={settings.error} onRetry={() => void settings.refetch()} label="notification settings" />
      {settings.data && <>
        <div className="campus-notification-options flex flex-wrap gap-2">
          <Button variant="outline" aria-pressed={settings.data.emailEnabled} disabled={update.isPending}
            onClick={() => update.mutate("email")}>{user.role === "student" && <Mail aria-hidden="true" />}Email alerts</Button>
          <Button variant="outline" aria-pressed={settings.data.pushSubscribed}
            disabled={update.isPending || !settings.data.pushAvailable || !settings.data.browserAvailable}
            onClick={() => update.mutate("push")}>{user.role === "student" && <MonitorSmartphone aria-hidden="true" />}Browser push</Button>
        </div>
        {(!settings.data.pushAvailable || !settings.data.browserAvailable) && (
          <p className="text-sm text-muted-foreground">Push requires institute configuration and a supported browser on the secure, deployed portal.</p>
        )}
      </>}
      {update.isError && <ErrorNotice>{errorMessage(update.error, update.error instanceof Error ? update.error.message : "Could not update preferences.")}</ErrorNotice>}
    </section>
  );
}
