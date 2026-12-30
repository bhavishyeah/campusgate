"use client";

import { useEffect } from "react";
import { consumeNotificationId } from "@/lib/notificationSync";

/**
 * A tapped push opens the app with `?nid=<id>` (fresh window or navigated tab)
 * or, when the tab already shows the target, sends a `notification-click`
 * message from the service worker. Either way the notification is marked read
 * once and `nid` is removed from the address bar.
 */
export function useNotificationTap(): void {
  useEffect(() => {
    const url = new URL(window.location.href);
    const nid = url.searchParams.get("nid");
    if (nid) {
      void consumeNotificationId(nid);
      url.searchParams.delete("nid");
      // Next.js syncs its router with native replaceState.
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }

    const sw = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
    if (!sw?.addEventListener) return;
    const onSwMessage = (e: MessageEvent) => {
      if (e.data?.type === "notification-click" && typeof e.data.id === "string") {
        void consumeNotificationId(e.data.id);
      }
    };
    sw.addEventListener("message", onSwMessage);
    return () => sw.removeEventListener("message", onSwMessage);
  }, []);
}
