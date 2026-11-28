self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.mode !== "navigate" || url.pathname.startsWith("/api/")) return;

  event.respondWith(fetch(event.request).catch(() => new Response(
    "<!doctype html><html lang='en'><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>Offline | Instiora</title><main><h1>You’re offline</h1><p>Reconnect and reload to use your portal.</p></main></html>",
    {
      status: 503,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    },
  )));
});

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("push", (event) => {
  let tag;
  try {
    const value = event.data?.json()?.tag;
    if (typeof value === "string" && /^[a-f0-9]{24}$/.test(value)) tag = value;
  } catch {
    // An unrecognized payload can still show the generic notification.
  }
  event.waitUntil(self.registration.showNotification("Instiora", {
    body: "You have a new notification.",
    icon: new URL("icon-192.png", self.registration.scope).href,
    tag,
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const destination = new URL("notifications", self.registration.scope).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const inbox = windows.find((client) => client.url === destination);
    if (inbox) await inbox.focus();
    else await self.clients.openWindow(destination);
  })());
});
