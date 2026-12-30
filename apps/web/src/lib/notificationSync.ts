import { api, ApiError } from "@/lib/api";

// Keeps every bell (this tab and other tabs) in step after a notification is
// read somewhere else. BroadcastChannel reaches other tabs; the local set
// reaches listeners in this tab (BroadcastChannel never echoes to its sender).

export const NOTIFICATION_CHANNEL = "campusgate-notifications";

export type NotificationChange = { type: "read"; id: string } | { type: "read-all" };

type Listener = (change: NotificationChange) => void;

const listeners = new Set<Listener>();
// Observers hear every change, including this tab's own bell, so other views (the notice board) can refetch.
const observers = new Set<Listener>();
let channel: BroadcastChannel | null | undefined;

function getChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  try {
    channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(NOTIFICATION_CHANNEL) : null;
    if (channel) {
      channel.onmessage = (e: MessageEvent) => {
        const data = e.data as NotificationChange | undefined;
        if (data && (data.type === "read" || data.type === "read-all")) {
          listeners.forEach((l) => l(data));
          observers.forEach((l) => l(data));
        }
      };
    }
  } catch {
    channel = null;
  }
  return channel;
}

/**
 * Tells every other tab and, unless `local` is false, this tab's listeners.
 * The bell passes `local: false` for its own changes (it already applied them).
 */
export function broadcastNotificationChange(change: NotificationChange, opts: { local?: boolean } = {}): void {
  if (opts.local !== false) listeners.forEach((l) => l(change));
  observers.forEach((l) => l(change));
  try {
    getChannel()?.postMessage(change);
  } catch {
    // best effort
  }
}

export function onNotificationChange(listener: Listener): () => void {
  getChannel();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function observeNotificationChange(listener: Listener): () => void {
  getChannel();
  observers.add(listener);
  return () => {
    observers.delete(listener);
  };
}

/**
 * Returns a counter for request ordering: `next()` starts a request,
 * `isLatest(n)` says whether its response may still be applied.
 */
export function createSequence() {
  let current = 0;
  return {
    next: () => ++current,
    current: () => current,
    isLatest: (n: number) => n === current,
  };
}

export function isTestNotificationId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith("test-");
}

const consumed = new Set<string>();

async function closeSystemNotification(tag: string): Promise<void> {
  try {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration();
    const shown = (await reg?.getNotifications({ tag })) ?? [];
    shown.forEach((n) => n.close());
  } catch {
    // best effort
  }
}

/**
 * Marks the notification a push tap opened as read, once per id. Test ids are
 * ignored and a 404 (deleted or someone else's id) counts as done.
 */
export async function consumeNotificationId(id: string | null | undefined): Promise<void> {
  if (!id || isTestNotificationId(id) || consumed.has(id)) return;
  consumed.add(id);
  try {
    await api.post(`/api/notifications/${encodeURIComponent(id)}/read`);
    broadcastNotificationChange({ type: "read", id });
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404)) {
      consumed.delete(id);
      return;
    }
  }
  await closeSystemNotification(id);
}

/** Test seam. */
export function resetNotificationSyncForTests(): void {
  consumed.clear();
  listeners.clear();
  observers.clear();
  try {
    channel?.close();
  } catch {
    // ignore
  }
  channel = undefined;
}
