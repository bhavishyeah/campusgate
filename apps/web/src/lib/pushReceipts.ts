import { RECEIPT_DB, RECEIPT_STORE, type PushReceipt } from "../../worker/push-core";

export type { PushReceipt };

/** Receipts the service worker wrote for the last pushes it displayed, newest first. */
export function readPushReceipts(): Promise<PushReceipt[]> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve([]);
      const open = indexedDB.open(RECEIPT_DB, 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore(RECEIPT_STORE, { keyPath: "seq", autoIncrement: true });
      };
      open.onerror = () => resolve([]);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const req = db.transaction(RECEIPT_STORE, "readonly").objectStore(RECEIPT_STORE).getAll();
          req.onsuccess = () => {
            db.close();
            resolve(((req.result as PushReceipt[]) ?? []).slice().reverse());
          };
          req.onerror = () => {
            db.close();
            resolve([]);
          };
        } catch {
          db.close();
          resolve([]);
        }
      };
    } catch {
      resolve([]);
    }
  });
}

/** Calls `handler` when the service worker reports a push it just displayed. */
export function onPushReceived(handler: (receipt: PushReceipt) => void): () => void {
  const sw = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
  if (!sw?.addEventListener) return () => {};
  const listener = (e: MessageEvent) => {
    const d = e.data;
    if (d?.type === "push-received") {
      handler({ id: d.id, serverTs: d.serverTs, receivedAt: d.receivedAt, shownAt: d.shownAt });
    }
  };
  sw.addEventListener("message", listener);
  return () => sw.removeEventListener("message", listener);
}
