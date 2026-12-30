/// <reference lib="webworker" />
// Push handlers imported into the generated sw.js by next-pwa (customWorkerSrc).
// No fetch or caching logic lives here.
import {
  MAX_RECEIPTS,
  RECEIPT_DB,
  RECEIPT_STORE,
  parsePushPayload,
  safeUrl,
  withNotificationId,
  type PushReceipt,
} from "./push-core";

declare const self: ServiceWorkerGlobalScope;

/** Best effort: never throws, never rejects, and runs only after the notification is shown. */
function saveReceipt(receipt: PushReceipt): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve();
      const open = indexedDB.open(RECEIPT_DB, 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore(RECEIPT_STORE, { keyPath: "seq", autoIncrement: true });
      };
      open.onerror = () => resolve();
      open.onsuccess = () => {
        const db = open.result;
        const done = () => {
          db.close();
          resolve();
        };
        try {
          const tx = db.transaction(RECEIPT_STORE, "readwrite");
          const store = tx.objectStore(RECEIPT_STORE);
          store.add(receipt);
          const keysReq = store.getAllKeys();
          keysReq.onsuccess = () => {
            const keys = keysReq.result;
            for (let i = 0; i < keys.length - MAX_RECEIPTS; i++) store.delete(keys[i]);
          };
          tx.oncomplete = done;
          tx.onerror = done;
          tx.onabort = done;
        } catch {
          done();
        }
      };
    } catch {
      resolve();
    }
  });
}

async function notifyClients(message: Record<string, unknown>): Promise<void> {
  try {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of windows) c.postMessage(message);
  } catch {
    // best effort
  }
}

self.addEventListener("push", (event) => {
  const receivedAt = Date.now();
  let raw: string | null = null;
  try {
    raw = event.data ? event.data.text() : null;
  } catch {
    raw = null;
  }
  const msg = parsePushPayload(raw);
  const options: NotificationOptions & { renotify?: boolean; vibrate?: number[] } = {
    body: msg.body,
    tag: msg.id || undefined,
    data: { url: msg.url, id: msg.id },
    icon: "/icons/notification-192.png",
    badge: "/icons/badge-96.png",
    requireInteraction: msg.priority === "e",
    renotify: false,
    timestamp: msg.ts,
  } as NotificationOptions;
  if (msg.priority !== "n") options.vibrate = [200, 100, 200];
  const shown = self.registration.showNotification(msg.title, options);
  event.waitUntil(
    Promise.all([
      shown,
      shown
        .then(async () => {
          const receipt: PushReceipt = { id: msg.id, serverTs: msg.ts, receivedAt, shownAt: Date.now() };
          await Promise.all([saveReceipt(receipt), notifyClients({ type: "push-received", ...receipt })]);
        })
        .catch(() => {}),
    ])
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const id: string = event.notification.data?.id || "";
  const target = withNotificationId(safeUrl(event.notification.data?.url, self.location.origin), id);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((c) => c.url.startsWith(self.location.origin));
      if (existing) {
        try {
          const focused = await existing.focus();
          let client: WindowClient | null = focused ?? existing;
          if (existing.url !== target && "navigate" in existing) {
            client = (await existing.navigate(target)) ?? client;
          }
          client.postMessage({ type: "notification-click", id });
          return;
        } catch {
          // navigate can reject (e.g. uncontrolled client); open a new window instead
        }
      }
      await self.clients.openWindow(target);
    })()
  );
});
