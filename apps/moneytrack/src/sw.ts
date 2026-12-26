/// <reference lib="webworker" />
import { matchPrecache, precacheAndRoute } from "workbox-precaching";

// Service worker de Money Track: precache (Workbox) + Web Push de recordatorios.
// Compilado por vite-plugin-pwa (injectManifest); no lo procesa `tsc` de la app.
declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<{ url: string; revision: string | null }> };

// La versión nueva toma control sin esperar a que se cierren todas las pestañas.
self.addEventListener("install", () => void self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// Al abrir o recargar: primero la red, para ver siempre lo último publicado. Sin red
// (o si tarda más de 4 s), la copia guardada. Nunca recarga la página por su cuenta.
async function openPage(request: Request): Promise<Response> {
  const network = fetch(request).then((r) => (r.status >= 500 ? Promise.reject(new Error(String(r.status))) : r));
  network.catch(() => {}); // si gana el límite de tiempo, no dejar un rechazo sin manejar
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000));
  try {
    return await Promise.race([network, timeout]);
  } catch {
    return (await matchPrecache("/index.html")) ?? network;
  }
}

// Va antes de precacheAndRoute, que respondería con el index.html guardado.
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.stopImmediatePropagation();
  event.respondWith(openPage(event.request));
});

precacheAndRoute(self.__WB_MANIFEST);

self.addEventListener("push", (event: PushEvent) => {
  let data: { title?: string; body?: string; url?: string } = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(data.title ?? "Money Track", {
      body: data.body ?? "",
      icon: "/icon-192.png",
      badge: "/favicon-48.png",
      data: { url: data.url ?? "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event: NotificationEvent) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) {
          (client as WindowClient).navigate(url);
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
